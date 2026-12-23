import { EventEmitter } from "node:events";
import {
    causedBy, DiscoveryError, DnssdSolicitor, Environment, Logger, LogLevel, Millis, Seconds, ServerNode,
} from "@matter/main";
import { ColorControlClient } from "@matter/main/behaviors/color-control";
import { LevelControlClient } from "@matter/main/behaviors/level-control";
import { OnOffClient } from "@matter/main/behaviors/on-off";
import { BasicInformationClient } from "@matter/main/behaviors/basic-information";
import { GeneralCommissioning } from "@matter/main/clusters";
import {
    Ble, FabricAuthority, PasscodeMismatchError, PeerSet, Read, SustainedSubscription, ThreadNetworkSetupFailedError,
    WifiNetworkSetupFailedError,
} from "@matter/main/protocol";
import { hsvToRgb } from "../color.mjs";
import { UserError, withTimeout } from "../errors.mjs";
import { Lamp } from "./lamp.mjs";
import { t } from "../i18n.mjs";

const FABRIC_LABEL = "Auracover";
const PAIR_TIMEOUT_MS = 240_000;
const COMMAND_TIMEOUT_MS = 4_000;
const PING_EVERY_MS = 10_000;    // проверка связи, когда команд давно не было
const RESTART_AFTER_MS = 20_000; // столько ждём, прежде чем начать подключение с чистого листа

/**
 * Библиотека рассчитана на хабы с десятками устройств и после обрыва повторяет попытки всё реже,
 * до раза в час. Ламп мало, поэтому ищем их часто: это пара маленьких пакетов в сеть.
 */
function searchEagerly() {
    DnssdSolicitor.DefaultRetries.maximumInterval = Seconds(6);
    Object.assign(SustainedSubscription.DefaultRetrySchedule, {
        initialInterval: Seconds(2), maximumInterval: Seconds(8),
    });
}
const EAGER_TIMING = {
    maxDelayBetweenInitialContactRetries: Seconds(6),
    delayBeforeNextAddress: Seconds(4),
    delayAfterNetworkError: Seconds(3),
    delayAfterPeerError: Seconds(6),
    delayAfterUnhandledError: Seconds(6),
    kickThrottleInterval: Seconds(2),
    kickMinRetransmissions: 1,
    kickMinRestartSaving: Millis(500),
    kickRestartCooldown: { addressChange: Seconds(5), connect: Seconds(5) },
    addressChangeStabilizationDelay: Seconds(2),
    addressChangeProbeCooldown: { minimum: Seconds(20), maximum: Seconds(60) },
};

/** Matter-лампа: по Wi-Fi, Ethernet или Thread, программе всё равно, лишь бы до неё доходил IPv6. */
class MatterLamp extends Lamp {
    #node;
    #light = null;
    #offlineSince = performance.now();
    #lastContact = 0;
    #recovering = false;
    #misses = 0;
    #lost = false;   // команды не доходят, хотя библиотека ещё считает лампу подключённой
    #gone = false;
    minGap = 30;

    constructor(node) {
        super(`matter:${node.id}`, "matter", null);
        this.#node = node;
        node.lifecycle.connectionStateChanged.on(() => this.#update());
    }

    get node() {
        return this.#node;
    }

    /** Возвращает false, если устройство не умеет менять цвет */
    async attach() {
        const node = this.#node;
        if (!node.lifecycle.isSeeded) await node.lifecycle.seeded;
        for (const endpoint of node.endpoints) {
            if (!endpoint.behaviors.has(ColorControlClient) || !endpoint.behaviors.has(LevelControlClient)) continue;
            this.#light = endpoint;
            endpoint.eventsOf(OnOffClient).onOff$Changed.on(on => {
                this.power = null; // свои переключения тоже важны: Director сам отличит их от чужих
                this.setPower(on);
            });
            const { colorTempPhysicalMinMireds: cold, colorTempPhysicalMaxMireds: warm } = endpoint.stateOf(ColorControlClient);
            if (cold && warm) this.kelvinRange = [Math.round(1e6 / warm), Math.round(1e6 / cold)];
            break;
        }
        const info = node.maybeStateOf(BasicInformationClient);
        this.name = info ? info.nodeLabel || info.productName : null;
        this.#update();
        return this.#light !== null;
    }

    #update() {
        const online = !this.#gone && this.#light !== null && !this.#lost && this.#node.lifecycle.isConnected === true;
        if (online === this.online) return;
        if (online) this.power = this.#light.stateOf(OnOffClient).onOff;
        this.setOnline(online);
    }

