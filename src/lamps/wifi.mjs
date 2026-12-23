import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import { delay, withTimeout } from "../errors.mjs";
import { Heartbeat, hsToBytes, SimpleLamp } from "./lamp.mjs";

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const percent = level => clamp(Math.round((level / 254) * 100), 1, 100);

/** Широковещательные адреса всех сетевых карт: на ПК их часто несколько, и 255.255.255.255 уходит не туда. */
function broadcasts() {
    const found = Object.values(os.networkInterfaces()).flat()
        .filter(item => item.family === "IPv4" && !item.internal)
        .map(item => {
            const ip = item.address.split(".").map(Number);
            const mask = item.netmask.split(".").map(Number);
            return ip.map((part, i) => (part & mask[i]) | (~mask[i] & 255)).join(".");
        });
    return [...new Set([...found, "255.255.255.255"])];
}

const localAddresses = () => Object.values(os.networkInterfaces()).flat()
    .filter(item => item.family === "IPv4" && !item.internal).map(item => item.address);

async function openSocket(port = 0) {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    socket.on("error", () => {});
    await new Promise((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(port, resolve);
    });
    socket.setBroadcast(true);
    return socket;
}

/** Разослать запрос и собрать ответы за отведённое время. */
async function survey({ message, port, listen = 0, targets, multicast = false, parse, ms = 1800 }) {
    const found = new Map();
    const sockets = [];
    try {
        const sources = multicast ? localAddresses() : [null];
        for (const source of sources.length ? sources : [null]) {
            const socket = await openSocket(listen).catch(() => null);
            if (!socket) continue;
            sockets.push(socket);
            if (multicast && source) socket.setMulticastInterface(source);
            socket.on("message", (data, remote) => {
                const device = parse(data, remote);
                if (device) found.set(device.uid, { ...device, ip: device.ip ?? remote.address });
            });
        }
        for (let round = 0; round < 3; round++) { // UDP теряется: повторяем
            for (const socket of sockets) for (const target of targets) socket.send(message, port, target, () => {});
            await delay(ms / 3);
        }
    } finally {
        for (const socket of sockets) socket.close();
    }
    return [...found.values()];
}

const json = data => {
    try {
        return JSON.parse(data.toString());
    } catch {
        return null;
    }
};

/** Лампа, которую программа сама ищет в сети по серийному номеру: адрес может смениться после перезагрузки роутера. */
class NetworkLamp extends SimpleLamp {
    constructor({ id, name, config }) {
        super(id, config.kind, name);
        this.config = config;
        this.heart = new Heartbeat(this, { ping: () => this.ping(), search: () => this.#search() });
    }

    start() {
        void this.heart.start();
    }

    async #search() {
        const seen = await FAMILIES[this.config.kind].discover();
        const me = seen.find(device => device.uid === this.config.uid);
        if (!me || me.ip === this.config.ip) return;
        this.config.ip = me.ip;
        this.emit("config");
        await this.disconnect?.();
        await this.ping();
        this.setOnline(true);
    }

    async reconnect() {
        await this.disconnect?.();
        await this.heart.beat();
    }

    async close() {
        await super.close();
        this.heart.stop();
        await this.disconnect?.();
    }
}

/** Общий сокет UDP с ожиданием ответа. */
class UdpLamp extends NetworkLamp {
    #socket = null;
    #waiting = [];

    async socket() {
        this.#socket ??= openSocket().then(socket => {
            socket.on("message", (data, remote) => {
                if (remote.address !== this.config.ip) return;
                const reply = this.decode(data);
                this.#waiting = this.#waiting.filter(({ accept, resolve }) => {
                    if (reply === null || !accept(reply)) return true;
                    resolve(reply);
                    return false;
                });
            });
            return socket;
        });
        return this.#socket;
    }

    async fire(message, port) {
        const socket = await this.socket();
        await new Promise((resolve, reject) => socket.send(message, port, this.config.ip, error => (error ? reject(error) : resolve())));
    }

    async ask(message, port, accept, ms = 1500) {
        const answer = new Promise(resolve => this.#waiting.push({ accept, resolve }));
        await this.fire(message, port);
        return withTimeout(answer, ms);
    }

    async disconnect() {
        const socket = await this.#socket?.catch(() => null);
        this.#socket = null;
        this.#waiting = [];
        socket?.close();
    }
}

