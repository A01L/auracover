import { createHash } from "node:crypto";
import https from "node:https";
import { UserError } from "../errors.mjs";
import { Heartbeat, SimpleLamp } from "./lamp.mjs";
import { t } from "../i18n.mjs";

/** Мост Philips Hue: через него доступны Zigbee-лампы Hue, IKEA, Innr и других марок. */
export class HueBridge {
    #agent = new https.Agent({ keepAlive: true, rejectUnauthorized: false });
    lamps = new Map();

    /** config: { ip, user, print } — print запоминает сертификат моста при знакомстве */
    constructor(config) {
        this.config = config;
        this.name = "Philips Hue";
    }

    #request(method, path, body) {
        const { ip, port = 443, print } = this.config;
        return new Promise((resolve, reject) => {
            const request = https.request({ host: ip, port, path, method, agent: this.#agent, timeout: 3000 }, response => {
                // Сертификат у моста свой, самоподписанный: сверяем его с тем, что видели при привязке
                const cert = response.socket.getPeerCertificate?.();
                const seen = cert?.raw ? createHash("sha256").update(cert.raw).digest("hex") : print;
                if (print && seen !== print) {
                    response.destroy();
                    return reject(new Error(t("The Hue bridge presented a different certificate")));
                }
                this.config.print ??= seen;
                let text = "";
                response.on("data", chunk => (text += chunk));
                response.on("end", () => {
                    try {
                        resolve(JSON.parse(text));
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            request.on("timeout", () => request.destroy(new Error(t("The Hue bridge did not answer"))));
            request.on("error", reject);
            request.end(body && JSON.stringify(body));
        });
    }

    async pair() {
        const [answer] = await this.#request("POST", "/api", { devicetype: "auracover#windows" }).catch(error => {
            throw new UserError(t("The Hue bridge does not answer at {0}. Check the address.", this.config.ip), { cause: error });
        });
        if (answer?.error?.type === 101) throw new UserError(t("Press the round button on the Hue bridge and try again within 30 seconds."));
        if (!answer?.success) throw new UserError(t("The Hue bridge refused access."));
        this.config.user = answer.success.username;
    }

    async list() {
        const lights = await this.#request("GET", `/api/${this.config.user}/lights`);
        if (Array.isArray(lights)) throw new UserError(t("The Hue bridge has forgotten Auracover. Connect it again."));
        return Object.entries(lights).filter(([, light]) => light.state.hue !== undefined)
            .map(([index, light]) => ({ index, uid: light.uniqueid, name: light.name, on: light.state.on, reachable: light.state.reachable }));
    }

    command(index, state) {
        return this.#request("PUT", `/api/${this.config.user}/lights/${index}/state`, state);
    }

    async open(add) {
        const refresh = async () => {
            const lights = await this.list();
            for (const light of lights) {
                const id = `hue:${light.uid}`;
                if (!this.lamps.has(id)) {
                    const lamp = new HueLamp(id, light, this);
                    this.lamps.set(id, lamp);
                    add(lamp);
                }
                const lamp = this.lamps.get(id);
                lamp.index = light.index;
                lamp.setPower(light.on);
                lamp.setOnline(light.reachable);
                // Мост пропускает около 10 команд в секунду на всех
                lamp.minGap = 100 * lights.length;
            }
        };
        const all = { online: false, setOnline: on => !on && [...this.lamps.values()].forEach(lamp => lamp.setOnline(false)) };
        this.heart = new Heartbeat(all, { every: 5000, ping: refresh });
        await this.heart.start();
    }

    async close() {
        this.heart?.stop();
        this.#agent.destroy();
    }
}

class HueLamp extends SimpleLamp {
    nativeFade = true;
    kelvinRange = [2000, 6500];

    constructor(id, { name, index }, bridge) {
        super(id, "zigbee", name);
        Object.assign(this, { index, bridge });
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        await this.bridge.command(this.index, !on ? { on: false } : {
            on: true,
            bri: Math.round(level),
            transitiontime: Math.round(seconds * 10),
            ...(kelvin ? { ct: Math.min(Math.max(Math.round(1e6 / kelvin), 153), 500) }
                : { hue: Math.round(h * 65535), sat: Math.round(s * 254) }),
        });
    }

    async reconnect() {
        await this.bridge.heart.beat();
    }
}
