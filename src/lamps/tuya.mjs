import TuyAPI from "tuyapi";
import { UserError, withTimeout } from "../errors.mjs";
import { Heartbeat, SimpleLamp } from "./lamp.mjs";
import { t } from "../i18n.mjs";

const hex4 = v => Math.round(v).toString(16).padStart(4, "0");
const SEARCH_KEY = "0000000000000000"; // для поиска ключ не нужен, но библиотека его требует

/**
 * Лампы на платформе Tuya: их продают под десятками марок, а настраивают в Smart Life или Tuya Smart.
 * Управлять в обход облака можно, зная local key лампы.
 */
export class TuyaLamp extends SimpleLamp {
    minGap = 110;
    #device = null;
    #connecting = null;
    #v2 = true;      // новая схема команд: 20–24, старая: 1–5

    constructor({ id, name, config }) {
        super(id, "tuya", name);
        this.config = config;
        this.heart = new Heartbeat(this, { every: 8000, ping: () => this.#ping(), search: () => this.#search() });
    }

    start() {
        void this.heart.start();
    }

    async #connect() {
        if (this.#device?.isConnected()) return this.#device;
        this.#connecting ??= this.#open().finally(() => (this.#connecting = null));
        return this.#connecting;
    }

    async #open() {
        const { uid, key, ip, version } = this.config;
        const device = new TuyAPI({ id: uid, key, ip, version, issueRefreshOnConnect: false });
        device.on("error", () => {});
        device.on("disconnected", () => {
            if (this.#device === device) this.#device = null;
        });
        const read = ({ dps }) => this.#read(dps);
        device.on("data", read);
        device.on("dp-refresh", read);
        await withTimeout(device.connect(), 6000);
        this.#device = device;
        return device;
    }

    #read(dps) {
        if (!dps) return;
        if ("20" in dps) this.#v2 = true;
        else if ("1" in dps && "2" in dps) this.#v2 = false;
        const on = dps[20] ?? dps[1];
        if (typeof on === "boolean") this.setPower(on);
    }

    async #ping() {
        const device = await this.#connect();
        const status = await withTimeout(device.get({ schema: true }), 4000);
        if (!status?.dps) throw new Error(t("The lamp did not answer in time"));
        this.#read(status.dps);
    }

    async #search() {
        const found = await discoverTuya();
        const me = found.find(device => device.uid === this.config.uid);
        if (!me || me.ip === this.config.ip) return;
        this.config.ip = me.ip;
        this.emit("config");
        await this.reconnect();
    }

    async send({ on, h, s, kelvin, level }) {
        const device = await this.#connect();
        const share = level / 254;
        const v2 = this.#v2;
        const data = !on ? { [v2 ? 20 : 1]: false }
            : kelvin ? {
                [v2 ? 20 : 1]: true,
                [v2 ? 21 : 2]: "white",
                [v2 ? 22 : 3]: Math.round(v2 ? 10 + share * 990 : 25 + share * 230),
                [v2 ? 23 : 4]: Math.round(((kelvin - 2700) / 3800) * (v2 ? 1000 : 255)),
            }
                : { [v2 ? 20 : 1]: true, [v2 ? 21 : 2]: "color", [v2 ? 24 : 5]: v2 ? colorV2(h, s, share) : colorV1(h, s, share) };
        await withTimeout(Promise.resolve(device.set({ multiple: true, data, shouldWaitForResponse: false })), 4000);
    }

    async reconnect() {
        this.#device?.disconnect();
        this.#device = null;
        await this.heart.beat();
    }

    async close() {
        await super.close();
        this.heart.stop();
        this.#device?.disconnect();
        this.#device = null;
    }

    /** Подобрать версию протокола и убедиться, что ключ верный. */
    static async verify({ uid, key, ip }) {
        for (const version of ["3.3", "3.4", "3.5", "3.1"]) {
            const lamp = new TuyaLamp({ id: "check", name: "", config: { uid, key, ip, version } });
            try {
                await lamp.#ping();
                return version;
            } catch {
                // не та версия или не тот ключ: пробуем следующую
            } finally {
                await lamp.close();
            }
        }
        throw new UserError(t("The lamp rejected the key. Check the local key: it changes whenever the lamp is added to its app again."));
    }
}

/** HHHHSSSSVVVV: градусы, тысячные, тысячные */
const colorV2 = (h, s, v) => hex4(h * 360) + hex4(s * 1000) + hex4(Math.max(v * 1000, 10));

/** RRGGBBHHHHSSVV у ламп со старой прошивкой */
function colorV1(h, s, v) {
    const channel = n => {
        const k = (n + h * 6) % 6;
        return v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    };
    const byte = x => Math.round(x * 255).toString(16).padStart(2, "0");
    return [5, 3, 1].map(n => byte(channel(n))).join("") + hex4(h * 360) + byte(s) + byte(v);
}

export async function discoverTuya() {
    const probe = new TuyAPI({ id: "0", key: SEARCH_KEY });
    const found = await probe.find({ all: true, timeout: 7 }).catch(() => []); // лампы заявляют о себе раз в 5 секунд
    return (Array.isArray(found) ? found : []).map(({ id, ip }) => ({ kind: "tuya", uid: id, ip, name: `Tuya ${id.slice(-4)}`, color: true }));
}