// --- WiZ (Philips WiZ и лампы на его прошивке) --------------------------------------------

class WizLamp extends UdpLamp {
    minGap = 60;
    kelvinRange = [2200, 6500];
    decode = json;

    async ping() {
        const { result } = await this.ask(JSON.stringify({ method: "getPilot", params: {} }), 38899, r => r.method === "getPilot");
        this.setPower(Boolean(result?.state));
    }

    async send({ on, h, s, kelvin, level }) {
        const params = !on ? { state: false } : { dimming: clamp(percent(level), 10, 100), ...(kelvin
            ? { temp: clamp(kelvin, ...this.kelvinRange) } : wizColor(h, s)) };
        await this.fire(JSON.stringify({ id: 1, method: "setPilot", params }), 38899);
    }
}

function wizColor(h, s) {
    const [r, g, b] = hsToBytes(h, s);
    return { r, g, b };
}

const wiz = {
    title: "WiZ",
    discover: () => survey({
        port: 38899,
        targets: broadcasts(),
        message: JSON.stringify({ method: "getSystemConfig", params: {} }),
        parse(data) {
            const reply = json(data);
            if (reply?.method !== "getSystemConfig" || !reply.result?.mac) return null;
            const { mac, moduleName = "" } = reply.result;
            // В имени модуля RGB — цветная, TW/DW — только белая
            return { kind: "wiz", uid: mac, name: `WiZ ${mac.slice(-4).toUpperCase()}`, color: !/DW|TW|SOCKET/i.test(moduleName) };
        },
    }),
    create: options => new WizLamp(options),
};

// --- Yeelight (и старые лампы Xiaomi) ------------------------------------------------------

/**
 * Обычное соединение Yeelight терпит около 60 команд в минуту. Поэтому просим лампу саму
 * подключиться к нам («музыкальный режим»): там ограничения нет.
 */
class YeelightLamp extends NetworkLamp {
    nativeFade = true;
    minGap = 600;        // без музыкального режима чаще нельзя: лампа отключит нас
    kelvinRange = [1700, 6500];
    #control = null;
    #music = null;
    #musicServer = null;
    #next = 1;
    #replies = new Map();
    #last = {};

    async #connect() {
        if (this.#control && !this.#control.destroyed) return this.#control;
        const socket = net.connect({ host: this.config.ip, port: this.config.port ?? 55443 });
        socket.setNoDelay(true);
        socket.on("error", () => {});
        this.#control = socket;
        try {
            await withTimeout(new Promise((resolve, reject) => {
                socket.once("connect", resolve);
                socket.once("error", reject);
            }), 2500);
        } catch (error) {
            socket.destroy();
            throw error;
        }
        let tail = "";
        socket.on("data", data => {
            const lines = (tail + data).split("\r\n");
            tail = lines.pop();
            for (const line of lines) {
                const reply = json(line);
                if (reply?.method === "props") this.#props(reply.params);
                else if (reply?.id) this.#replies.get(reply.id)?.(reply);
            }
        });
        void this.#openMusic();
        return socket;
    }

