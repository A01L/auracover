import { EventEmitter } from "node:events";
import { hsvToRgb } from "../color.mjs";

const wrap = value => ((value % 1) + 1) % 1;
const mixHue = (a, b, t) => wrap(a + (wrap(b - a + 0.5) - 0.5) * t);

/**
 * Лампа любого протокола. Наружу у всех одинаковое поведение:
 *   set(patch, seconds, turnOn)  patch: { h, s } или { kelvin } и/или { level 1..254 }
 *   off(), reconnect(), close()
 * turnOn разрешает включить выключенную лампу. Без него лампа, которую выключили
 * из другого приложения, пропускает команды и остаётся выключенной.
 * События: link(online), power(on)
 */
export class Lamp extends EventEmitter {
    online = false;
    power = null;            // true/false, когда известно
    minGap = 50;             // чаще этого команды лампе вредны, мс
    kelvinRange = [2700, 6500];

    constructor(id, protocol, name) {
        super();
        Object.assign(this, { id, protocol, name });
    }

    setOnline(online) {
        if (online === this.online) return;
        this.online = online;
        this.emit("link", online);
        if (online && this.power !== null) this.emit("power", this.power);
    }

    /** Лампа сообщила, включена ли она */
    setPower(on) {
        if (on === this.power) return;
        this.power = on;
        if (this.online) this.emit("power", on);
    }

    async reconnect() {}
    async close() {}
}

/**
 * Лампа, у которой цвет, яркость и включение уходят одной командой. Плавный переход она либо
 * умеет сама (nativeFade), либо мы делаем его частыми маленькими шагами.
 * Наследник реализует send({ on, h, s, kelvin, level }, seconds).
 */
export class SimpleLamp extends Lamp {
    nativeFade = false;
    #now = { h: 0.08, s: 0.3, level: 128 };  // что лампа показывает сейчас
    #timer = null;

    async set(patch, seconds, turnOn) {
        if (this.power === false && !turnOn) return;
        const { kelvin, ...rest } = patch;
        const from = this.#now;
        const to = { ...from, ...rest };
        if (kelvin !== undefined) to.kelvin = kelvin;
        else if (patch.h !== undefined) delete to.kelvin;
        this.#stop();
        const steps = this.nativeFade ? 1 : Math.floor((seconds * 1000) / this.minGap);
        if (steps < 2) return this.#push(to, this.nativeFade ? seconds : 0);

        // Белый и цветной режимы у ламп отдельные, между ними по шагам не пройти: меняем только яркость
        const sameKind = (from.kelvin === undefined) === (to.kelvin === undefined);
        const started = performance.now();
        const at = t => ({
            ...to,
            ...(sameKind && to.kelvin === undefined && { h: from.s < 0.04 ? to.h : mixHue(from.h, to.h, t), s: from.s + (to.s - from.s) * t }),
            ...(sameKind && to.kelvin !== undefined && { kelvin: Math.round(from.kelvin + (to.kelvin - from.kelvin) * t) }),
            level: Math.max(1, Math.round(from.level + (to.level - from.level) * t)),
        });
        await this.#push(at(1 / steps), 0);
        const tick = async () => {
            const t = Math.min((performance.now() - started) / (seconds * 1000), 1);
            const timer = this.#timer;
            await this.#push(t >= 1 ? to : at(t), 0).catch(() => {});
            if (t < 1 && this.#timer === timer) this.#timer = setTimeout(tick, this.minGap);
        };
        this.#timer = setTimeout(tick, this.minGap);
    }

    async off() {
        this.#stop();
        await this.send({ ...this.#now, on: false }, 0);
        this.power = false;
    }

    async #push(state, seconds) {
        this.#now = state;
        await this.send({ ...state, on: true }, seconds);
        this.power = true;
    }

    #stop() {
        clearTimeout(this.#timer);
        this.#timer = null;
    }

    async close() {
        this.#stop();
    }
}

/** Оттенок и насыщенность -> [r, g, b] 0..255 */
export const hsToBytes = (h, s, v = 1) => hsvToRgb(h, s, v).map(c => Math.round(c * 255));

/**
 * Следит, на связи ли лампа, которую надо опрашивать: ping() отвечает состоянием или падает.
 * После двух пропусков лампа считается пропавшей, и её ищут заново.
 */
export class Heartbeat {
    #timer = null;
    #misses = 0;
    #busy = false;

    constructor(lamp, { every = 5000, ping, search }) {
        Object.assign(this, { lamp, every, ping, search });
    }

    start() {
        this.stop();
        this.#timer = setInterval(() => void this.beat(), this.every);
        return this.beat();
    }

    async beat() {
        if (this.#busy) return;
        this.#busy = true;
        try {
            await this.ping();
            this.#misses = 0;
            this.lamp.setOnline(true);
        } catch {
            if (++this.#misses >= 2 || !this.lamp.online) {
                this.lamp.setOnline(false);
                await this.search?.().catch(() => {});
            }
        } finally {
            this.#busy = false;
        }
    }

    stop() {
        clearInterval(this.#timer);
    }
}
