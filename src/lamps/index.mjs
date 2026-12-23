import { EventEmitter } from "node:events";
import path from "node:path";
import { UserError } from "../errors.mjs";
import { t } from "../i18n.mjs";

/** Модули протоколов грузятся, только когда нужны: у большинства в доме один-два. */
const load = {
    matter: () => import("./matter.mjs"),
    wifi: () => import("./wifi.mjs"),
    tuya: () => import("./tuya.mjs"),
    hue: () => import("./hue.mjs"),
    z2m: () => import("./z2m.mjs"),
    zigbee: () => import("./zigbee.mjs"),
};

/**
 * Все лампы всех протоколов.
 * События: added(lamp), removed(lamp), change() — состав, имя или настройки связи, bluetooth()
 */
export class LampRegistry extends EventEmitter {
    lamps = new Map();
    matter = null;
    #hubs = new Map();
    #settings;
    #dir;
    #log;

    constructor(settings, { dir, log }) {
        super();
        this.#settings = settings;
        this.#dir = dir;
        this.#log = log;
    }

    /** Возвращает ошибку Matter, если он не поднялся: остальные протоколы от него не зависят. */
    async start({ matterPath }) {
        const { devices, hubs } = this.#settings.values;
        const rest = [
            ...devices.map(config => this.#openDevice(config)),
            ...hubs.map(config => this.#openHub(config)),
        ].map(job => job.catch(error => this.#log(`A lamp did not connect: ${error.stack}`)));
        const { MatterHub } = await load.matter();
        this.matter = new MatterHub();
        this.matter.on("lamp", lamp => this.#add(lamp));
        this.matter.on("change", () => this.emit("change"));
        this.matter.on("bluetooth", () => this.emit("bluetooth"));
        try {
            await this.matter.start({ storagePath: matterPath, onLog: this.#log });
            return null;
        } catch (error) {
            return error;
        } finally {
            void Promise.all(rest);
        }
    }

    #add(lamp) {
        const old = this.lamps.get(lamp.id);
        if (old === lamp) return;
        if (old) this.emit("removed", old);
        this.lamps.set(lamp.id, lamp);
        lamp.on("config", () => this.#settings.update({})); // адрес сменился: сохранить
        this.emit("added", lamp);
        this.emit("change");
    }

    async #openDevice(config) {
        const options = { id: `${config.kind}:${config.uid}`, name: config.name, config };
        const lamp = config.kind === "tuya"
            ? new (await load.tuya()).TuyaLamp(options)
            : (await load.wifi()).FAMILIES[config.kind].create(options);
        this.#add(lamp);
        lamp.start();
        return lamp;
    }

    async #makeHub(config) {
        if (config.kind === "hue") return new (await load.hue()).HueBridge(config);
        if (config.kind === "z2m") return new (await load.z2m()).Zigbee2Mqtt(config);
        const { ZigbeeStick } = await load.zigbee();
        return new ZigbeeStick(config, { dir: path.join(this.#dir, "zigbee"), onLog: this.#log });
    }

    async #openHub(config) {
        const hub = await this.#makeHub(config);
        this.#hubs.set(config.kind, hub);
        await hub.open(lamp => this.#add(lamp));
        this.emit("change");
        return hub;
    }

    // --- добавление ---------------------------------------------------------------

    /** Поиск обычных Wi-Fi ламп. Уже добавленные отмечены known. */
    async discover() {
        const [{ discoverWifi }, { discoverTuya }] = await Promise.all([load.wifi(), load.tuya()]);
        const found = (await Promise.all([discoverWifi(), discoverTuya()])).flat();
        return found.map(device => ({ ...device, known: this.lamps.has(`${device.kind}:${device.uid}`) }));
    }

    async addDevice(device) {
        const { kind, uid, ip, port, key } = device;
        if (this.lamps.has(`${kind}:${uid}`)) throw new UserError(t("This lamp has already been added."));
        const config = { kind, uid, ip, name: device.name, ...(port && { port }) };
        if (kind === "tuya") {
            const localKey = String(key ?? "").trim();
            if (localKey.length !== 16) throw new UserError(t("A local key is exactly 16 characters long."));
            config.key = localKey;
            config.version = await (await load.tuya()).TuyaLamp.verify(config);
        }
        this.#settings.update({ devices: [...this.#settings.values.devices, config] });
        return this.#openDevice(config);
    }

    /** kind: hue { ip } | z2m { url, username, password } | zigbee { path? } */
    async addHub(input) {
        const { kind } = input;
        const same = this.#hubs.get(kind);
        if (same) throw new UserError(t("{0} is already connected.", same.name));
        const config = { ...input };
        const hub = await this.#makeHub(config);
        try {
            await hub.pair();
        } finally {
            await hub.close().catch(() => {});
        }
        this.#settings.update({ hubs: [...this.#settings.values.hubs, config] });
        await this.#openHub(config);
    }

    get hubs() {
        return [...this.#hubs].map(([kind, hub]) => ({ kind, name: hub.name, lamps: hub.lamps.size, canJoin: kind === "zigbee" }));
    }

    joinZigbee() {
        const stick = this.#hubs.get("zigbee");
        if (!stick) throw new UserError(t("Connect a Zigbee USB stick first."));
        return stick.join();
    }

    async removeHub(kind) {
        const hub = this.#hubs.get(kind);
        this.#hubs.delete(kind);
        this.#settings.update({ hubs: this.#settings.values.hubs.filter(item => item.kind !== kind) });
        for (const lamp of hub?.lamps.values() ?? []) this.#drop(lamp);
        await hub?.close();
    }

    #drop(lamp) {
        if (!this.lamps.delete(lamp.id)) return;
        lamp.setOnline(false);
        this.emit("removed", lamp);
        this.emit("change");
    }

    /** Забыть лампу. Лампы моста Hue и Zigbee2MQTT живут в мосте, их забывают вместе с ним. */
    async remove(id) {
        const lamp = this.lamps.get(id);
        if (!lamp) return;
        if (id.startsWith("hue:") || id.startsWith("z2m:")) {
            throw new UserError(t("This lamp comes from a bridge. If you do not need it, switch off “Takes part”."));
        }
        this.#drop(lamp);
        if (lamp.protocol === "matter") return this.matter.forget(lamp);
        if (id.startsWith("zigbee:")) return this.#hubs.get("zigbee")?.forget(lamp);
        this.#settings.update({
            devices: this.#settings.values.devices.filter(item => `${item.kind}:${item.uid}` !== id),
        });
        await lamp.close();
    }

    reconnect() {
        return Promise.all([...this.lamps.values()].filter(lamp => !lamp.online).map(lamp => lamp.reconnect().catch(() => {})));
    }

    async close() {
        const own = [...this.lamps.values()].filter(lamp => lamp.protocol !== "matter").map(lamp => lamp.close());
        const hubs = [...this.#hubs.values()].map(hub => hub.close());
        await Promise.allSettled([...own, ...hubs, this.matter?.close()]);
    }
}
