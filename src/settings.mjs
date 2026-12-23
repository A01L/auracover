import fs from "node:fs";
import path from "node:path";
import { cleanScene, LIMITS, SYSTEM_SCENES } from "./scenes.mjs";
import { SPEEDS } from "./director.mjs";
import { LANGUAGES } from "./i18n.mjs";
import { EFFECTS } from "./music.mjs";
import { AREAS } from "./zones.mjs";

export const MODES = ["screen", "music", "color", "white", "scene", "off"];

const DEFAULTS = {
    mode: "screen",
    lastMode: "screen",     // к чему вернуться кнопкой питания
    exitMode: "white",      // white | off | keep: что делать при выходе, сне и выключении ПК
    speed: "normal",
    brightness: 100,        // проценты, общая для всех режимов
    darkLevel: 2,           // проценты: яркость на чёрных сценах в режиме «Экран»
    saturation: 1.15,
    area: "immerse",        // откуда брать цвет: см. zones.mjs
    focusSize: 0.45,
    anchorSize: 0.22,
    whiteKelvin: 4000,
    color: { h: 0.05, s: 0.9 },
    swatches: ["#ff5a1f", "#ff2d6f", "#8a4bff", "#2f7bff", "#16d9c2", "#7dff5a"],
    sceneId: SYSTEM_SCENES[0].id,
    sceneSpeed: 1,
    sceneSpread: false,     // лампы играют пресет со сдвигом, одна за другой
    scenes: [],
    music: { source: "smart", effect: "pulse", strength: 80, colors: ["#ff2d6f", "#8a4bff", "#16d9c2"] },
    room: { width: 4, depth: 3, monitor: { x: 2, y: 0.55, angle: 0 } }, // метры, вид сверху
    lamps: {},              // место и личные настройки каждой лампы
    devices: [],            // лампы, к которым подключаемся напрямую по Wi-Fi
    hubs: [],               // мосты Hue, Zigbee2MQTT, USB-стик
    display: "primary",
    language: "en",
    firstRunDone: false,
    paired: false,          // после привязки Bluetooth больше не нужен
};

const between = (lo, hi) => v => typeof v === "number" && v >= lo && v <= hi;
const oneOf = (...list) => v => list.includes(v);
const flag = v => typeof v === "boolean";
const text = v => typeof v === "string" && v.length < 200;
const color = v => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const hs = v => between(0, 1)(v?.h) && between(0, 1)(v?.s);
const spot = v => between(0, 1)(v?.x) && between(0, 1)(v?.y);
const LAMP_CHECKS = {
    name: v => typeof v === "string" && v.length > 0 && v.length <= 40,
    x: between(0, 12), y: between(0, 12),
    height: oneOf("high", "middle", "low"),
    on: flag,
    brightness: between(5, 100),
    anchor: spot,
    color: v => v === null || hs(v),   // свой цвет в режиме «Свой цвет», null — как у всех
};
// Куда ставим новые лампы, пока человек не разложил их сам
const PLACES = [
    { x: 3, y: 1.6, height: "high" }, { x: 0.7, y: 0.6, height: "middle" }, { x: 3.3, y: 0.6, height: "middle" },
    { x: 0.6, y: 2.3, height: "low" }, { x: 3.4, y: 2.3, height: "low" }, { x: 2, y: 2.6, height: "high" },
];
const CHECKS = {
    mode: oneOf(...MODES),
    lastMode: oneOf(...MODES.filter(mode => mode !== "off")),
    exitMode: oneOf("white", "off", "keep"),
    speed: oneOf(...Object.keys(SPEEDS)),
    brightness: between(1, 100),
    darkLevel: between(0, 40),
    saturation: between(0, 2),
    whiteKelvin: between(2000, 6500),
    color: hs,
    swatches: v => Array.isArray(v) && v.length <= 12 && v.every(color),
    area: oneOf(...AREAS),
    focusSize: between(0.15, 1),
    anchorSize: between(0.08, 0.6),
    sceneSpread: flag,
    music: v => oneOf("smart", "own")(v?.source) && oneOf(...EFFECTS)(v.effect) && between(0, 100)(v.strength) &&
        Array.isArray(v.colors) && v.colors.length >= 1 && v.colors.length <= 6 && v.colors.every(color),
    room: v => between(2, 12)(v?.width) && between(2, 12)(v?.depth) &&
        between(0, 12)(v.monitor?.x) && between(0, 12)(v.monitor?.y) && between(-180, 180)(v.monitor?.angle),
    devices: v => Array.isArray(v) && v.every(item => text(item?.kind) && text(item.uid)),
    hubs: v => Array.isArray(v) && v.every(item => text(item?.kind)),
    sceneId: text,
    sceneSpeed: between(0.25, 4),
    display: text,
    language: oneOf(...Object.keys(LANGUAGES)),
    firstRunDone: flag,
    paired: flag,
};

