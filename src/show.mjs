import { EventEmitter } from "node:events";
import { GRID_H, GRID_W, readFrame } from "./color.mjs";
import { Director } from "./director.mjs";
import { Conductor } from "./music.mjs";
import { mask } from "./zones.mjs";

/**
 * Все лампы вместе: у каждой свой Director, а режим, часы, кадр и музыка общие.
 * События: show(id, {...}), held(), failure(id, error), step(index), mood(state)
 */
export class Show extends EventEmitter {
    directors = new Map();
    epoch = performance.now();
    #settings;
    #masks = new Map();
    #spots = new Map();
    #timers = new Set();

    constructor(registry, settings, sceneOf) {
        super();
        this.#settings = settings;
        this.sceneOf = sceneOf;
        this.conductor = new Conductor(settings.values);
        this.conductor.on("beat", () => this.#beat());
        this.conductor.on("mood", state => this.emit("mood", state));
        registry.on("added", lamp => this.#add(lamp));
        registry.on("removed", lamp => this.#remove(lamp));
    }

    #add(lamp) {
        this.#settings.welcome(lamp); // место в комнате и свои настройки
        const director = new Director(lamp, this.#settings.values, this);
        this.directors.set(lamp.id, director);
        director.on("show", show => this.emit("show", lamp.id, show));
        director.on("held", () => this.emit("held"));
        director.on("failure", error => this.emit("failure", lamp.id, error));
        director.on("step", index => director === this.#first && this.emit("step", index));
        this.arrange();
        if (lamp.online) director.restart(); // успела подключиться раньше, чем за ней начали следить
    }

    #remove(lamp) {
        this.directors.get(lamp.id)?.stop();
        this.directors.delete(lamp.id);
        this.arrange();
    }

    get #first() {
        return this.directors.values().next().value;
    }

    get #all() {
        return [...this.directors.values()];
    }

    get online() {
        return this.#all.some(director => director.lamp.online);
    }

    /** Все лампы, которые на связи и участвуют, выключены снаружи */
    get heldOff() {
        const active = this.#all.filter(director => director.lamp.online && !director.muted);
        return active.length > 0 && active.every(director => director.heldOff);
    }

    get rtt() {
        return Math.max(0, ...this.#all.filter(director => director.lamp.online && !director.muted).map(director => director.rtt));
    }

    // --- то, о чём спрашивает Director ------------------------------------------------

    place(id) {
        return this.#settings.values.lamps[id] ?? { on: true, brightness: 100 };
    }

    spot(id) {
        return this.#spots.get(id) ?? { index: 0, count: 1, delay: 0 };
    }

    mask(id) {
        return this.#masks.get(id) ?? null;
    }

    /** Якорь стоит на экране, остальные зоны — на картинке без чёрных полос кино */
    get fitted() {
        return this.#settings.values.area !== "anchor";
    }

    /** Лампу передвинули, сменили алгоритм или размер зоны: пересчитать, кто куда смотрит. */
    arrange() {
        const { room, area, focusSize, anchorSize } = this.#settings.values;
        const places = [...this.directors.keys()].map(id => ({ id, ...this.place(id) }));
        this.#masks = new Map(places.map(place => [place.id, mask(area, place, { monitor: room.monitor, focusSize, anchorSize })]));
        this.#spots = Conductor.layout(places.filter(place => place.on !== false), room.monitor);
    }

    /** Маски для подсветки зон в окне: по 64×36 байт на лампу */
    zones() {
        return [...this.#masks].filter(([, weights]) => weights)
            .map(([id, weights]) => ({ id, weights: Uint8Array.from(weights, v => Math.round(v * 255)) }));
    }

    // --- управление всеми сразу ------------------------------------------------------------

    play() {
        this.epoch = performance.now();
        for (const director of this.#all) director.play();
    }

    adjust() {
        for (const director of this.#all) director.adjust();
    }

    /** Одну лампу включили в подсветку или исключили */
    toggle(id) {
        this.arrange();
        this.directors.get(id)?.play();
    }

    restart(id) {
        this.directors.get(id)?.restart();
    }

    stop() {
        for (const timer of this.#timers) clearTimeout(timer);
        this.#timers.clear();
        for (const director of this.#all) director.stop();
    }

    finish(mode) {
        return Promise.all(this.#all.map(director => director.finish(mode)));
    }

    frame(pixels, width = GRID_W, height = GRID_H) {
        const frame = readFrame(pixels, width, height);
        for (const director of this.#all) director.frame(frame);
    }

    #beat() {
        for (const [id, director] of this.directors) {
            const wait = this.conductor.delay(this.spot(id));
            if (wait < 8) {
                director.beat();
                continue;
            }
            const timer = setTimeout(() => {
                this.#timers.delete(timer);
                director.beat();
            }, wait);
            this.#timers.add(timer);
        }
    }
}
