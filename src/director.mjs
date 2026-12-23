import { EventEmitter } from "node:events";
import { ColorAnalyzer, hexToHs } from "./color.mjs";
import { delay } from "./errors.mjs";

/*
 * Скорости режима «Экран».
 *   rate — отправок в секунду, hold — сколько новый цвет должен продержаться, чтобы ему поверить,
 *   tau — сглаживание мелких изменений, fade — переход внутри лампы, dip — до какой доли гаснуть при смене цвета.
 */
export const SPEEDS = {
    calm: { rate: 2.5, hold: 450, tau: 800, fade: 0.8, dip: 0.12, fps: 8 },
    normal: { rate: 4, hold: 180, tau: 300, fade: 0.4, dip: 0.2, fps: 10 },
    fast: { rate: 7, hold: 70, tau: 90, fade: 0.2, dip: 0.35, fps: 15 },
    ultra: { rate: 16, hold: 0, tau: 0, fade: 0, dip: 1, fps: 30 },
};
const FAR_HUE = 45 / 360;       // дальше этого оттенки не перетекают, а сменяются через затемнение
const FAR_IN_SCENE = 110 / 360; // в пресетах плавный ход через соседние оттенки красив сам по себе
const PALE = 0.25;              // бледный цвет может менять оттенок незаметно
const OWN_OFF_MS = 3000;        // отчёт о своём выключении приходит с задержкой
const wrap = value => ((value % 1) + 1) % 1;
const hueStep = (from, to) => wrap(to - from + 0.5) - 0.5;
const far = (a, b, limit = FAR_HUE) => Math.min(a.s, b.s) > PALE && Math.abs(hueStep(a.h, b.h)) > limit;

/**
 * Решает, чем светить одной лампе, и отправляет это в неё.
 * stage — общее для всех ламп: { sceneOf(), epoch, conductor, place(id), spot(id), mask(id), fitted }
 * События: show({h, s, kelvin, level, seconds, dip}) — что лампа делает сейчас, held(bool), failure(error), step(index)
 */
export class Director extends EventEmitter {
    #lamp;
    #settings;
    #stage;
    #analyzer = new ColorAnalyzer();
    #shown = null;      // последнее состояние, которое подтвердила лампа
    #run = 0;           // номер текущей программы: старая программа видит чужой номер и заканчивается
    #turnOn = true;     // включать лампу разрешено только при запуске и смене режима
    #heldOff = false;   // лампу выключили снаружи: другое приложение или голос
    #ownOff = -Infinity;
    #rtt = 60;          // сколько лампа отвечает, мс
    // Режим «Экран»
    #raw = null;
    #smooth = null;
    #candidate = null;
    #frameAt = 0;
    #wake = null;       // прервать ожидание: сменилась программа или настройка
    #onFrame = null;    // прервать ожидание нового кадра
    #tail = Promise.resolve(); // программы идут строго по очереди, команды не накладываются
    #dirty = false;     // яркость поменяли посреди шага пресета

    constructor(lamp, settings, stage) {
        super();
        this.#lamp = lamp;
        this.#settings = settings;
        this.#stage = stage;
        lamp.on("link", online => {
            this.#shown = null; // после обесточивания лампа могла забыть цвет
            if (online) this.restart();
            else this.#run++;
        });
        lamp.on("power", on => this.#onPower(on));
    }

    get lamp() {
        return this.#lamp;
    }

    /** Лампу исключили из подсветки: она погашена и не слушает общие режимы. */
    get muted() {
        return this.#stage.place(this.#lamp.id).on === false;
    }

    get #mode() {
        return this.muted ? "off" : this.#settings.mode;
    }

    get heldOff() {
        return this.#heldOff;
    }