const SECRETS = ["key", "user", "password", "network"]; // ключи и пароли на диск идут только зашифрованными

export class Settings {
    #file;
    #vault;
    #timer = null;
    values = structuredClone(DEFAULTS);

    /** vault: { seal(text), open(text) } — шифрование средствами Windows */
    constructor(dir, vault) {
        this.#file = path.join(dir, "settings.json");
        this.#vault = vault;
        try {
            const saved = JSON.parse(fs.readFileSync(this.#file, "utf8"));
            for (const list of ["devices", "hubs"]) saved[list] = (saved[list] ?? []).map(item => this.#unseal(item));
            // Ambient Lamp 1.0 хранил яркость в шкале лампы
            if ("brightnessMax" in saved) {
                saved.brightness = Math.max(1, Math.round((saved.brightnessMax / 254) * 100));
                saved.darkLevel = Math.min(40, Math.round((saved.brightnessMin / 254) * 100));
            }
            this.#merge(saved);
        } catch {
            // Первый запуск или повреждённый файл: берём значения по умолчанию
        }
    }

    #seal(item) {
        const open = {}, secret = {};
        for (const [key, value] of Object.entries(item)) (SECRETS.includes(key) ? secret : open)[key] = value;
        return Object.keys(secret).length ? { ...open, sealed: this.#vault.seal(JSON.stringify(secret)) } : open;
    }

    #unseal({ sealed, ...item }) {
        if (!sealed) return item;
        try {
            return { ...item, ...JSON.parse(this.#vault.open(sealed)) };
        } catch {
            return item; // файл перенесли с другого ПК: лампу придётся подключить заново
        }
    }

    /** Новой лампе — место в комнате и обычные настройки. Знакомой — её прежние. */
    welcome(lamp) {
        const { lamps } = this.values;
        if (lamps[lamp.id]) return;
        const taken = Object.values(lamps);
        const free = PLACES.find(place => !taken.some(item => Math.hypot(item.x - place.x, item.y - place.y) < 0.3)) ??
            { x: 0.5 + Math.random() * 3, y: 0.8 + Math.random() * 1.8, height: "middle" };
        lamps[lamp.id] = { ...free, on: true, brightness: 100, anchor: { x: 0.5, y: 0.5 }, color: null };
        this.update({});
    }

    updateLamp(id, patch) {
        const lamp = this.values.lamps[id];
        if (!lamp) return;
        for (const [key, value] of Object.entries(patch)) if (LAMP_CHECKS[key]?.(value)) lamp[key] = value;
        this.update({});
    }

    forgetLamp(id) {
        delete this.values.lamps[id];
        this.update({});
    }

    #merge(patch) {
        for (const [key, value] of Object.entries(patch)) {
            if (key === "scenes" && Array.isArray(value)) {
                this.values.scenes = value.map(cleanScene).filter(Boolean).slice(0, LIMITS.scenes);
            } else if (key === "lamps" && value && typeof value === "object") {
                for (const [id, saved] of Object.entries(value)) {
                    const lamp = { x: 2, y: 1.5, height: "high", on: true, brightness: 100, anchor: { x: 0.5, y: 0.5 }, color: null };
                    for (const [name, item] of Object.entries(saved ?? {})) if (LAMP_CHECKS[name]?.(item)) lamp[name] = item;
                    this.values.lamps[id] = lamp;
                }
            } else if (CHECKS[key]?.(value)) {
                this.values[key] = value;
            }
        }
    }

    /** Меняет значения сразу, а на диск пишет, когда ручку перестали крутить. */
    update(patch) {
        this.#merge(patch);
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.save(), 600);
    }

    save() {
        clearTimeout(this.#timer);
        const temp = `${this.#file}.tmp`; // переименование атомарно: обрыв питания файл не испортит
        const { devices, hubs, ...rest } = this.values;
        const safe = { ...rest, devices: devices.map(item => this.#seal(item)), hubs: hubs.map(item => this.#seal(item)) };
        fs.writeFileSync(temp, JSON.stringify(safe, null, 2));
        fs.renameSync(temp, this.#file);
    }
}
