import { hexToHs, hsToHex } from "./color.js";
import { line, MINUS, panel, PLUS, RAINBOW, svg } from "./parts.js";
import { animate, Spring } from "./shape.js";
import { Choice, el } from "./widgets.js";
import { percent, t } from "../src/i18n.mjs";

const EFFECTS = {
    pulse: [t("Pulse"), t("All lamps flash together on every beat")],
    bands: [t("Equalizer"), t("Each lamp gets its own band, bass on the left")],
    wave: [t("Wave"), t("Each beat spreads from the monitor across the room")],
};
const COUNT = 24;
// Что говорим про каждое настроение, пока оно включено
const ABOUT = {
    aggressive: t("Fast and hard: red, flashing on every beat"), drive: t("A dance beat: neon colors"),
    groove: t("Rap and thick bass: violet with fire"), calm: t("Quiet and slow: bright pastels"),
    ambient: t("Background with no beat: cold steel"), play: t("You are in a game: deep blue, loud sounds a touch brighter"),
    work: t("You are working: steady cool light, nothing flickers"), rest: t("Silence, hands free: warm dusk"),
};
const GROUPS = [[t("Music is playing"), ["aggressive", "drive", "groove", "calm", "ambient"]], [t("No music"), ["play", "work", "rest"]]];