    #props({ power }) {
        if (power) this.setPower(power === "on");
    }

    async #openMusic() {
        const server = net.createServer(socket => {
            socket.setNoDelay(true);
            socket.on("error", () => {});
            socket.on("close", () => {
                if (this.#music !== socket) return;
                this.#music = null;
                this.minGap = 600;
            });
            this.#music = socket;
            this.minGap = 40;
            server.close(); // нужно ровно одно соединение
        });
        this.#musicServer?.close();
        this.#musicServer = server;
        server.on("error", () => {});
        server.listen(0, "0.0.0.0", async () => {
            const host = this.#control?.localAddress;
            if (host) await this.#ask("set_music", [1, host, server.address().port]).catch(() => server.close());
        });
    }

    async #ask(method, params) {
        const socket = await this.#connect();
        const id = this.#next++;
        const reply = new Promise(resolve => this.#replies.set(id, resolve));
        socket.write(`${JSON.stringify({ id, method, params })}\r\n`);
        try {
            const answer = await withTimeout(reply, 2000);
            if (answer.error) throw new Error(answer.error.message);
            return answer.result;
        } finally {
            this.#replies.delete(id);
        }
    }

    async #tell(method, params) {
        if (!this.#music) return this.#ask(method, params);
        this.#music.write(`${JSON.stringify({ id: this.#next++, method, params })}\r\n`); // в этом режиме лампа не отвечает
    }

    async ping() {
        const [power] = await this.#ask("get_prop", ["power"]);
        this.setPower(power === "on");
        if (!this.#music) void this.#openMusic();
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        const last = this.#last;
        if (!on) {
            this.#last = {};
            return this.#tell("set_power", ["off", "smooth", 300]);
        }
        const fade = seconds >= 0.03 ? ["smooth", Math.round(seconds * 1000)] : ["sudden", 0];
        const jobs = [];
        if (this.power === false) jobs.push(this.#tell("set_power", ["on", "sudden", 0]));
        const color = kelvin ? `k${kelvin}` : `${Math.round(h * 359)},${Math.round(s * 100)}`;
        if (last.color !== color) {
            jobs.push(kelvin ? this.#tell("set_ct_abx", [clamp(kelvin, ...this.kelvinRange), ...fade])
                : this.#tell("set_hsv", [Math.round(h * 359), Math.round(s * 100), ...fade]));
        }
        const bright = percent(level);
        if (last.bright !== bright) jobs.push(this.#tell("set_bright", [bright, ...fade]));
        this.#last = { color, bright };
        await Promise.all(jobs);
    }

    async disconnect() {
        this.#musicServer?.close();
        this.#music?.destroy();
        this.#control?.destroy();
        this.#music = this.#control = null;
        this.#last = {};
    }
}

const yeelight = {
    title: "Yeelight",
    discover: () => survey({
        port: 1982,
        multicast: true,
        targets: ["239.255.255.250"],
        message: "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1982\r\nMAN: \"ssdp:discover\"\r\nST: wifi_bulb\r\n",
        parse(data) {
            const head = Object.fromEntries(data.toString().split("\r\n").map(line => {
                const at = line.indexOf(":");
                return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
            }));
            const [, ip, port] = /yeelight:\/\/([\d.]+):(\d+)/.exec(head.location ?? "") ?? [];
            if (!ip || !head.id) return null;
            return {
                kind: "yeelight", uid: head.id, ip, port: Number(port), color: /\bset_hsv\b/.test(head.support ?? ""),
                name: head.name || `Yeelight ${head.model ?? ""}`.trim(),
            };
        },
    }),
    create: options => new YeelightLamp(options),
};

// --- LIFX ------------------------------------------------------------------------------------

const LIFX_SOURCE = 0x41555241;
function lifxPacket(type, target, payload = Buffer.alloc(0), { ask = false } = {}) {
    const packet = Buffer.alloc(36 + payload.length);
    packet.writeUInt16LE(packet.length, 0);
    packet.writeUInt16LE(1024 | 0x1000 | (target ? 0 : 0x2000), 2); // протокол, адресный пакет, всем
    packet.writeUInt32LE(LIFX_SOURCE, 4);
    if (target) Buffer.from(target, "hex").copy(packet, 8);
    packet.writeUInt8(ask ? 1 : 0, 22);
    packet.writeUInt16LE(type, 32);
    payload.copy(packet, 36);
    return packet;
}
const lifxParse = data => (data.length < 36 ? null
    : { type: data.readUInt16LE(32), target: data.subarray(8, 14).toString("hex"), body: data.subarray(36) });

class LifxLamp extends UdpLamp {
    nativeFade = true;
    minGap = 50; // больше 20 пакетов в секунду LIFX не советует
    kelvinRange = [2500, 6500];
    decode = lifxParse;

    async ping() {
        const { body } = await this.ask(lifxPacket(101, this.config.uid, undefined, { ask: true }), 56700, r => r.type === 107);
        this.setPower(body.readUInt16LE(10) > 0);
        this.name ||= body.subarray(12, 44).toString().replace(/\0.*$/s, "");
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        const ms = Math.round(seconds * 1000);
        if (!on || this.power === false) {
            const power = Buffer.alloc(6);
            power.writeUInt16LE(on ? 65535 : 0, 0);
            power.writeUInt32LE(on ? 0 : 300, 2);
            await this.fire(lifxPacket(117, this.config.uid, power), 56700);
            if (!on) return;
        }
        const color = Buffer.alloc(13);
        color.writeUInt16LE(kelvin ? 0 : Math.round(h * 65535), 1);
        color.writeUInt16LE(kelvin ? 0 : Math.round(s * 65535), 3);
        color.writeUInt16LE(Math.round((level / 254) * 65535), 5);
        color.writeUInt16LE(clamp(kelvin ?? 3500, 2500, 9000), 7);
        color.writeUInt32LE(ms, 9);
        await this.fire(lifxPacket(102, this.config.uid, color), 56700);
    }
}

const lifx = {
    title: "LIFX",
    discover: () => survey({
        port: 56700,
        targets: broadcasts(),
        message: lifxPacket(2, null, undefined, { ask: true }),
        parse(data) {
            const reply = lifxParse(data);
            if (reply?.type !== 3) return null;
            return { kind: "lifx", uid: reply.target, name: `LIFX ${reply.target.slice(-4).toUpperCase()}`, color: true };
        },
    }),
    create: options => new LifxLamp(options),
};

// --- Govee: лента или лампа с включённым «LAN Control» в приложении Govee Home ------------------

/** Ответы Govee приходят только на порт 4002, поэтому сокет один на все лампы. */
const govee = {
    title: "Govee",
    listeners: new Set(),
    socket: null,

    async open() {
        this.socket ??= openSocket(4002).then(socket => {
            socket.on("message", (data, remote) => {
                const msg = json(data)?.msg;
                if (msg) for (const listener of this.listeners) listener(msg, remote);
            });
            socket.unref();
            return socket;
        });
        return this.socket;
    },

    async send(ip, cmd, data, port = 4003) {
        const socket = await this.open();
        await new Promise((resolve, reject) =>
            socket.send(JSON.stringify({ msg: { cmd, data } }), port, ip, error => (error ? reject(error) : resolve())));
    },

    async discover() {
        const found = new Map();
        const listener = ({ cmd, data }, remote) => {
            if (cmd !== "scan" || !data?.device) return;
            found.set(data.device, { kind: "govee", uid: data.device, ip: data.ip ?? remote.address, name: `Govee ${data.sku ?? ""}`.trim(), color: true });
        };
        this.listeners.add(listener);
        try {
            const socket = await this.open();
            for (let round = 0; round < 3; round++) {
                for (const source of localAddresses()) {
                    try {
                        socket.setMulticastInterface(source);
                    } catch {
                        continue; // карта пропала, пока искали
                    }
                    await this.send("239.255.255.250", "scan", { account_topic: "reserve" }, 4001).catch(() => {});
                }
                await delay(600);
            }
        } finally {
            this.listeners.delete(listener);
        }
        return [...found.values()];
    },
    create: options => new GoveeLamp(options),
};

class GoveeLamp extends NetworkLamp {
    minGap = 100;
    kelvinRange = [2000, 9000];
    #bright = null;

    async ping() {
        let listener;
        const answer = new Promise(resolve => {
            listener = ({ cmd, data }, remote) => {
                if (cmd === "devStatus" && remote.address === this.config.ip) resolve(data);
            };
            govee.listeners.add(listener);
        });
        try {
            await govee.send(this.config.ip, "devStatus", {});
            const data = await withTimeout(answer, 1500);
            this.setPower(data.onOff === 1);
        } finally {
            govee.listeners.delete(listener);
        }
    }

    async send({ on, h, s, kelvin, level }) {
        const { ip } = this.config;
        if (!on) return govee.send(ip, "turn", { value: 0 });
        if (this.power === false) await govee.send(ip, "turn", { value: 1 });
        const [r, g, b] = kelvin ? [0, 0, 0] : hsToBytes(h, s);
        await govee.send(ip, "colorwc", { color: { r, g, b }, colorTemInKelvin: kelvin ? clamp(kelvin, ...this.kelvinRange) : 0 });
        const bright = percent(level);
        if (bright !== this.#bright) await govee.send(ip, "brightness", { value: bright });
        this.#bright = bright;
    }
}

// --- WLED: самодельные и готовые ленты на ESP -----------------------------------------------------

class WledLamp extends NetworkLamp {
    nativeFade = true;
    minGap = 45;
    kelvinRange = [2000, 6500];

    async #state(method, body) {
        const response = await fetch(`http://${this.config.ip}/json/state`, {
            method, signal: AbortSignal.timeout(2000),
            ...(body && { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
        });
        if (!response.ok) throw new Error(`WLED: status ${response.status}`);
        return response.json();
    }

    async ping() {
        const { on } = await this.#state("GET");
        this.setPower(on);
    }

    async send({ on, h, s, kelvin, level }, seconds) {
        if (!on) return void (await this.#state("POST", { on: false, tt: 3 }));
        const col = kelvin ? kelvinToRgb(kelvin) : hsToBytes(h, s);
        await this.#state("POST", { on: true, bri: Math.round(level), tt: Math.round(seconds * 10), seg: [{ fx: 0, col: [col] }] });
    }
}

/** Приближение цвета нагретого тела для лент без отдельного белого канала */
function kelvinToRgb(kelvin) {
    const t = kelvin / 100;
    const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
    const g = t <= 66 ? 99.47 * Math.log(t) - 161.1 : 288.1 * (t - 60) ** -0.0755;
    const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5 * Math.log(t - 10) - 305;
    return [r, g, b].map(v => Math.round(clamp(v, 0, 255)));
}

const wled = {
    title: "WLED",
    /** WLED объявляет себя по mDNS; спрашиваем службу _wled._tcp напрямую */
    discover: async () => {
        const found = await survey({
            port: 5353,
            multicast: true,
            targets: ["224.0.0.251"],
            message: mdnsQuestion("_wled._tcp.local"),
            parse: (data, remote) => (data.includes("_wled") && data.readUInt16BE(6) > 0 ? { uid: remote.address, ip: remote.address } : null),
        });
        const known = await Promise.all(found.map(({ ip }) => wled.inspect(ip).catch(() => null)));
        return known.filter(Boolean);
    },
    async inspect(ip) {
        const response = await fetch(`http://${ip}/json/info`, { signal: AbortSignal.timeout(2000) });
        const { mac, name } = await response.json();
        return { kind: "wled", uid: mac, ip, name: name || "WLED", color: true };
    },
    create: options => new WledLamp(options),
};

function mdnsQuestion(name) {
    const labels = name.split(".").map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
    // Один вопрос PTR с просьбой ответить прямо нам (старший бит класса)
    return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 12, 0x80, 1])]);
}

export const FAMILIES = { wiz, yeelight, lifx, govee, wled };

/** Найти все обычные Wi-Fi лампы в сети. */
export async function discoverWifi() {
    const lists = await Promise.all(Object.values(FAMILIES).map(family => family.discover().catch(() => [])));
    return lists.flat();
}