    /** Замечает пропажу лампы за секунды и сам поднимает связь, когда она вернулась. */
    async watch() {
        if (!this.#light || this.#recovering || this.#gone) return;
        const now = performance.now();
        if (this.online) {
            this.#offlineSince = now;
            if (now - this.#lastContact < PING_EVERY_MS) return;
            this.#recovering = true;
            await this.#ping().catch(() => this.#setLost(true));
            this.#recovering = false;
            return;
        }
        if (now - this.#offlineSince < (this.#lost ? 0 : RESTART_AFTER_MS)) return;
        this.#recovering = true;
        try {
            await this.reconnect();
        } finally {
            this.#recovering = false;
            this.#offlineSince = performance.now();
        }
    }

    async #ping() {
        const { number } = this.#light;
        const request = {
            ...Read({ attributes: [{ endpointId: number, clusterId: OnOffClient.cluster.id, attributeId: 0 }], fabricFilter: true }),
            includeKnownVersions: true,
        };
        await this.#run((async () => {
            for await (const chunk of this.#node.interaction.read(request)) for await (const _ of chunk);
        })());
    }

    #setLost(lost) {
        if (this.#lost === lost) return;
        this.#lost = lost;
        this.#update();
    }

    /** Забыть старое соединение и адрес и подключиться заново. Привязка при этом сохраняется. */
    async reconnect() {
        await withTimeout(this.#node.stop(), 6000).catch(() => {});
        if (this.#gone) return;
        this.#lost = false;
        await withTimeout(this.#node.start(), 6000).catch(() => {});
        this.#update();
    }

    async #run(promise) {
        try {
            const result = await withTimeout(promise, COMMAND_TIMEOUT_MS);
            this.#misses = 0;
            this.#lastContact = performance.now();
            return result;
        } catch (error) {
            // Один пропуск бывает и при хорошей связи, два подряд — лампу обесточили
            if (++this.#misses >= 2) this.#setLost(true);
            throw error;
        }
    }

    async set({ h, s, kelvin, level }, seconds, turnOn) {
        const jobs = [];
        if (kelvin !== undefined) jobs.push(this.#setWhite(kelvin, seconds, turnOn));
        else if (h !== undefined) jobs.push(this.#setHs(h, s, seconds, turnOn));
        if (level !== undefined) jobs.push(this.#setLevel(level, seconds, turnOn));
        await Promise.all(jobs);
    }

    async #setHs(h, s, seconds, turnOn) {
        const commands = this.#light.commandsOf(ColorControlClient);
        const common = { transitionTime: Math.round(seconds * 10), ...executeIfOff(turnOn) };
        if (this.#light.stateOf(ColorControlClient).colorCapabilities.hueSaturation) {
            await this.#run(commands.moveToHueAndSaturation({
                hue: Math.round(h * 254) % 254, saturation: Math.round(s * 254), ...common,
            }));
        } else {
            const [x, y] = rgbToXy(...hsvToRgb(h, s, 1));
            await this.#run(commands.moveToColor({
                colorX: Math.round(x * 65536), colorY: Math.round(y * 65536), ...common,
            }));
        }
    }

    async #setLevel(level, seconds, turnOn) {
        const commands = this.#light.commandsOf(LevelControlClient);
        const request = {
            level: Math.min(Math.max(Math.round(level), 1), 254),
            transitionTime: Math.round(seconds * 10),
            ...executeIfOff(false),
        };
        await this.#run(turnOn ? commands.moveToLevelWithOnOff(request) : commands.moveToLevel(request));
    }

    async #setWhite(kelvin, seconds, turnOn) {
        const state = this.#light.stateOf(ColorControlClient);
        if (!state.colorCapabilities.colorTemperature) return this.#setHs(0.09, 0.33, seconds, turnOn);
        const mireds = Math.round(1e6 / kelvin);
        await this.#run(this.#light.commandsOf(ColorControlClient).moveToColorTemperature({
            colorTemperatureMireds: Math.min(
                Math.max(mireds, state.colorTempPhysicalMinMireds), state.colorTempPhysicalMaxMireds,
            ),
            transitionTime: Math.round(seconds * 10),
            ...executeIfOff(turnOn),
        }));
    }

    async off() {
        await this.#run(this.#light.commandsOf(OnOffClient).off());
    }

    /** Код, по которому лампу можно добавить ещё и в другое приложение. */
    async shareCode() {
        const { manualPairingCode } = await this.#node.openEnhancedCommissioningWindow(Seconds(600));
        return manualPairingCode;
    }

    async forget() {
        const { online } = this;
        this.#gone = true;
        this.setOnline(false);
        try {
            if (!online) throw new Error("offline");
            await withTimeout(this.#node.decommission(), 15_000);
        } catch {
            await this.#node.delete(); // лампа недоступна: забываем только у себя
        }
    }

    async close() {
        this.#gone = true;
    }
}

