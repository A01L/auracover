import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Controller, setLogger } from "zigbee-herdsman";
import { UserError, withTimeout } from "../errors.mjs";
import { hsvToRgb } from "../color.mjs";
import { SimpleLamp } from "./lamp.mjs";
import { t } from "../i18n.mjs";

const JOIN_SECONDS = 180;

/** USB-стик Zigbee (Sonoff, SMLIGHT, ConBee и другие): Auracover сам держит сеть, мост не нужен. */
export class ZigbeeStick {
    lamps = new Map();
    #controller = null;
    #create;

    /** config: { path, network } — ключи сети создаются один раз и хранятся в настройках */
    constructor(config, { dir, onLog = () => {}, create = options => new Controller(options) }) {
        this.config = config;
        this.dir = dir;
        this.onLog = onLog;
        this.#create = create;
        this.name = t("Zigbee stick");
    }

    async pair() {
        this.config.network ??= {
            panID: 0x1000 + (randomBytes(2).readUInt16BE() % 0xe000),
            extendedPanID: [...randomBytes(8)],
            networkKey: [...randomBytes(16)],
            channelList: [25], // дальше всего от каналов Wi-Fi
        };
        await this.#start();
        await this.close();
    }

    async #start() {
        const quiet = () => {};
        setLogger({ debug: quiet, info: quiet, warning: quiet, error: text => this.onLog(`Zigbee: ${typeof text === "function" ? text() : text}`) });
        fs.mkdirSync(this.dir, { recursive: true });
        const file = name => path.join(this.dir, name);
        const controller = this.#create({
            network: this.config.network,
            transport: { path: this.config.path || undefined },
            databasePath: file("devices.db"),
            databaseBackupPath: file("devices.db.backup"),
            backupPath: file("stick.json"),
            adapter: { disableLED: false },
            acceptJoiningDeviceHandler: async () => true,
        });
        try {
            await withTimeout(controller.start(), 30_000, t("The stick did not answer"));
        } catch (error) {
            await controller.stop().catch(() => {});
            throw new UserError(t("No Zigbee USB stick found, or another program such as Zigbee2MQTT is using it."), { cause: error });
        }
        this.#controller = controller;
        return controller;
    }

    async open(add) {
        const controller = await this.#start();
        const adopt = device => {
            const endpoint = device.endpoints?.find(item => item.supportsInputCluster("lightingColorCtrl"));
            const id = `zigbee:${device.ieeeAddr}`;
            if (!endpoint || this.lamps.has(id)) return;
            const lamp = new ZigbeeLamp(id, device, endpoint);
            this.lamps.set(id, lamp);
            add(lamp);
            void lamp.start();
        };
        for (const device of controller.getDevicesIterator()) if (device.interviewState === "SUCCESSFUL") adopt(device);
        controller.on("deviceInterview", ({ status, device }) => status === "successful" && adopt(device));
        controller.on("deviceAnnounce", ({ device }) => void this.lamps.get(`zigbee:${device.ieeeAddr}`)?.check());
        controller.on("message", message => {
            const lamp = this.lamps.get(`zigbee:${message.device.ieeeAddr}`);
            if (lamp && message.cluster === "genOnOff" && message.data?.onOff !== undefined) lamp.setPower(message.data.onOff === 1);
        });
        controller.on("adapterDisconnected", () => {
            this.onLog("The Zigbee stick was unplugged");
            for (const lamp of this.lamps.values()) lamp.setOnline(false);
        });
    }

    /** Впустить новые лампы на три минуты. */
    async join() {
        await this.#controller.permitJoin(JOIN_SECONDS);
        return JOIN_SECONDS;
    }

    async forget(lamp) {
        this.lamps.delete(lamp.id);
        await withTimeout(lamp.device.removeFromNetwork(), 8000).catch(() => lamp.device.removeFromDatabase());
    }

    async close() {
        for (const lamp of this.lamps.values()) await lamp.close();
        await this.#controller?.stop().catch(() => {});
        this.#controller = null;
    }
}

export class ZigbeeLamp extends SimpleLamp {
    nativeFade = true;
    minGap = 110;
    #timer = null;
    #hueSat = true;
    #misses = 0;

    constructor(id, device, endpoint) {
        super(id, "zigbee", [device.manufacturerName, device.modelID].filter(Boolean).join(" ") || t("Zigbee lamp"));
        Object.assign(this, { device, endpoint });
    }

    async start() {
        try {
            const { colorCapabilities, colorTempPhysicalMin: cold, colorTempPhysicalMax: warm } = await this.endpoint.read(
                "lightingColorCtrl", ["colorCapabilities", "colorTempPhysicalMin", "colorTempPhysicalMax"]);
            if (colorCapabilities !== undefined) this.#hueSat = (colorCapabilities & 1) === 1;
            if (cold && warm) this.kelvinRange = [Math.round(1e6 / warm), Math.round(1e6 / cold)];
        } catch {
            // не все лампы отвечают на этот вопрос: остаются обычные значения
        }
        await this.check();
        this.#timer = setInterval(() => void this.check(), 15_000);
    }

    async check() {
        try {
            const { onOff } = await withTimeout(this.endpoint.read("genOnOff", ["onOff"]), 6000);
            this.setPower(onOff === 1);
            this.#misses = 0;
            this.setOnline(true);
        } catch {
            if (++this.#misses >= 2 || !this.online) this.setOnline(false);
        }
    }

    reconnect() {
        return this.check();
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        const quick = { disableDefaultResponse: true };
        if (!on) return void (await this.endpoint.command("genOnOff", "off", {}, quick));
        const transtime = Math.round(seconds * 10);
        // Сначала цвет: у выключенной лампы его поймает включение вместе с яркостью
        if (kelvin) {
            await this.endpoint.command("lightingColorCtrl", "moveToColorTemp", { colortemp: Math.round(1e6 / kelvin), transtime }, quick);
        } else if (this.#hueSat) {
            await this.endpoint.command("lightingColorCtrl", "moveToHueAndSaturation",
                { hue: Math.round(h * 254) % 254, saturation: Math.round(s * 254), transtime }, quick);
        } else {
            const [x, y] = xy(...hsvToRgb(h, s, 1));
            await this.endpoint.command("lightingColorCtrl", "moveToColor",
                { colorx: Math.round(x * 65535), colory: Math.round(y * 65535), transtime }, quick);
        }
        await this.endpoint.command("genLevelCtrl", "moveToLevelWithOnOff", { level: Math.round(level), transtime }, quick);
    }

    async close() {
        await super.close();
        clearInterval(this.#timer);
    }
}

function xy(...rgb) {
    const [r, g, b] = rgb.map(c => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92));
    const x = 0.4124 * r + 0.3576 * g + 0.1805 * b;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
    const sum = x + y + z || 1;
    return [x / sum, y / sum];
}
