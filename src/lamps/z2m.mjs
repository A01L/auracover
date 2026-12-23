import mqtt from "mqtt";
import { UserError, withTimeout } from "../errors.mjs";
import { SimpleLamp } from "./lamp.mjs";
import { t } from "../i18n.mjs";

/** Zigbee2MQTT: лампы уже в его сети Zigbee, а мы управляем ими через MQTT-брокер. */
export class Zigbee2Mqtt {
    lamps = new Map();
    #client = null;
    #bridgeUp = true;

    /** config: { url: "mqtt://...", username, password, base } */
    constructor(config) {
        this.config = config;
        this.name = "Zigbee2MQTT";
        this.base = config.base || "zigbee2mqtt";
    }

    #options() {
        const { username, password } = this.config;
        return { username: username || undefined, password: password || undefined, connectTimeout: 5000, reconnectPeriod: 3000 };
    }

    /** Проверка при подключении: брокер пускает, и Zigbee2MQTT за ним есть. */
    async pair() {
        if (!/^mqtts?:\/\/[^/\s]+/.test(this.config.url)) this.config.url = `mqtt://${this.config.url}`;
        const client = mqtt.connect(this.config.url, { ...this.#options(), reconnectPeriod: 0 });
        try {
            await withTimeout(new Promise((resolve, reject) => {
                client.once("connect", resolve);
                client.once("error", reject);
                client.once("close", () => reject(new Error("closed")));
            }), 6000).catch(error => {
                throw new UserError(/auth|password/i.test(error.message)
                    ? t("The MQTT broker rejected the username or password.") : t("Could not reach the MQTT broker. Check the address."), { cause: error });
            });
            const devices = new Promise(resolve => client.once("message", resolve));
            client.subscribe(`${this.base}/bridge/devices`);
            await withTimeout(devices, 4000).catch(error => {
                throw new UserError(t("The broker answers, but Zigbee2MQTT is not there (topic {0}).", this.base), { cause: error });
            });
        } finally {
            client.end(true);
        }
    }

    async open(add) {
        const client = mqtt.connect(this.config.url, this.#options());
        this.#client = client;
        client.on("error", () => {});
        client.on("connect", () => {
            client.subscribe([`${this.base}/bridge/devices`, `${this.base}/bridge/state`, `${this.base}/+`, `${this.base}/+/availability`]);
        });
        client.on("close", () => this.#refresh());
        client.on("message", (topic, payload) => {
            const text = payload.toString();
            let data = text;
            try {
                data = JSON.parse(text);
            } catch {
                // старые версии присылают просто online/offline
            }
            const path = topic.slice(this.base.length + 1);
            if (path === "bridge/devices") return this.#devices(data, add);
            if (path === "bridge/state") {
                this.#bridgeUp = (data.state ?? data) === "online";
                return this.#refresh();
            }
            const name = path.replace(/\/availability$/, "");
            const lamp = [...this.lamps.values()].find(item => item.topic === name);
            if (!lamp) return;
            if (path !== name) {
                lamp.available = (data.state ?? data) === "online";
                return this.#refresh();
            }
            if (data.state) lamp.setPower(data.state === "ON");
        });
    }

    #devices(list, add) {
        for (const device of list) {
            const light = device.definition?.exposes?.find(item => item.type === "light");
            const features = new Map(light?.features.map(item => [item.name, item]) ?? []);
            if (!features.has("color_hs") && !features.has("color_xy")) continue;
            const id = `z2m:${device.ieee_address}`;
            let lamp = this.lamps.get(id);
            if (!lamp) {
                lamp = new Z2mLamp(id, device.friendly_name, this);
                this.lamps.set(id, lamp);
                add(lamp);
            }
            lamp.topic = device.friendly_name;
            const temp = features.get("color_temp");
            if (temp?.value_min) lamp.kelvinRange = [Math.round(1e6 / temp.value_max), Math.round(1e6 / temp.value_min)];
        }
        this.#refresh();
    }

    #refresh() {
        const up = Boolean(this.#client?.connected) && this.#bridgeUp;
        for (const lamp of this.lamps.values()) lamp.setOnline(up && lamp.available);
    }

    publish(topic, message) {
        return this.#client.publishAsync(`${this.base}/${topic}/set`, JSON.stringify(message));
    }

    reconnect() {
        this.#client?.reconnect();
    }

    async close() {
        await this.#client?.endAsync(true);
    }
}

class Z2mLamp extends SimpleLamp {
    nativeFade = true;
    minGap = 110;    // радиоканал Zigbee узкий: чаще — и команды встанут в очередь
    available = true;

    constructor(id, name, hub) {
        super(id, "zigbee", name);
        this.hub = hub;
        this.topic = name;
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        await this.hub.publish(this.topic, !on ? { state: "OFF" } : {
            state: "ON",
            brightness: Math.round(level),
            transition: Number(seconds.toFixed(1)),
            ...(kelvin ? { color_temp: Math.round(1e6 / kelvin) }
                : { color: { hue: Math.round(h * 360), saturation: Math.round(s * 100) } }),
        });
    }

    async reconnect() {
        this.hub.reconnect();
    }
}
