import { EventEmitter } from "node:events";
import { hexToHs } from "./color.mjs";

/*
 * Настроения SmartMood.
 *   colors — палитра, turn — через сколько ударов сменить цвет, every — или через сколько секунд, если ударов нет
 *   fade — как быстро сменить, punch — насколько вспыхивать на удар, floor/top — границы яркости
 *   decay — за сколько секунд гаснет вспышка
 */
export const MOODS = {
    aggressive: { name: "Rage", colors: ["#ff1400", "#ff4a00", "#ff0038", "#e00012", "#ff007a"], turn: 2, every: 2, fade: 0, punch: 1, floor: 0.12, top: 1, decay: 0.28 },
    drive: { name: "Drive", colors: ["#ff2bd0", "#00cfff", "#7a2bff", "#ff6a00", "#00f59b"], turn: 4, every: 3, fade: 0, punch: 0.9, floor: 0.22, top: 1, decay: 0.34 },
    groove: { name: "Groove", colors: ["#7a1cff", "#ff7a00", "#c4008f", "#2a3cff", "#ff2f45"], turn: 4, every: 4, fade: 0.25, punch: 0.85, floor: 0.2, top: 0.95, decay: 0.42 },
    calm: { name: "Tender", colors: ["#ff9fbd", "#ffc48a", "#ffe08f", "#a9e6c0", "#9fcaff", "#c9a6ff"], turn: 8, every: 7, fade: 2.6, punch: 0.3, floor: 0.55, top: 0.95, decay: 0.9 },
    ambient: { name: "Ambient", colors: ["#3c6da8", "#2a4a86", "#4d8fa6", "#35509c", "#5b7fb0"], turn: Infinity, every: 9, fade: 5, punch: 0, floor: 0.16, top: 0.42, decay: 2 },
    // Музыки нет: SmartMood смотрит, чем занят человек
    play: { name: "Game", colors: ["#2f6bff", "#5a3dff", "#1f9dff", "#7a4dff"], turn: Infinity, every: 24, fade: 6, punch: 0.45, floor: 0.6, top: 1, decay: 0.5 },
    work: { name: "Work", colors: ["#a9d4ff", "#b9e4ff", "#a6c8ff"], turn: Infinity, every: 60, fade: 8, punch: 0, floor: 0.88, top: 1, decay: 1 },
    rest: { name: "Rest", colors: ["#ff9a4d", "#ff7a59", "#ffb067", "#e8707f"], turn: Infinity, every: 26, fade: 8, punch: 0, floor: 0.26, top: 0.5, decay: 2 },
    silence: { name: "Silence", colors: ["#2f4a78", "#3a3f78"], turn: Infinity, every: 12, fade: 5, punch: 0, floor: 0.1, top: 0.1, decay: 2 },
};
export const EFFECTS = ["pulse", "bands", "wave"];

const FRESH_MS = 9000;      // первые секунды песни решаем быстро, дальше — осторожно
const CONFIRM = 3;          // сколько проверок подряд нужно, чтобы сменить настроение
const DWELL_MS = 5000;      // и сколько оно держится самое меньшее
const DEAF_MS = 1500;       // столько нет звука — значит, на ПК тихо: Windows в тишине ничего не присылает
const WAVE_SPEED = 7;       // метров в секунду: волна по комнате успевает пройти за полудолю

const clamp = (v, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);
const wrap = v => ((v % 1) + 1) % 1;
const average = list => list.reduce((a, b) => a + b, 0) / (list.length || 1);

/** По характеру музыки — настроение. Громкость не участвует: тихо включённый рэп остаётся рэпом. */
export function judge({ bpm, sure, hits, bass, noise, punch }) {
    if (hits < 0.5) return "ambient";
    const pace = clamp((bpm - 80) / 80) * Math.sqrt(clamp(sure));
    const arousal = 0.35 * clamp(hits / 5) + 0.25 * clamp(punch / 0.22) * clamp(hits / 1.5) + 0.2 * clamp(noise / 0.03) + 0.2 * pace;
    if (arousal < 0.33) return "calm";
    const laidBack = bpm < 106 && bass > 0.55;
    if (arousal < 0.6 || (laidBack && arousal < 0.72)) return "groove";
    return (bpm > 136 && sure > 0.35) || punch > 0.21 ? "aggressive" : "drive";
}