    get rtt() {
        return Math.round(this.#rtt);
    }

    /** Новый режим или пресет: лампу можно включить. */
    play() {
        this.#heldOff = false;
        this.#turnOn = true;
        this.restart();
    }

    /** Начать текущую программу заново, не включая лампу, которую выключили снаружи. */
    restart() {
        const run = ++this.#run;
        this.#wake?.();
        this.#onFrame?.();
        this.#smooth = this.#candidate = null;
        if (!this.#lamp.online || this.#heldOff) return;
        this.#tail = this.#tail.then(() => this.#program(run));
    }

    /** Подвинули ручку: применить на ходу. */
    adjust() {
        const mode = this.#mode;
        if (mode === "color" || mode === "white") return this.restart();
        this.#dirty = true;
        if (mode === "scene") this.#wake?.();
    }

    stop() {
        this.#run++;
        this.#wake?.();
        this.#onFrame?.();
    }

    /** Оставить лампу в спокойном состоянии перед выходом, сном или выключением ПК. */
    async finish(mode) {
        this.stop();
        if (mode === "keep" || this.#heldOff || this.muted || !this.#lamp.online) return;
        this.#turnOn = false;
        await Promise.race([this.#tail, delay(1000)]); // дать дойти команде, которая уже в пути
        if (mode === "off") return this.#off();
        await this.#white();
    }

    /** Кадр экрана, уже разобранный для всех ламп сразу */
    frame(frame) {
        if (this.muted) return;
        this.#raw = this.#analyzer.analyze(frame, this.#settings.saturation, this.#stage.mask(this.#lamp.id), this.#stage.fitted);
        this.#frameAt = performance.now();
        this.#onFrame?.();
    }

    /** Удар в музыке: вспыхнуть сразу, а не по расписанию. */
    beat() {
        if (this.#mode === "music") this.#wake?.();
    }

    // --- программы ------------------------------------------------------------

    async #program(run) {
        let failures = 0;
        while (run === this.#run) {
            try {
                const mode = this.#mode;
                if (mode === "off") await this.#off();
                else if (mode === "white") await this.#white();
                else if (mode === "color") await this.#go(this.#custom(), 0.3);
                else if (mode === "scene") await this.#playScene(run);
                else if (mode === "music") await this.#playMusic(run);
                else await this.#followScreen(run);
                this.#turnOn = false;
                await delay(60); // ручку крутят быстрее, чем лампе полезно слушать
                return;
            } catch (error) {
                if (run !== this.#run) return;
                this.#shown = null;
                this.emit("failure", error);
                await this.#pause(Math.min(500 * 2 ** failures++, 8000));
            }
        }
    }

    #level(share = 1) {
        const own = this.#stage.place(this.#lamp.id).brightness / 100;
        return Math.max(1, Math.round((this.#settings.brightness / 100) * own * share * 254));
    }

    #custom() {
        const { h, s } = this.#stage.place(this.#lamp.id).color ?? this.#settings.color;
        return { h, s, level: this.#level() };
    }

    async #off() {
        this.#ownOff = performance.now();
        this.emit("show", { level: 0, seconds: 0.3 });
        await this.#lamp.off();
        this.#shown = null;
    }

    async #white() {
        const [warm, cold] = this.#lamp.kelvinRange;
        const kelvin = Math.min(Math.max(this.#settings.whiteKelvin, warm), cold);
        const level = this.#level();
        this.emit("show", { kelvin, level, seconds: 0.4 });
        await this.#lamp.set({ kelvin, level }, 0.4, this.#turnOn);
        this.#shown = { h: 0.08, s: 0, level, white: true };
    }

    /**
     * Прийти к цвету. Близкие оттенки перетекают. Далёкие сменяются через короткое затемнение:
     * иначе лампа по дороге от красного к зелёному показала бы жёлтый или белый.
     */
    async #go(target, seconds, dip = 0.2, limit = FAR_HUE) {
        const from = this.#shown;
        const turnOn = this.#turnOn;
        const started = performance.now();
        if (from && dip < 1 && seconds > 0 && far(from, target, limit)) {
            this.emit("show", { ...target, seconds, dip });
            const down = Math.max(0.1, seconds * 0.4);
            const low = Math.max(1, Math.round(Math.min(from.level, target.level) * dip));
            const { h, s, level } = target;
            await this.#lamp.set({ level: low }, down, turnOn);
            await delay(down * 1000 - (performance.now() - started));
            await this.#lamp.set({ h, s }, 0, turnOn);
            await this.#lamp.set({ level }, Math.max(0.1, seconds * 0.6), turnOn);
        } else {
            this.emit("show", { ...target, seconds });
            const patch = {};
            const sameColor = from && !from.white &&
                Math.abs(hueStep(from.h, target.h)) * target.s < 0.004 && Math.abs(from.s - target.s) < 0.01;
            if (!sameColor) Object.assign(patch, { h: target.h, s: target.s });
            if (!from || from.level !== target.level || turnOn) patch.level = target.level;
            const busy = Object.keys(patch).length > 0;
            if (busy) await this.#lamp.set(patch, seconds, turnOn);
            if (busy) this.#rtt += 0.2 * (performance.now() - started - this.#rtt);
        }
        this.#turnOn = false;
        this.#shown = { ...target };
    }

    /**
     * Все лампы идут по общим часам: шаг и его начало считаются от одного момента,
     * поэтому они не расходятся, даже если одна отвечает медленнее.
     */
    async #playScene(run) {
        const scene = this.#stage.sceneOf();
        if (!scene) return;
        const { steps } = scene;
        const shift = this.#settings.sceneSpread ? this.#stage.spot(this.#lamp.id).index : 0; // лампы по очереди
        // Пресет из одного цвета — это просто ровный свет
        const still = steps.length === 1 && !scene.flicker;
        for (let count = 0, begins = this.#stage.epoch; ; count++) {
            if (!scene.loop && count >= steps.length) return;
            const item = steps[(count + shift) % steps.length];
            const pace = 1000 / this.#settings.sceneSpeed;
            const [fadeMs, holdMs] = [item.fade * pace, item.hold * pace];
            const ends = begins + Math.max(fadeMs + holdMs, 150);
            if (!still && performance.now() > ends) { // подключились посреди пресета: догоняем остальных
                begins = ends;
                continue;
            }
            const { h, s } = hexToHs(item.color);
            this.emit("step", (count + shift) % steps.length);
            const left = begins + fadeMs - performance.now();
            await this.#go({ h, s, level: this.#level(item.level / 100) }, Math.min(Math.max(left, 0) / 1000, 60), 0.2, FAR_IN_SCENE);
            if (still) return;
            await this.#pause(begins + fadeMs - performance.now());
            if (run !== this.#run) return;
            await this.#dwell(run, { h, s }, item, scene.flicker, ends);
            if (run !== this.#run) return;
            begins = ends;
        }
    }

    async #playMusic(run) {
        const { conductor } = this.#stage;
        while (run === this.#run) {
            const started = performance.now();
            const cue = conductor.cue(this.#stage.spot(this.#lamp.id), started);
            const level = this.#level(cue.share);
            const from = this.#shown;
            // Мелочь не отправляем: у лампы хватает забот с ударами
            const same = from && !from.white && Math.abs(from.level - level) < Math.max(3, level * 0.05) &&
                Math.abs(hueStep(from.h, cue.h)) * cue.s < 0.01 && Math.abs(from.s - cue.s) < 0.03;
            if (!same) await this.#go({ h: cue.h, s: cue.s, level }, cue.seconds, 1);
            await this.#pause(Math.max(cue.wait, this.#lamp.minGap) - (performance.now() - started));
        }
    }

    /** Постоять на цвете. С flicker яркость дышит, как пламя. */
    async #dwell(run, color, item, flicker, until) {
        const left = () => until - performance.now();
        this.#dirty = false;
        while (run === this.#run && left() > 0) {
            if (flicker > 0) {
                const seconds = 0.2 + Math.random() * 0.4;
                const share = (item.level / 100) * (1 - flicker * 0.7 * Math.random());
                await this.#go({ ...color, level: this.#level(share) }, seconds);
                await this.#pause(Math.min(seconds * 1000, left()));
            } else {
                await this.#pause(left());
                if (this.#dirty && run === this.#run) await this.#go({ ...color, level: this.#level(item.level / 100) }, 0.2);
            }
            this.#dirty = false;
        }
    }

    async #followScreen(run) {
        let last = performance.now();
        while (run === this.#run) {
            const speed = SPEEDS[this.#settings.speed];
            const started = performance.now();
            const target = this.#track(speed, started - last, started);
            last = started;
            const send = target && this.#worthSending(target);
            if (send) await this.#go(target, speed.fade, speed.dip);
            // Ждём свой темп, но не чаще, чем лампа успевает отвечать: очередь команд не копится
            const ultra = speed === SPEEDS.ultra;
            const gap = Math.max(1000 / speed.rate, this.#lamp.minGap, ultra ? this.#rtt * 1.2 : 0);
            await this.#pause(gap - (performance.now() - started));
            if (ultra && !send && run === this.#run) await this.#nextFrame(250);
        }
    }

    /** Сглаживает цвет экрана. Крупную смену оттенка принимает целиком, без промежуточных цветов. */
    #track(speed, elapsed, now) {
        const raw = this.#raw;
        if (!raw || now - this.#frameAt > 60_000) return null;
        const current = this.#smooth;
        if (!current || speed.tau === 0) {
            this.#smooth = { ...raw };
        } else {
            const alpha = 1 - Math.exp(-elapsed / speed.tau);
            current.level += alpha * (raw.level - current.level);
            if (far(current, raw)) {
                const steady = this.#candidate && Math.abs(hueStep(this.#candidate.h, raw.h)) < FAR_HUE;
                if (!steady) this.#candidate = { h: raw.h, since: now };
                if (now - this.#candidate.since >= speed.hold) {
                    Object.assign(current, { h: raw.h, s: raw.s, level: raw.level });
                    this.#candidate = null;
                }
            } else {
                this.#candidate = null;
                current.h = current.s < PALE ? raw.h : wrap(current.h + alpha * hueStep(current.h, raw.h));
                current.s += alpha * (raw.s - current.s);
            }
        }
        const { h, s, level } = this.#smooth;
        const low = this.#settings.darkLevel / 100;
        return { h, s, level: this.#level(Math.min(low + (1 - low) * level, 1)) };
    }

    #worthSending(target) {
        const sent = this.#shown;
        if (!sent || sent.white) return true;
        const hue = Math.abs(hueStep(sent.h, target.h)) * 360 * Math.max(sent.s, target.s);
        const step = Math.max(3, sent.level * 0.06); // в темноте глаз замечает меньшие изменения
        const floor = this.#level(this.#settings.darkLevel / 100);
        return hue > 6 || Math.abs(sent.s - target.s) > 0.06 || Math.abs(sent.level - target.level) >= step ||
            (target.level === floor && sent.level !== floor);
    }

    // --- служебное ------------------------------------------------------------

    /** Пауза, которую прерывает смена программы. */
    #pause(ms) {
        return this.#wait(ms, done => (this.#wake = done));
    }

    #nextFrame(ms) {
        return this.#wait(ms, done => (this.#onFrame = done));
    }

    #wait(ms, arm) {
        if (!(ms > 0)) return Promise.resolve();
        return new Promise(resolve => {
            const done = () => {
                clearTimeout(timer);
                arm(null);
                resolve();
            };
            const timer = setTimeout(done, ms);
            arm(done);
        });
    }

    #onPower(on) {
        if (!on && this.#turnOn) return; // сейчас сами включим
        const own = this.#mode === "off" || performance.now() - this.#ownOff < OWN_OFF_MS;
        if (!on && !own && !this.#heldOff) {
            this.#heldOff = true;
            this.stop();
            this.emit("show", { level: 0, seconds: 0.3 });
            this.emit("held", true);
        } else if (on && this.#heldOff) {
            this.#heldOff = false;
            this.#shown = null;
            this.emit("held", false);
            this.restart();
        }
    }
}