/**
 * Matter-контроллер: хранит ключи, привязывает лампы и следит за связью.
 * События: lamp(lamp) — нашлась ранее привязанная, bluetooth() — изменилась доступность Bluetooth
 */
export class MatterHub extends EventEmitter {
    #server;
    #options;
    #ble = null;
    #pairing = null;
    #watchdog = null;
    lamps = new Map();
    started = false;
    bluetoothError = null;
    bluetoothReady = false; // адаптер есть и включён

    async start(options) {
        const { storagePath, bluetooth = false, onLog } = options;
        this.#options = options;
        searchEagerly();
        const env = Environment.default;
        env.vars.set("storage.path", storagePath);
        // Завершением управляет приложение: сначала вернуть свет, потом закрыть контроллер
        env.vars.set("runtime.signals", false);
        env.vars.set("runtime.exitcode", false);
        Logger.level = LogLevel.INFO; // подробно только при запуске и привязке, дальше тихо
        if (onLog) {
            Logger.format = "plain";
            Logger.destinations.default.write = text => onLog(text);
        }
        if (bluetooth && !this.#ble) await this.#loadBluetooth(env);

        this.#server = await ServerNode.create(ServerNode.RootEndpointWithoutGroupcast, {
            environment: env,
            id: "controller",
            commissioning: { enabled: false },
            // Bluetooth нужен, только чтобы найти новую лампу. Сам ПК себя не объявляет.
            network: { ble: false },
            controller: { adminFabricLabel: FABRIC_LABEL, ble: this.#ble !== null },
            subscriptions: { persistenceEnabled: false },
        });
        this.#server.env.get(PeerSet).timing = EAGER_TIMING;
        const authority = await this.#server.env.load(FabricAuthority);
        await authority.defaultFabric({ adminFabricLabel: FABRIC_LABEL });

        // Подписка до старта: контроллер сам подключится к лампам, как только выйдет в сеть
        for (const node of this.#server.peers.commissioned) this.#adopt(node);
        await this.#server.start();
        this.started = true;
        this.#watchdog = setInterval(() => {
            if (!this.#pairing) for (const lamp of this.lamps.values()) void lamp.watch();
        }, 2000);
        Logger.level = LogLevel.NOTICE;
    }