/**
 * Превращает звук и занятость человека в свет.
 * События: beat(strength) — пора вспыхнуть, mood(state)
 */
export class Conductor extends EventEmitter {
    #settings;
    #mood = "rest";
    #moodAt = -Infinity;
    #vote = { name: null, count: 0 };
    #judgedAt = 0;
    #color = 0;            // номер цвета в палитре
    #changedAt = 0;
    #beats = 0;
    #beatAt = -Infinity;
    #strength = 0;
    #bands = new Array(24).fill(0);
    #energy = 0;
    #character = null;
    #heardAt = -Infinity;  // когда звук был в последний раз
    #fedAt = 0;
    #struckAt = 0;
    #music = false;        // играет именно музыка, а не речь и не звуки игры
    #doubt = 0;            // с какого момента решение о музыке под сомнением
    #startedAt = 0;
    #noise = 0;            // сколько звуков сейчас даёт ПК, 0..1
    #busy = 0;             // насколько занят человек, 0..1
    #active = false;

    constructor(settings) {
        super();
        this.#settings = settings;
    }

    get options() {
        return this.#settings.music;
    }

    get #smart() {
        return this.options.source === "smart";
    }

    get mood() {
        if (this.#smart) return MOODS[this.#mood];
        return this.#music || this.#noise > 0.05 ? { ...MOODS.drive, name: "My colors" } : MOODS.silence;
    }

    get state() {
        const { bpm, sure = 0 } = this.#character ?? {};
        return { mood: this.#mood, name: MOODS[this.#mood].name, music: this.#music, bpm: this.#music && sure > 0.2 ? bpm : null };
    }

    reset() {
        this.#bands.fill(0);
        this.#beatAt = this.#heardAt = -Infinity;
        this.#character = null;
        this.#music = false;
    }

    /** Свежий разбор со страницы захвата: { bands, beat, hit, energy, silent, character } */
    feed({ bands, beat, hit, energy, silent, character }, now = performance.now()) {
        this.#bands = bands;
        this.#energy += (energy > this.#energy ? 0.5 : 0.12) * (energy - this.#energy);
        this.#character = character;
        const seconds = Math.min(Math.max(now - this.#fedAt, 0) / 1000, 0.2);
        this.#fedAt = now;
        if (!silent) this.#heardAt = now;
        this.#noise += (1 - Math.exp(-seconds / 6)) * (Math.min(energy * 2, 1) - this.#noise);
        this.#listen(silent ? 0 : character.musical, now);
        this.tick(now);

        const mood = this.mood;
        // Без музыки свет отзывается только на сильные звуки игры, и мягко
        const loud = mood.punch > 0 && hit > 0.6 && energy > 0.55 && now - this.#struckAt > 700;
        const strike = this.#music || !this.#smart ? beat : loud ? hit * 0.6 : 0;
        if (!strike) return;
        this.#struckAt = now;
        this.#beatAt = now;
        this.#strength = strike;
        if (++this.#beats % mood.turn === 0) this.#nextColor(now);
        if (mood.punch > 0) this.emit("beat", strike);
    }

    /** Мышь и клавиатура: 1 — пользуются прямо сейчас, 0 — нет. Что именно нажато, неизвестно. */
    touch(active, seconds) {
        // Занятым считаем через несколько секунд работы, отдыхающим — через четверть минуты покоя
        this.#busy += (1 - Math.exp(-seconds / (active ? 7 : 14))) * ((active ? 1 : 0) - this.#busy);
        if (this.#busy > 0.6) this.#active = true;
        else if (this.#busy < 0.25) this.#active = false;
        this.tick();
    }

    /** Решения, которые не ждут звука: в тишине он не приходит вовсе. */
    tick(now = performance.now()) {
        if (now - this.#heardAt > DEAF_MS) {
            this.#noise *= 0.8;
            this.#listen(0, now);
        }
        if (now - this.#judgedAt > 700) {
            this.#judgedAt = now;
            if (!this.#music) this.#decide(this.#occupation(), now);
            else this.#decide(judge(this.#character), now);
        }
        const mood = this.mood;
        const patience = (Number.isFinite(mood.turn) ? 1.6 : 1) * mood.every * 1000;
        if (now - this.#changedAt > patience) this.#nextColor(now);
    }

    /** Музыка или нет. Музыка главнее, поэтому признаём её быстро, а отпускаем не сразу: в песнях бывают паузы. */
    #listen(musical, now) {
        const change = this.#music ? musical < 0.3 : musical > 0.5;
        if (!change) return void (this.#doubt = 0);
        this.#doubt ||= now;
        if (now - this.#doubt < (this.#music ? 4000 : 900)) return;
        this.#music = !this.#music;
        this.#doubt = 0;
        this.#startedAt = now;
        this.#judgedAt = 0;
        this.emit("mood", this.state);
    }

    #occupation() {
        if (!this.#active) return "rest";
        return this.#noise > 0.12 ? "play" : "work";
    }

    #decide(name, now) {
        if (name === this.#mood) return void (this.#vote.count = 0);
        this.#vote = this.#vote.name === name ? { name, count: this.#vote.count + 1 } : { name, count: 1 };
        const fresh = now - this.#startedAt < FRESH_MS;
        const first = this.#moodAt < this.#startedAt;
        if (this.#vote.count < (first ? 1 : fresh ? 2 : CONFIRM) || (!fresh && now - this.#moodAt < DWELL_MS)) return;
        this.#mood = name;
        this.#moodAt = now;
        this.#vote.count = 0;
        this.#nextColor(now);
        this.emit("mood", this.state);
    }

    #nextColor(now) {
        this.#color++;
        this.#changedAt = now;
    }

    #palette() {
        return this.#smart ? this.mood.colors : this.options.colors;
    }

    /**
     * Место лампы в эффекте.
     * @param {object[]} places  все лампы с x, y; порядок слева направо задаёт полосы и волну
     */
    static layout(places, monitor) {
        const order = [...places].sort((a, b) => a.x - b.x);
        return new Map(places.map(place => [place.id, {
            index: order.indexOf(place), count: order.length,
            delay: (Math.hypot(place.x - monitor.x, place.y - monitor.y) / WAVE_SPEED) * 1000,
        }]));
    }

    /** Задержка вспышки для лампы, мс */
    delay(spot) {
        return this.options.effect === "wave" ? spot.delay : 0;
    }

    /**
     * Что лампе показать сейчас.
     * @returns {{h, s, share: number, seconds: number, wait: number}}  share — доля яркости, wait — мс до следующего вопроса
     */
    cue(spot, now = performance.now()) {
        const mood = this.mood;
        const palette = this.#palette();
        const strength = clamp(this.options.strength / 100);
        const spread = this.options.effect === "pulse" ? 0 : spot.index;
        const { h, s } = hexToHs(palette[(this.#color + spread) % palette.length]);
        // Чем сильнее ритм в настройках, тем темнее между ударами
        const floor = mood.top - (mood.top - mood.floor) * strength;
        const since = now - this.#beatAt - this.delay(spot);

        if (this.options.effect === "bands" && spot.count > 1 && mood.punch > 0 && (this.#music || !this.#smart)) {
            const size = this.#bands.length / spot.count;
            const slice = this.#bands.slice(Math.floor(spot.index * size), Math.ceil((spot.index + 1) * size));
            const level = Math.max(...slice) * 0.6 + average(slice) * 0.4;
            const share = floor + (mood.top - floor) * clamp((level - 0.25) / 0.6) ** 1.6;
            return { h, s, share, seconds: 0.1, wait: 70 };
        }
        if (since >= -5 && since < 45 && mood.punch > 0) {
            const share = floor + (mood.top - floor) * clamp(mood.punch * (0.55 + 0.45 * this.#strength));
            return { h, s, share, seconds: 0, wait: 60 };
        }
        const breath = mood.punch > 0
            ? 0.25 * this.#energy          // между ударами чуть подсвечивает громкостью
            : 0.5 + 0.5 * Math.sin(now / 1900 + spot.index * 1.4) * 0.7 + 0.3 * (this.#energy - 0.5);
        const share = clamp(floor + (mood.top - floor) * clamp(breath), 0.02, 1);
        const fading = since >= 0 && since < mood.decay * 1000;
        // В новое настроение входим за пару секунд, дальше цвета сменяются неспешно
        const fade = now - this.#moodAt < 4000 ? Math.min(mood.fade, 2.5) : mood.fade;
        const seconds = Math.max(fading ? mood.decay : 0.25, fade);
        return { h: wrap(h), s, share, seconds, wait: fading ? mood.decay * 1000 : 260 };
    }
}
