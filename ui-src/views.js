import { fromHex, hexToHs, hsToHex, hsToRgb, kelvinToHs, rgbToHs } from "./color.js";
import { MINUS, PLUS, RAINBOW, svg } from "./parts.js";
import { musicView } from "./view-music.js";
import { addView, roomView } from "./view-room.js";
import { screenView } from "./view-screen.js";
import { Choice, Dial, el, Fader, toggle } from "./widgets.js";
import { decimal, LANGUAGES, percent, plural, t } from "../src/i18n.mjs";

const seconds = v => t("{0} s", decimal(v < 10 ? Number(v.toFixed(1)) : Math.round(v)));
/** Полоска пресета: цвета шагов, приглушённые их яркостью. */
function gradient(steps) {
    const colors = steps.map(step => `color-mix(in oklab, ${step.color} ${Math.round(45 + step.level * 0.55)}%, #050507)`);
    return colors.length > 1 ? `linear-gradient(100deg, ${colors.join(", ")})` : colors[0];
}

export function createViews(app) {
    const { act, change, flush, host, arcPath } = app;
    let state = null;
    let open = null;
    const built = {};

    const panel = (width, ...children) => el("div", { class: "panel", style: `width:${width}px` }, ...children);

    // --- Свой цвет ----------------------------------------------------------------------

    function colorView() {
        let color = { h: 0, s: 1 };
        const send = next => {
            color = next;
            const value = { h: Number(next.h.toFixed(4)), s: Number(next.s.toFixed(4)) };
            const lamp = app.selected();
            if (lamp) {
                lamp.color = value;
                sendOne(lamp.id, value);
            } else {
                // Правим всех сразу: личные цвета больше не нужны
                if (state.lamps.some(item => item.color)) {
                    for (const item of state.lamps) item.color = null;
                    void act("same-color");
                }
                change({ color: value });
            }
            paint();
        };
        let oneTimer = null;
        const sendOne = (id, value) => {
            clearTimeout(oneTimer);
            oneTimer = setTimeout(() => act("lamp", { id, patch: { color: value } }), 40);
        };
        const code = el("b");
        const hue = new Dial({
            label: t("Hue"), size: 138, sweep: 360, wrap: true, min: 0, max: 360, step: 1, format: v => `${Math.round(v)}°`,
            onInput: value => send({ h: value / 360, s: color.s }), onDone: flush,
        });
        const rgb = [[t("Red"), "#f22"], [t("Green"), "#1c3"], [t("Blue"), "#26f"]].map(([label, tint], i) => new Fader({
            label, vertical: true, length: 136, min: 0, max: 255, output: el("span", { class: "value" }),
            track: `linear-gradient(0deg, #1a1a1c, ${tint})`,
            onInput(value) {
                const parts = rgb.map(fader => fader.value / 255);
                parts[i] = value / 255;
                const next = rgbToHs(...parts);
                if (next.s === 0) next.h = color.h; // у серого нет оттенка: помним прежний
                send(next);
            },
            onDone: flush,
        }));
        const saturation = new Fader({
            label: t("Vividness"), vertical: true, length: 136, min: 0, max: 100, format: percent, output: el("span", { class: "value" }),
            onInput: value => send({ h: color.h, s: value / 100 }), onDone: flush,
        });
        const hex = el("input", {
            class: "field hex", "aria-label": t("Color code"), maxlength: 7, spellcheck: "false",
            onkeydown: event => event.key === "Enter" && hex.blur(),
            onblur() {
                const text = hex.value.trim().replace(/^#?/, "#");
                const full = /^#[0-9a-f]{3}$/i.test(text) ? `#${[...text.slice(1)].map(c => c + c).join("")}` : text;
                if (/^#[0-9a-f]{6}$/i.test(full)) {
                    send(hexToHs(full));
                    flush();
                }
                paint();
            },
        });
        const swatches = el("div", { class: "swatches" });

        function paint() {
            hue.set(color.h * 360);
            const parts = hsToRgb(color.h, color.s);
            rgb.forEach((fader, i) => fader.set(Math.round(parts[i] * 255)));
            saturation.set(Math.round(color.s * 100));
            saturation.paint(`linear-gradient(0deg, #fff, ${hsToHex({ h: color.h, s: 1 })})`);
            code.textContent = hsToHex(color).toUpperCase();
            if (document.activeElement !== hex) hex.value = hsToHex(color).toUpperCase();
        }

        let swatchKey = "";
        function paintSwatches() {
            const list = state.settings.swatches;
            const key = list.join();
            if (key === swatchKey) return;
            swatchKey = key;
            swatches.replaceChildren(...list.map(item => el("button", {
                type: "button", class: "swatch", style: `--c:${item}`, "aria-label": t("Color {0}", item), title: t("Right-click to remove"),
                onclick: () => {
                    send(hexToHs(item));
                    flush();
                },
                oncontextmenu: event => {
                    event.preventDefault();
                    change({ swatches: list.filter(other => other !== item) });
                    flush();
                    paintSwatches();
                },
            })));
            const add = el("button", {
                type: "button", class: "swatch add", "aria-label": t("Remember this color"), title: t("Remember this color"),
                onclick: () => {
                    const item = hsToHex(color);
                    change({ swatches: [...list.filter(other => other !== item), item].slice(-12) });
                    flush();
                    paintSwatches();
                },
            }, svg(PLUS));
            swatches.append(add);
        }

        const wheel = el("div", { class: "dialwrap", style: "width:236px;height:236px;margin:22px auto 0" },
            el("div", { class: "huering" }), hue.node, el("div", { class: "reading" }, code));
        code.style.fontSize = "20px";
        const column = (fader, name) => el("div", {}, fader.output, fader.node, el("span", { class: "quiet small" }, name));
        return {
            heights: [288, 238, 158],
            nodes: [
                [el("div", { class: "panel", style: "width:380px;padding:0" }, wheel)],
                [panel(380, el("div", { class: "mixer" },
                    column(rgb[0], t("Red")), column(rgb[1], t("Green")), column(rgb[2], t("Blue")), column(saturation, t("Vividness"))))],
                [panel(380, el("div", { class: "row", style: "margin:-4px 0 14px" }, el("h2", {}, t("My colors")), hex), swatches)],
            ],
            update() {
                if (![hue, saturation, ...rgb].some(control => control.held)) color = { ...(app.selected()?.color ?? state.settings.color) };
                paint();
                paintSwatches();
            },
        };
    }

    // --- Белый ------------------------------------------------------------------------------

    function whiteView() {
        const [MIN, MAX] = [2700, 6500];
        const output = el("b");
        const tint = k => hsToHex(kelvinToHs(k));
        const dial = new Dial({
            label: t("Warmer or cooler"), size: 164, min: MIN, max: MAX, step: 50, format: v => `${v} K`, output,
            onInput: value => change({ whiteKelvin: value }), onDone: flush,
        });
        const quick = [[t("Candle"), 2700], [t("Cozy"), 3000], [t("Living room"), 3500], [t("Neutral"), 4000], [t("Daylight"), 5000], [t("Cool"), 6500]];
        const buttons = quick.map(([name, kelvin]) => el("button", {
            type: "button", class: "pill",
            onclick: () => {
                change({ whiteKelvin: kelvin });
                dial.set(kelvin);
                mark();
                flush();
            },
        }, name));
        const mark = () => buttons.forEach((button, i) => button.classList.toggle("solid", quick[i][1] === state.settings.whiteKelvin));
        const wrap = el("div", { class: "dialwrap", style: "width:300px;height:300px;margin:52px auto 0" });
        const stops = [0, 0.3, 0.6, 1].map(t => `<stop offset="${t}" stop-color="${tint(MIN + (MAX - MIN) * t)}"/>`).join("");
        wrap.innerHTML = `<svg viewBox="0 0 300 300"><defs><linearGradient id="k">${stops}</linearGradient></defs>
            <path stroke="#0a0a0b" stroke-width="16" d="${arcPath(150, 116)}"/><path stroke="url(#k)" stroke-width="11" d="${arcPath(150, 116)}"/></svg>`;
        wrap.append(dial.node, el("div", { class: "reading" }, output),
            el("span", { class: "scale", style: "left:38px;bottom:14px" }, t("warmer")),
            el("span", { class: "scale", style: "right:30px;bottom:14px" }, t("cooler")));
        dial.onInput = value => {
            change({ whiteKelvin: value });
            mark();
        };
        return {
            heights: [412, 272],
            nodes: [
                [el("div", { class: "panel", style: "width:380px;padding:0" }, wrap)],
                [panel(380, el("div", { class: "stack" }, el("h2", {}, t("Quick picks")), el("div", { class: "pills" }, ...buttons),
                    el("p", { class: "quiet small" }, t("Warm light is gentler in the evening, cool light suits paperwork and fine detail."))))],
            ],
            update() {
                dial.set(state.settings.whiteKelvin);
                mark();
            },
        };
    }

    // --- Пресеты -----------------------------------------------------------------------------

    const allScenes = () => [...state.settings.scenes, ...state.systemScenes];
    const isOwn = scene => state.settings.scenes.some(item => item.id === scene.id);

    function sceneView() {
        const list = el("div", { class: "scenes" });
        const name = el("h2");
        const about = el("span", { class: "quiet small" });
        const speedText = el("span", { class: "value" });
        const speed = new Fader({
            label: t("Preset tempo"), length: 328, min: -2, max: 2, step: 0.1, output: speedText,
            format: v => `×${decimal(2 ** v, 2 ** v < 1 ? 2 : 1)}`,
            onInput: value => change({ sceneSpeed: Number((2 ** value).toFixed(3)) }), onDone: flush,
        });
        const edit = el("button", { type: "button", class: "pill", onclick: () => startEdit(selected()) });
        const drop = el("button", {
            type: "button", class: "pill",
            onclick: () => {
                if (drop.dataset.sure) {
                    delete drop.dataset.sure;
                    return void act("delete-scene", selected().id);
                }
                drop.dataset.sure = "1"; // второе нажатие подтверждает
                drop.textContent = t("Really delete?");
                setTimeout(() => {
                    delete drop.dataset.sure;
                    drop.textContent = t("Delete");
                }, 2500);
            },
        }, t("Delete"));
        const spread = toggle(t("Lamps take turns"), on => act("settings", { sceneSpread: on }));
        const spreadLine = el("div", { class: "row small", style: "height:40px" }, el("span", {}, t("Lamps take turns")), spread);
        const selected = () => allScenes().find(scene => scene.id === state.settings.sceneId) ?? allScenes()[0];
        let key = "";

        return {
            get heights() {
                return state.lamps.length > 1 ? [444, 254] : [482, 216];
            },
            nodes: [
                [panel(380, el("div", { class: "row", style: "width:236px;margin-top:-4px" }, el("h2", {}, t("Presets")),
                    el("button", { type: "button", class: "pill", onclick: () => startEdit(null) }, t("Create")))), list],
                [panel(380, el("div", { class: "row" }, name, about),
                    el("div", { class: "row", style: "margin-top:14px" }, el("span", {}, t("Tempo")), speedText), speed.node,
                    spreadLine, el("div", { class: "pills", style: "margin-top:8px" }, edit, drop))],
            ],
            update() {
                const { scenes, sceneId, sceneSpread } = state.settings;
                spread.set(sceneSpread);
                spreadLine.hidden = state.lamps.length < 2;
                const next = JSON.stringify(scenes);
                if (next !== key) {
                    key = next;
                    const card = scene => el("button", {
                        type: "button", class: "scene", style: `--g:${gradient(scene.steps)}`, "data-id": scene.id,
                        onclick: () => act("play-scene", scene.id),
                    }, el("span", {}, scene.name));
                    list.replaceChildren(
                        ...(scenes.length ? [el("h3", {}, t("Mine")), ...scenes.map(card), el("h3", {}, t("Built in"))] : []),
                        ...state.systemScenes.map(card),
                    );
                }
                for (const node of list.querySelectorAll(".scene")) node.setAttribute("aria-pressed", node.dataset.id === sceneId);
                const scene = selected();
                name.textContent = scene.name;
                const length = scene.steps.reduce((sum, step) => sum + step.fade + step.hold, 0) / state.settings.sceneSpeed;
                about.textContent = scene.steps.length === 1 ? t("steady light")
                    : `${plural(scene.steps.length, "color")}, ${seconds(length)}`;
                edit.textContent = isOwn(scene) ? t("Edit") : t("Make my own version");
                drop.hidden = !isOwn(scene);
                speed.set(Number(Math.log2(state.settings.sceneSpeed).toFixed(1)));
            },
        };
    }

    // --- Редактор пресета ------------------------------------------------------------------------

    let draft = null;
    let index = 0;
    let previewTimer = null;

    function startEdit(source) {
        draft = source ? structuredClone(source) : {
            name: "", loop: true, flicker: 0,
            steps: [{ color: "#ff5a1f", level: 90, fade: 2, hold: 1.5 }, { color: "#8a4bff", level: 80, fade: 2, hold: 1.5 }],
        };
        if (!source || !isOwn(source)) delete draft.id;
        if (source && !draft.id) draft.name = t("{0}, mine", source.name);
        index = 0;
        preview();
        app.rerender();
    }

    /** Пока правят шаг, лампа держит его цвет. Отпустили — через секунду играет весь пресет. */
    function preview(step = null) {
        clearTimeout(previewTimer);
        const whole = () => draft && host.call("preview-scene", draft).catch(() => {});
        if (!step) return void (previewTimer = setTimeout(whole, 120));
        previewTimer = setTimeout(() => {
            if (!draft) return;
            host.call("preview-scene", { ...draft, flicker: 0, loop: false, steps: [{ ...step, fade: 0.15, hold: 0 }] }).catch(() => {});
            previewTimer = setTimeout(whole, 1400);
        }, 60);
    }

    function closeEditor(restore) {
        if (!draft) return;
        draft = null;
        clearTimeout(previewTimer);
        if (restore) void act("preview-scene", null);
    }

    function editorView() {
        const name = el("input", {
            class: "field", placeholder: t("Name"), maxlength: 40, "aria-label": t("Preset name"), style: "width:236px;margin-top:-4px",
            oninput: () => (draft.name = name.value),
        });
        const strip = el("div", { class: "strip" });
        const loop = toggle(t("Repeat in a loop"), on => {
            draft.loop = on;
            preview();
        });
        const current = () => draft.steps[index];
        const line = (label, options, apply) => {
            const output = el("span", { class: "value" });
            const control = new Fader({
                label, length: 166, output, ...options,
                onInput: value => {
                    apply(value);
                    paintStrip();
                },
            });
            return [control, el("div", { class: "line" }, el("span", {}, label), control.node, output)];
        };
        const recolor = (key, value) => {
            const color = { ...hsOf(current()), [key]: value };
            current().hs = color; // у белого и чёрного нет оттенка: помним выбранный
            current().color = hsToHex(color);
            paintColors();
            preview(current());
        };
        // Время удобнее крутить по кривой: мелкие доли секунды точно, минуты быстро
        const time = { min: 0, max: 100, format: v => seconds(toTime(v)) };
        const toTime = v => Number((60 * (v / 100) ** 2.4).toFixed(v < 40 ? 1 : 0));
        const fromTime = t => Math.round((t / 60) ** (1 / 2.4) * 100);

        const [hue, hueLine] = line(t("Hue"), { min: 0, max: 359, format: v => `${v}°`, track: RAINBOW }, v => recolor("h", v / 360));
        const [saturation, saturationLine] = line(t("Vividness"), { min: 0, max: 100, format: percent }, v => recolor("s", v / 100));
        const [level, levelLine] = line(t("Brightness"), { min: 1, max: 100, format: percent }, v => {
            current().level = v;
            preview(current());
        });
        const [fade, fadeLine] = line(t("Fade"), time, v => {
            current().fade = toTime(v);
            preview();
        });
        const [hold, holdLine] = line(t("Hold"), time, v => {
            current().hold = toTime(v);
            preview();
        });
        const [flicker, flickerLine] = line(t("Flicker"), { min: 0, max: 100, format: percent }, v => {
            draft.flicker = v / 100;
            preview();
        });
        const tool = (label, path, run) => {
            const button = el("button", { type: "button", class: "round", "aria-label": label, title: label, onclick: run }, svg(path));
            return button;
        };
        const move = way => () => {
            const [item] = draft.steps.splice(index, 1);
            index += way;
            draft.steps.splice(index, 0, item);
            preview();
            paint();
        };
        const left = tool(t("Move left"), '<path d="m14 7-5 5 5 5"/>', move(-1));
        const right = tool(t("Move right"), '<path d="m10 7 5 5-5 5"/>', move(1));
        const remove = tool(t("Remove color"), MINUS, () => {
            draft.steps.splice(index, 1);
            index = Math.min(index, draft.steps.length - 1);
            preview();
            paint();
        });
        const title = el("h2");
        const loopLine = el("label", { class: "line" }, el("span", {}, t("Loop")), el("span"), loop);
        const save = el("button", {
            type: "button", class: "pill solid", style: "flex:1",
            onclick: async () => {
                const scene = { ...draft, steps: draft.steps.map(({ hs, ...step }) => step) };
                clearTimeout(previewTimer);
                const id = await act("save-scene", scene);
                if (!id) return;
                closeEditor(false);
                app.rerender();
            },
        }, t("Save"));
        const cancel = el("button", {
            type: "button", class: "pill",
            onclick: () => {
                closeEditor(true);
                app.rerender();
            },
        }, t("Cancel"));

        function paintColors() {
            const color = hsOf(current());
            saturation.paint(`linear-gradient(90deg, #fff, ${hsToHex({ h: color.h, s: 1 })})`);
        }

        function paintStrip() {
            const steps = strip.querySelectorAll("[data-step]");
            draft.steps.forEach((step, i) => {
                steps[i]?.style.setProperty("--c", step.color);
                steps[i]?.style.setProperty("flex-grow", 1 + Math.sqrt(step.fade + step.hold));
            });
        }

        function paint() {
            const { steps } = draft;
            index = Math.min(index, steps.length - 1);
            strip.replaceChildren(...steps.map((step, i) => el("button", {
                type: "button", "data-step": i, "aria-label": t("Color {0}: {1}", i + 1, step.color), "aria-pressed": String(i === index),
                onclick: () => {
                    index = i;
                    preview(steps[i]);
                    paint();
                },
            })));
            if (steps.length < state.limits.steps) {
                strip.append(el("button", {
                    type: "button", class: "add", "aria-label": t("Add a color"), title: t("Add a color"),
                    onclick: () => {
                        const { h, s } = hsOf(current());
                        const hs = { h: (h + 0.12) % 1, s: Math.max(s, 0.5) };
                        steps.splice(index + 1, 0, { ...current(), hs, color: hsToHex(hs) });
                        index++;
                        preview(current());
                        paint();
                    },
                }, svg(PLUS)));
            }
            paintStrip();
            const step = current();
            const color = hsOf(step);
            title.textContent = steps.length > 1 ? t("Color {0} of {1}", index + 1, steps.length) : t("Steady light");
            hue.set(Math.round(color.h * 360) % 360);
            saturation.set(Math.round(color.s * 100));
            level.set(step.level);
            fade.set(fromTime(step.fade));
            hold.set(fromTime(step.hold));
            flicker.set(Math.round(draft.flicker * 100));
            fadeLine.hidden = holdLine.hidden = loopLine.hidden = steps.length < 2;
            left.disabled = index === 0;
            right.disabled = index === steps.length - 1;
            remove.disabled = steps.length < 2;
            loop.set(draft.loop);
            paintColors();
        }

        return {
            heights: [170, 432, 82],
            nodes: [
                [panel(380, name, el("div", { style: "height:22px" }), strip)],
                [panel(380, el("div", { class: "row", style: "margin-bottom:10px" }, title,
                    el("div", { style: "display:flex;gap:8px" }, left, right, remove)),
                hueLine, saturationLine, levelLine, fadeLine, holdLine,
                el("div", { style: "height:1.5px;background:var(--groove);margin:12px 0 8px" }), flickerLine, loopLine)],
                [el("div", { class: "panel", style: "width:380px;padding:21px 22px;display:flex;gap:10px" }, cancel, save)],
            ],
            opened() {
                name.value = draft.name;
                paint();
            },
            update() {},
            step(i) {
                for (const node of strip.children) node.classList.toggle("playing", Number(node.dataset.step) === i && draft.steps.length > 1);
            },
        };
    }

    const hsOf = step => step.hs ?? (step.hs = rgbToHs(...fromHex(step.color)));

    // --- Настройки ----------------------------------------------------------------------------------

    function settingsView() {
        const autostart = toggle(t("Start with Windows"), on => act("autostart", on));
        const exit = new Choice({
            label: t("When the PC shuts down"), items: [["white", t("White light")], ["off", t("Turn off")], ["keep", t("Keep")]],
            onInput: value => act("settings", { exitMode: value }),
        });
        const version = el("span", { class: "quiet small" });
        const language = new Choice({
            label: "Language", items: Object.entries(LANGUAGES), onInput: value => act("language", value), // окно откроется заново
        });
        return {
            heights: [278, 196, 210],
            nodes: [
                [panel(380, el("h2", { style: "margin-bottom:26px" }, t("Settings")),
                    el("div", { class: "row" }, el("span", {}, t("Start with Windows")), autostart),
                    el("p", { style: "margin:18px 0 10px" }, t("When the PC sleeps or shuts down")), exit.node,
                    el("div", { class: "row", style: "margin-top:20px" }, el("span", {}, t("Language")), el("div", { style: "width:200px" }, language.node)))],
                [panel(380, el("div", { class: "stack" }, el("div", {}, el("h2", {}, t("Auracover on GitHub")),
                    el("p", { class: "quiet small", style: "margin-top:4px" }, t("By A01L. Free software under GPL-3.0, without any warranty. Source code, new versions and bug reports."))),
                    el("div", { class: "row" }, el("button", { type: "button", class: "pill solid", onclick: () => act("github") }, t("Open A01L/auracover")),
                        el("button", { type: "button", class: "link small", onclick: () => act("licenses") }, t("Licenses")))))],
                [panel(380, el("div", { class: "stack" },
                    el("p", {}, el("kbd", {}, "Ctrl"), " ", el("kbd", {}, "Alt"), " ", el("kbd", {}, "P"), t(" turns the lights on and off from any app")),
                    el("p", { class: "quiet small" }, t("You can swing a lamp in this window. Pull it down and it clicks like a cord switch. With several lamps, click one to give it a color of its own.")),
                    el("div", { class: "row" }, version, el("button", { type: "button", class: "link small", onclick: () => act("open-log") }, t("Open the log")))))],
            ],
            update() {
                autostart.set(state.autostart);
                exit.set(state.settings.exitMode);
                language.set(state.settings.language);
                version.textContent = `Auracover ${state.version}`;
            },
        };
    }

    // --- переключение -----------------------------------------------------------------------------------------

    const makers = {
        screen: () => screenView(app), music: () => musicView(app), color: colorView, white: whiteView, scene: sceneView,
        editor: editorView, settings: settingsView, room: () => roomView(app), add: () => addView(app),
    };

    return {
        /** Показать раздел в трёх блоках, вернуть их высоты */
        open(name, next, blocks) {
            state = next;
            const current = (built[name] ??= makers[name]());
            if (name !== open) {
                for (const [i, block] of blocks.entries()) {
                    if (current.nodes[i]) block.replaceChildren(...current.nodes[i]);
                }
                open = name;
                current.opened?.();
            }
            current.update(next);
            return current.heights;
        },
        editing: () => draft !== null,
        draftName: () => draft.name.trim() || t("New preset"),
        leave: () => closeEditor(true),
        live: frame => open === "screen" && built.screen.live(frame),
        zones: zones => open === "screen" && built.screen.zones(zones),
        sound: sound => open === "music" && built.music.sound(sound),
        mood: () => open === "music" && built.music.mood(),
        step: i => open === "editor" && draft && built.editor.step(i),
    };
}