    #adopt(node) {
        const lamp = new MatterLamp(node);
        this.lamps.set(lamp.id, lamp);
        this.emit("lamp", lamp);
        void lamp.attach().then(() => this.emit("change"));
        return lamp;
    }

    /** Bluetooth нужен только для новой лампы. Включаем его, когда человек открыл привязку. */
    async enableBluetooth() {
        if (this.#ble || !this.#server) return;
        await this.close();
        await this.start({ ...this.#options, bluetooth: true });
        this.emit("bluetooth");
    }

    async #loadBluetooth(env) {
        try {
            const { NodeJsBle } = await import("@matter/nodejs-ble");
            const { default: noble } = await import("@stoprocent/noble");
            this.#ble = new NodeJsBle({ environment: env });
            env.set(Ble, this.#ble);
            const update = state => {
                this.bluetoothReady = state === "poweredOn";
                this.emit("bluetooth");
            };
            noble.on("stateChange", update);
            update(noble.state);
        } catch (error) {
            // Нет адаптера или драйвера: привязка по коду из другого приложения всё равно работает
            this.#ble = null;
            this.bluetoothError = error;
        }
    }

    /**
     * @param {object} options
     * @param {string} options.code  код с лампы: 11 или 21 цифра либо текст QR-кода MT:...
     * @param {{ssid: string, password: string}} [options.wifi]  для новой лампы, через Bluetooth
     * @param {{dataset: string}} [options.thread]  то же для лампы Thread: набор данных сети в hex
     * @param {(text: string) => Promise<boolean>} options.confirm  вопрос пользователю
     */
    async pair({ code, wifi, thread, confirm }) {
        if (this.#pairing) throw new UserError(t("Pairing is already running."));
        const fresh = Boolean(wifi || thread);
        if (fresh && !this.bluetoothReady) {
            throw new UserError(t("Bluetooth is off or missing on this PC. Turn it on or choose “Already set up”."));
        }
        const pairingCode = normalizeCode(code);
        const dataset = thread && normalizeDataset(thread.dataset);
        const abort = new AbortController();
        this.#pairing = abort;
        Logger.level = LogLevel.INFO;
        const timer = setTimeout(() => abort.abort(new Error("pair-timeout")), PAIR_TIMEOUT_MS);
        try {
            const node = await this.#server.peers.commission({
                pairingCode,
                abort: abort.signal,
                discoveryCapabilities: { onIpNetwork: true, ble: fresh },
                regulatoryLocation: GeneralCommissioning.RegulatoryLocationType.Indoor,
                regulatoryCountryCode: "XX",
                ...(wifi && { wifiNetwork: { wifiSsid: wifi.ssid, wifiCredentials: wifi.password } }),
                ...(dataset && { threadNetwork: { operationalDataset: dataset } }),
                onAttestationFailure: findings => {
                    if (findings.every(finding => finding.level !== "error")) return true;
                    return confirm(
                        t("The device did not prove that it is certified for Matter. ") +
                        t("If it is your lamp, you can go on."),
                    );
                },
            });
            const lamp = new MatterLamp(node);
            if (!(await lamp.attach())) {
                await lamp.forget();
                throw new UserError(t("This device cannot change color, so it will not work with Auracover."));
            }
            this.lamps.set(lamp.id, lamp);
            this.emit("lamp", lamp);
            return lamp;
        } catch (error) {
            throw this.#explain(error, abort.signal, fresh);
        } finally {
            clearTimeout(timer);
            this.#pairing = null;
            Logger.level = LogLevel.NOTICE;
        }
    }

    cancelPairing() {
        this.#pairing?.abort(new Error("pair-cancel"));
    }

    #explain(error, signal, viaBluetooth) {
        if (error instanceof UserError) return error;
        const wrap = text => new UserError(text, { cause: error });
        if (signal.aborted && signal.reason?.message === "pair-cancel") return wrap(t("Pairing cancelled."));
        if (causedBy(error, PasscodeMismatchError)) {
            return wrap(t("The code did not match. Check the digits on the lamp."));
        }
        if (causedBy(error, WifiNetworkSetupFailedError)) {
            return wrap(t("The lamp could not join Wi-Fi. Check the network name and password. It must be a 2.4 GHz network."));
        }
        if (causedBy(error, ThreadNetworkSetupFailedError)) {
            return wrap(t("The lamp could not join the Thread network. Check the network dataset and that the border router is nearby."));
        }
        if (signal.aborted || causedBy(error, DiscoveryError)) {
            return wrap(viaBluetooth
                ? t("Lamp not found. Make sure it is blinking white and Bluetooth is on, then bring it closer.")
                : t("Lamp not found on the network. A code from another app expires within minutes, so request a new one."));
        }
        return wrap(t("Pairing failed: {0}", error.message));
    }

    async forget(lamp) {
        this.lamps.delete(lamp.id);
        await lamp.forget();
    }

    async close() {
        clearInterval(this.#watchdog);
        this.started = false;
        for (const lamp of this.lamps.values()) await lamp.close();
        this.lamps.clear();
        const server = this.#server;
        this.#server = null;
        await server?.close();
    }
}

export function normalizeCode(code) {
    const text = code.trim();
    if (/^MT:/i.test(text)) return text.toUpperCase().replace(/\s/g, "");
    const digits = text.replace(/\D/g, "");
    if (digits.length !== 11 && digits.length !== 21) {
        throw new UserError(t("The code must have 11 digits, but there are {0}.", digits.length));
    }
    return digits;
}

function executeIfOff(allowed) {
    return { optionsMask: { executeIfOff: true }, optionsOverride: { executeIfOff: allowed } };
}

function rgbToXy(...rgb) {
    const [r, g, b] = rgb.map(c => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92));
    const x = 0.4124 * r + 0.3576 * g + 0.1805 * b;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
    const sum = x + y + z || 1;
    return [x / sum, y / sum];
}

/** Набор данных Thread в hex, как его отдаёт пограничный маршрутизатор: 0e08... */
function normalizeDataset(text) {
    const hex = text.replace(/\s/g, "").toLowerCase();
    if (!/^([0-9a-f]{2}){20,254}$/.test(hex)) {
        throw new UserError(t("A Thread dataset is a long string of digits and letters a–f. Copy all of it."));
    }
    return hex;
}