export function musicView({ change, flush }) {
    let state = null;
    let slot = 0;
    const music = () => state.settings.music;
    const set = patch => change({ music: { ...music(), ...patch } });

    // --- эквалайзер: столбики на пружинах, поэтому падают мягко, а взлетают сразу
    const canvas = el("canvas", { class: "eq", width: 656, height: 152, role: "img", "aria-label": t("Equalizer of the music playing now") });
    const context = canvas.getContext("2d");
    const bars = Array.from({ length: COUNT }, () => new Spring(0, 240, 24));
    let flash = 0;
    let quiet = null;
    let color = "#0a0a0b";
    const draw = dt => {
        let more = false;
        for (const bar of bars) more = bar.step(dt) || more;
        flash = Math.max(0, flash - dt * 4);
        context.clearRect(0, 0, 656, 152);
        const step = 656 / COUNT;
        bars.forEach((bar, i) => {
            const height = 18 + Math.max(0, Math.min(bar.value, 1)) * 134;
            context.fillStyle = "#0a0a0b";
            context.beginPath();
            context.roundRect(i * step + 4, 152 - height, step - 8, height, (step - 8) / 2);
            context.fill();
            if (flash > 0) {
                context.globalAlpha = flash;
                context.fillStyle = color;
                context.fill();
                context.globalAlpha = 1;
            }
        });
        return more || flash > 0;
    };

    const mood = el("h2");
    const tempo = el("p", { class: "quiet small", style: "margin-top:3px" });
    const colors = el("div", { class: "moodcolors" });
    const source = new Choice({
        label: t("Where colors come from"), items: [["smart", "SmartMood"], ["own", t("My colors")]],
        onInput: value => {
            set({ source: value });
            flush();
            paint();
        },
    });
    const smart = el("div", { class: "moods" },
        el("p", { class: "small", style: "margin-bottom:12px" }, t("When music plays, the light follows it. When it stops, SmartMood notices whether your mouse and keyboard are busy. "),
            t("It never sees which keys you press.")),
        el("div", { class: "chips" }));
    const slots = el("div", { class: "swatches", style: "margin:16px 0 8px" });
    const recolor = (key, value) => {
        const list = [...music().colors];
        const hs = { ...hexToHs(list[slot]), [key]: value };
        if (key === "h") hs.s = Math.max(hs.s, 0.05); // у белого оттенка не видно
        list[slot] = hsToHex(hs);
        set({ colors: list });
        paintSlots();
    };
    const [hue, hueLine] = line(t("Hue"), { min: 0, max: 359, format: v => `${v}°`, track: RAINBOW, onInput: v => recolor("h", v / 360), onDone: flush });
    const [saturation, saturationLine] = line(t("Vividness"), { min: 0, max: 100, format: percent, onInput: v => recolor("s", v / 100), onDone: flush });
    const own = el("div", {}, slots, hueLine, saturationLine);

    const effect = new Choice({
        label: t("Effect"), items: Object.entries(EFFECTS).map(([id, [name]]) => [id, name]),
        onInput: value => {
            set({ effect: value });
            flush();
            paint();
        },
    });
    const hint = el("p", { class: "quiet small", style: "margin-top:10px;height:20px" });
    const [strength, strengthLine] = line(t("Beat power"), { min: 0, max: 100, format: percent, onInput: v => set({ strength: v }), onDone: flush });

    function paintSlots() {
        const list = music().colors;
        slot = Math.min(slot, list.length - 1);
        slots.replaceChildren(...list.map((item, i) => el("button", {
            type: "button", class: "swatch", style: `--c:${item}`, "aria-label": t("Color {0}", i + 1), "aria-pressed": String(i === slot),
            onclick: () => {
                slot = i;
                paintSlots();
            },
        })));
        if (list.length < 6) {
            slots.append(el("button", {
                type: "button", class: "swatch add", "aria-label": t("Add a color"), title: t("Add a color"),
                onclick: () => {
                    const { h, s } = hexToHs(list[slot]);
                    set({ colors: [...list, hsToHex({ h: (h + 0.17) % 1, s: Math.max(s, 0.6) })] });
                    slot = list.length;
                    flush();
                    paintSlots();
                },
            }, svg(PLUS)));
        }
        if (list.length > 1) {
            slots.append(el("button", {
                type: "button", class: "swatch add", "aria-label": t("Remove the selected color"), title: t("Remove the selected color"),
                onclick: () => {
                    set({ colors: list.filter((_, i) => i !== slot) });
                    flush();
                    paintSlots();
                },
            }, svg(MINUS)));
        }
        const { h, s } = hexToHs(list[slot]);
        hue.set(Math.round(h * 360) % 360);
        saturation.set(Math.round(s * 100));
        saturation.paint(`linear-gradient(90deg, #fff, ${hsToHex({ h, s: 1 })})`);
        paintMood();
    }

    function paintMood() {
        const { mood: now, moods, online, heldOff, settings } = state;
        const playing = online && !heldOff && settings.mode === "music" && now;
        const isSmart = music().source === "smart";
        mood.textContent = !playing ? "SmartMood" : isSmart ? t(state.moods[now.mood].name) : now.music ? t("Music is playing") : t("Play some music");
        tempo.textContent = !playing ? "" : isSmart ? ABOUT[now.mood] : now.bpm ? t("{0} beats per minute", now.bpm) : "";
        const palette = isSmart ? moods[playing ? now.mood : "rest"].colors : music().colors;
        colors.replaceChildren(...palette.map(item => el("i", { style: `background:${item}` })));
        for (const node of smart.querySelectorAll("[data-mood]")) node.classList.toggle("active", Boolean(playing) && node.dataset.mood === now.mood);
    }

    function paint() {
        const isSmart = music().source === "smart";
        source.set(music().source);
        effect.set(music().effect);
        strength.set(music().strength);
        smart.hidden = !isSmart;
        own.hidden = isSmart;
        const solo = state.lamps.filter(lamp => lamp.on !== false).length < 2 && music().effect !== "pulse";
        hint.textContent = solo ? t("Comes alive with two or more lamps") : EFFECTS[music().effect][1];
        const chips = smart.lastElementChild;
        if (!chips.children.length) {
            chips.append(...GROUPS.map(([title, ids]) => el("div", {}, el("span", { class: "quiet small" }, title),
                ...ids.map(id => el("span", { class: "mood", "data-mood": id, title: ABOUT[id] },
                    el("i", { style: `background:linear-gradient(100deg, ${state.moods[id].colors.slice(0, 4).join(", ")})` }), t(state.moods[id].name))))));
        }
        paintSlots();
    }

    return {
        heights: [214, 322, 148],
        nodes: [
            [panel(el("div", { style: "width:240px;height:62px" }, mood, tempo), canvas, colors)],
            [panel(source.node, smart, own)],
            [panel(effect.node, hint, strengthLine)],
        ],
        update(next) {
            state = next;
            paint();
            animate(draw);
        },
        mood: () => paintMood(),
        sound({ bands, beat }) {
            bands.forEach((value, i) => {
                const bar = bars[i];
                bar.target = value;
                if (value > bar.value) bar.value += (value - bar.value) * 0.7;
            });
            if (beat) {
                flash = Math.max(flash, 0.5 + beat * 0.5);
                color = getComputedStyle(document.documentElement).getPropertyValue("--lamp");
            }
            clearTimeout(quiet);
            quiet = setTimeout(() => { // звук кончился: столбики опадают
                for (const bar of bars) bar.target = 0;
                animate(draw);
            }, 400);
            animate(draw);
        },
    };
}
