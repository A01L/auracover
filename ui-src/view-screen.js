import { line, panel } from "./parts.js";
import { Choice, el } from "./widgets.js";
import { percent, t } from "../src/i18n.mjs";

const AREAS = {
    immerse: [t("Immerse"), t("The whole picture at once: the lamp takes its main color")],
    focus: [t("Focus"), t("Only the middle of the picture: a hero, a face, a crosshair")],
    anchor: [t("Anchor"), t("A point on the screen, drag it where you need it")],
    edges: [t("Expand"), t("The screen edge next to the lamp: the room continues the picture")],
};

export function screenView({ act, change, flush }) {
    let state = null;
    const canvas = el("canvas", { width: 64, height: 36, role: "img", "aria-label": t("A small copy of the screen") });
    const context = canvas.getContext("2d");
    const veil = el("canvas", { class: "veil", width: 64, height: 36, "aria-hidden": "true" });
    const veilContext = veil.getContext("2d");
    const anchors = el("div", { class: "anchors" });
    const empty = el("p", { class: "empty" });
    const screen = el("div", { class: "screen" }, canvas, veil, anchors, empty);
    const monitor = el("select", {
        class: "select", "aria-label": t("Which monitor to follow"),
        onchange: event => act("settings", { display: event.target.value }),
    });
    const hint = el("p", { class: "quiet small" });
    const answer = el("span", { class: "quiet small" });
    const area = new Choice({
        label: t("Where the color comes from"), items: Object.entries(AREAS).map(([id, [name]]) => [id, name]),
        onInput: value => {
            change({ area: value });
            flush();
            paintArea();
        },
    });
    const speed = new Choice({
        label: t("Color change speed"),
        items: [["calm", t("Calm")], ["normal", t("Normal")], ["fast", t("Fast")], ["ultra", t("Ultra")]],
        onInput: value => act("settings", { speed: value }),
    });
    const setting = (label, key, options) => line(label, { ...options, onInput: value => change({ [key]: value }), onDone: flush });
    const [focusSize, focusLine] = setting(t("Zone size"), "focusSize", { min: 0.15, max: 1, step: 0.01, format: v => percent(v * 100) });
    const [anchorSize, anchorLine] = setting(t("Point size"), "anchorSize", { min: 0.08, max: 0.6, step: 0.01, format: v => percent(v * 100) });
    const [saturation, saturationLine] = setting(t("Vividness"), "saturation", { min: 0, max: 2, step: 0.05, format: v => percent(v * 100) });
    const [dark, darkLine] = setting(t("Dark scenes"), "darkLevel", { min: 0, max: 40, format: percent });
    const allEdges = el("p", { class: "quiet small", style: "margin-top:12px" });
    let answerAt = 0;
    let screens = "";

    function paintArea() {
        const { settings, lamps } = state;
        area.set(settings.area);
        hint.textContent = AREAS[settings.area][1];
        focusLine.hidden = settings.area !== "focus";
        anchorLine.hidden = settings.area !== "anchor";
        allEdges.hidden = settings.area !== "edges" && settings.area !== "immerse";
        allEdges.textContent = settings.area !== "edges" ? t("All lamps show the same color.")
            : lamps.length > 1 ? t("Sides come from the room plan.") : t("The side comes from the room plan.");
        paintAnchors();
    }

    /** У каждой лампы своя точка опоры. Двигается мышью и стрелками. */
    function paintAnchors() {
        const { settings, lamps } = state;
        anchors.hidden = settings.area !== "anchor";
        if (anchors.hidden || anchors.querySelector(".held")) return;
        anchors.replaceChildren(...lamps.filter(lamp => lamp.on !== false).map((lamp, i, all) => {
            const node = el("button", { type: "button", class: "anchor", "aria-label": t("Anchor point: {0}", lamp.name) });
            if (all.length > 1) node.textContent = i + 1;
            node.title = lamp.name;
            const spot = { ...lamp.anchor };
            const put = (x, y, done) => {
                spot.x = Number(Math.min(Math.max(x, 0), 1).toFixed(3));
                spot.y = Number(Math.min(Math.max(y, 0), 1).toFixed(3));
                node.style.left = `${spot.x * 100}%`;
                node.style.top = `${spot.y * 100}%`;
                lamp.anchor = { ...spot };
                if (done !== undefined) send(lamp.id, { ...spot }, done);
            };
            put(spot.x, spot.y);
            const at = event => {
                const box = anchors.getBoundingClientRect();
                return [(event.clientX - box.x) / box.width, (event.clientY - box.y) / box.height];
            };
            node.addEventListener("pointerdown", event => {
                node.setPointerCapture(event.pointerId);
                node.classList.add("held");
            });
            node.addEventListener("pointermove", event => node.classList.contains("held") && put(...at(event), false));
            const end = () => {
                if (!node.classList.contains("held")) return;
                node.classList.remove("held");
                put(spot.x, spot.y, true);
            };
            node.addEventListener("pointerup", end);
            node.addEventListener("pointercancel", end);
            node.addEventListener("keydown", event => {
                const [dx, dy] = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[event.key] ?? [];
                if (dx === undefined) return;
                event.preventDefault();
                put(spot.x + dx, spot.y + dy, true);
            });
            return node;
        }));
    }
    let timer = null;
    function send(id, anchor, done) {
        clearTimeout(timer);
        if (done) void act("lamp", { id, patch: { anchor } });
        else timer = setTimeout(() => act("lamp", { id, patch: { anchor } }), 40);
    }

    /** Затемняем то, на что ни одна лампа не смотрит. */
    function paintZones(zones) {
        const image = veilContext.createImageData(64, 36);
        if (zones.length) {
            for (let i = 0; i < 64 * 36; i++) {
                let top = 0;
                for (const { weights } of zones) top = Math.max(top, weights[i]);
                image.data[i * 4 + 3] = Math.round((255 - top) * 0.72);
            }
        }
        veilContext.putImageData(image, 0, 0);
    }

    return {
        heights: [278, 178, 228],
        nodes: [
            [el("div", { class: "screenhead" }, el("h2", {}, t("Screen")), monitor), screen],
            [panel(area.node, el("div", { style: "height:12px" }), hint, allEdges,
                el("div", { style: "height:6px" }), focusLine, anchorLine)],
            [panel(el("div", { class: "row", style: "margin:-2px 0 12px" }, el("h2", {}, t("Speed")), answer), speed.node,
                el("div", { style: "height:14px" }), saturationLine, darkLine)],
        ],
        update(next) {
            state = next;
            const { settings, displays, online, heldOff } = state;
            speed.set(settings.speed);
            saturation.set(settings.saturation);
            dark.set(settings.darkLevel);
            focusSize.set(settings.focusSize);
            anchorSize.set(settings.anchorSize);
            paintArea();
            paintZones(state.zones);
            const key = JSON.stringify(displays);
            if (key !== screens) {
                screens = key;
                monitor.replaceChildren(new Option(t("Main monitor"), "primary"),
                    ...displays.map(display => new Option(display.label, display.id)));
            }
            monitor.value = displays.some(d => d.id === settings.display) ? settings.display : "primary";
            monitor.hidden = displays.length < 2;
            if (!online || heldOff || settings.mode !== "screen") {
                empty.hidden = false;
                empty.textContent = !online ? t("The picture appears once a lamp is online")
                    : t("Turn the lights on and they will follow the screen");
                answer.textContent = "";
            }
        },
        zones: paintZones,
        live({ pixels, width, height, rtt }) {
            empty.hidden = true;
            context.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
            if (performance.now() - answerAt > 900) {
                answerAt = performance.now();
                answer.textContent = t("Lamp answers in {0} ms", rtt);
            }
        },
    };
}
