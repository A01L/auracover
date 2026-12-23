import { hsToHex, toHex } from "./color.js";
import { Plan } from "./plan.js";
import { animate, blockPath, Spring } from "./shape.js";
import { Stage } from "./stage.js";
import { createViews } from "./views.js";
import { calmMotion, Dial, el, flow } from "./widgets.js";
import { percent, plural, t } from "../src/i18n.mjs";

const $ = id => document.getElementById(id);
const root = document.documentElement;

let state = null;
let place = null;         // открытый раздел (settings, room, add), иначе показываем режим
let view = null;
let localNotice = null;
let selected = null;      // лампа, которую выбрали нажатием: правим её одну
const shows = new Map();  // лампа -> последняя команда, для подписи внизу

// --- связь с программой -----------------------------------------------------------

async function act(name, payload) {
    try {
        localNotice = null;
        return await host.call(name, payload);
    } catch (error) {
        localNotice = error.message;
        return undefined;
    } finally {
        renderNotice();
    }
}

/** Ручку крутят чаще, чем нужно лампе: копим изменения и отправляем раз в 50 мс. */
let patch = {};
let patchTimer = null;
function change(values) {
    Object.assign(state.settings, values);
    Object.assign(patch, values);
    patchTimer ??= setTimeout(flush, 50);
}
function flush() {
    clearTimeout(patchTimer);
    patchTimer = null;
    const values = patch;
    patch = {};
    if (Object.keys(values).length) void act("settings", values);
}

// --- сцена ------------------------------------------------------------------------

let colorAt = 0;
const stage = new Stage($("stage"), 620, 712, {
    onColor(rgb, v, last) {
        const now = performance.now();
        if (!last && now - colorAt < 45) return; // перекрашивать ободки 60 раз в секунду незачем
        colorAt = now;
        root.style.setProperty("--lamp", toHex(rgb));
        root.style.setProperty("--lamp-on", v.toFixed(3));
    },
    onFrame: () => plan.draw(),
    onSwitch(id) {
        const lamp = lampOf(id);
        // Одна лампа — общий выключатель, несколько — гасим только ту, за которую дёрнули
        if (lamp && state.lamps.length > 1 && state.settings.mode !== "off") void act("lamp", { id, patch: { on: !lamp.on } });
        else void act("power");
    },
    onSelect: id => select(id === "none" || state.lamps.length < 2 ? null : id === selected ? null : id),
});

const lampOf = id => state?.lamps.find(lamp => lamp.id === id);

const plan = new Plan($("plan"), {
    light: id => stage.light(id),
    onMove(id, spot, done) {
        Object.assign(lampOf(id), spot);
        moveLamp(id, spot, done);
    },
    onDesk(monitor, done) {
        change({ room: { ...state.settings.room, monitor: { ...monitor } } });
        if (done) flush();
    },
    onSelect: id => select(id),
});

/** Пока лампу тащат, зоны экрана пересчитываются на ходу, но не чаще 20 раз в секунду. */
let moveTimer = null;
function moveLamp(id, spot, done) {
    clearTimeout(moveTimer);
    if (done) return void act("lamp", { id, patch: spot });
    moveTimer = setTimeout(() => act("lamp", { id, patch: spot }), 50);
}

function select(id) {
    if (selected === id) return;
    selected = id;
    stage.select(id);
    render(state);
}

function show({ id, ...next }, seconds) {
    const wasOn = Boolean(shows.get(id)?.level);
    shows.set(id, next);
    stage.show(id, seconds ? { ...next, seconds } : next);
    if (Boolean(next.level) !== wasOn) stage.nudge(next.level ? 0.42 : -0.28, id); // щелчок выключателя качает лампу
    renderNow();
}

function renderNow() {
    const lamps = state?.lamps.filter(lamp => lamp.online && (!selected || lamp.id === selected)) ?? [];
    $("now").hidden = !lamps.length || plan.visible;
    const lit = lamps.map(lamp => shows.get(lamp.id)).filter(item => item?.level);
    const text = $("now").lastElementChild;
    if (!lit.length) {
        text.textContent = lamps.length > 1 ? t("Lights are off") : t("Lamp is off");
        return;
    }
    const name = ({ h, s, kelvin }) => (kelvin ? `${kelvin} K` : hsToHex({ h, s }).toUpperCase());
    const level = Math.round((Math.max(...lit.map(item => item.level)) / 254) * 100);
    const same = lit.every(item => name(item) === name(lit[0]));
    text.textContent = same ? `${name(lit[0])}, ${percent(level)}` : t("{0} lamps, different colors", lit.length);
}

// --- блоки: всё, что двигает границы, идёт через пружины ------------------------------

const GAP = 14;
const COLUMN = 712;
const CARD = 236;
const blocks = ["a", "b", "c"].map(id => ({ node: $(id), top: new Spring(0, 210, 23), height: new Spring(200, 210, 23) }));
const card = new Spring(0, 170, 17);
const notch = new Spring(48, 260, 14);

function placeBlocks() {
    const cut = Math.max(card.value, 0);
    $("hero").style.clipPath = `path("${blockPath(620, 712, 56, {
        br: { w: cut > 2 ? cut + GAP : 0, h: cut > 2 ? cut + GAP : 0 },
        notch: { x: 28, y: 328, r: notch.value },
    })}")`;
    const size = Math.max(cut, 1);
    Object.assign($("dialcard").style, {
        transform: `translate(${712 - size}px, ${726 - size}px)`,
        width: `${size}px`, height: `${size}px`, borderRadius: `${Math.min(48, size / 2)}px`,
        visibility: cut > 2 ? "visible" : "hidden",
    });
    for (const { node, top, height } of blocks) {
        const h = Math.max(height.value, 0);
        node.style.transform = `translate(726px, ${(14 + top.value).toFixed(1)}px)`;
        node.style.height = `${h.toFixed(1)}px`;
        node.style.visibility = h > 3 ? "visible" : "hidden";
    }
    const a = Math.max(blocks[0].height.value, 60);
    $("a").style.clipPath = `path("${blockPath(380, a, 40, { tr: { w: 80 + GAP, h: 36 + GAP } })}")`;
}

const layoutJob = dt => {
    let more = card.step(dt) | notch.step(dt);
    for (const { top, height } of blocks) more |= top.step(dt) | height.step(dt);
    placeBlocks();
    return Boolean(more);
};

function layout(heights) {
    let top = 0;
    blocks.forEach((block, i) => {
        const h = heights[i] ?? 0;
        block.height.target = h;
        block.top.target = h ? top : COLUMN;
        if (h) top += h + GAP;
    });
    card.target = state.online && state.settings.mode !== "off" && !("room add".includes(place)) ? CARD : 0;
    if (calmMotion.matches || view === null) {
        for (const spring of [card, ...blocks.flatMap(b => [b.top, b.height])]) spring.value = spring.target;
    }
    animate(layoutJob);
}

// --- круглая ручка яркости -----------------------------------------------------------

const ARC = 270;
const reading = el("b");
const brightness = new Dial({
    label: t("Brightness"), size: 122, sweep: ARC, min: 1, max: 100, value: 1, format: percent, output: reading,
    onInput(value) {
        change({ brightness: value });
        stage.nudge(0.012);
    },
    onDone: flush,
});
const wrapNode = el("div", { class: "dialwrap", style: `position:absolute;left:0;top:0;width:${CARD}px;height:${CARD}px` });
wrapNode.innerHTML = `<svg viewBox="0 0 ${CARD} ${CARD}" >
  <path stroke-width="7" stroke="var(--groove)" d="${arcPath(CARD / 2, 92)}"/><path id="arc" stroke-width="7" pathLength="100" stroke-dasharray="0 200" d="${arcPath(CARD / 2, 92)}" style="stroke:color-mix(in srgb, var(--lamp) 82%, #000)"/></svg>`;
wrapNode.append(brightness.node, el("div", { class: "reading" }, reading, el("span", {}, t("brightness"))));
$("dialcard").append(wrapNode);
brightness.onTurn = share => {
    wrapNode.querySelector("#arc").setAttribute("stroke-dasharray", `${Math.max(share * 100, 0.01).toFixed(2)} 200`);
};
brightness.place();

function arcPath(c, r, sweep = ARC) {
    const at = angle => {
        const a = ((angle - 90) * Math.PI) / 180;
        return `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
    };
    return `M${at(-sweep / 2)}A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${at(sweep / 2)}`;
}

// --- подписи разметки, которые читает экранный диктор
for (const [id, text] of Object.entries({
    minimize: t("Minimize"), close: t("Close the window, the app stays in the tray"), rail: t("Modes"), hero: t("Lamps"),
    stage: t("The lamps shine just like the real ones. Swing a lamp with the mouse, click to select it, or pull it down to switch it off."),
    dialcard: t("Brightness"),
})) $(id).setAttribute("aria-label", text);
document.documentElement.lang = host.language;

// --- левый столбец ---------------------------------------------------------------------

const ICONS = {
    screen: [t("Screen color"), '<rect x="3" y="4.5" width="18" height="12" rx="3"/><path d="M9 20h6"/>'],
    color: [t("Custom color"), '<path d="M12 3.5c3.6 3.9 5.8 6.9 5.8 10a5.8 5.8 0 0 1-11.6 0c0-3.1 2.2-6.1 5.8-10Z"/><path d="M12 16.4a2.9 2.9 0 0 0 2.9-2.9"/>'],
    music: [t("Music and SmartMood"), '<path d="M4 10v4M8 6.5v11M12 9v6M16 4.5v15M20 9.5v5"/>'],
    white: [t("White light"), '<circle cx="12" cy="12" r="3.8"/><path d="M12 3.4v1.8M12 18.8v1.8M3.4 12h1.8M18.8 12h1.8M5.9 5.9l1.3 1.3M16.8 16.8l1.3 1.3M18.1 5.9l-1.3 1.3M7.2 16.8l-1.3 1.3"/>'],
    scene: [t("Presets"), '<path d="M3.5 9.2c2.8-3.6 5.7-3.6 8.5 0s5.7 3.6 8.5 0M3.5 15.4c2.8-3.6 5.7-3.6 8.5 0s5.7 3.6 8.5 0"/>'],
    room: [t("Room and lamps"), '<path d="M4 9.2 12 4l8 5.2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13.2" r="2.6"/>'],
    settings: [t("Settings"), '<path d="M4 8h9M17.5 8H20M4 16h2.5M11 16h9"/><circle cx="15.2" cy="8" r="2.3"/><circle cx="8.8" cy="16" r="2.3"/>'],
};
const railTop = { screen: 6, music: 66, color: 126, white: 186, scene: 246, room: 516, settings: 576 };
const blob = el("div", { class: "blob" });
$("rail").append(blob);
for (const [name, [label, icon]] of Object.entries(ICONS)) {
    const button = el("button", { type: "button", "aria-label": label, title: label, id: `rail-${name}` });
    button.innerHTML = `<svg viewBox="0 0 24 24">${icon}</svg>`;
    button.style.top = `${railTop[name]}px`;
    button.addEventListener("click", () => {
        views.leave();
        if (name === "settings" || name === "room") {
            place = name;
            return render(state);
        }
        place = null;
        if (state.settings.mode === name && state.paired) return render(state);
        if (state.paired) void act("mode", name);
    });
    $("rail").append(button);
}

function renderRail(active) {
    for (const name of Object.keys(ICONS)) $(`rail-${name}`).setAttribute("aria-current", name === active);
    const top = railTop[active] ?? 6;
    blob.hidden = !active;
    flow(blob, top, top + 52, view === null, (a, b) => {
        const squeeze = Math.min(Math.max((b - a - 52) / 240, 0), 0.24); // растянутая капля становится тоньше
        blob.style.transform = `translateY(${a.toFixed(1)}px) scaleX(${(1 - squeeze).toFixed(3)})`;
        blob.style.height = `${Math.max(b - a, 30).toFixed(1)}px`;
    });
}

// --- отображение ------------------------------------------------------------------------

const views = createViews({
    act, change, flush, host, arcPath, select,
    selected: () => lampOf(selected) ?? null,
    rerender: () => render(state),
    open(name) {
        place = name;
        render(state);
    },
    moveLamp,
});

function currentView() {
    if (state.ready && !state.paired) return "add";
    if (place) return place;
    const { mode, lastMode } = state.settings;
    return mode === "off" ? lastMode : mode;
}

function render(next) {
    if (!next) return;
    state = next;
    Object.assign(state.settings, patch); // то, что ещё не успели отправить, важнее
    if (selected && !lampOf(selected)) selected = null;
    stage.setLamps(state.lamps);
    stage.select(selected);
    for (const lamp of state.lamps) {
        const known = shows.get(lamp.id);
        if (!lamp.online) {
            if (known?.level !== 0) show({ id: lamp.id, level: 0, seconds: 0.5 });
        } else if (lamp.show && (!known || (known.level === 0 && lamp.show.level))) {
            show({ id: lamp.id, ...lamp.show }, 0.7);
        }
    }
    for (const id of shows.keys()) if (!lampOf(id)) shows.delete(id);

    const name = views.editing() && currentView() === "scene" ? "editor" : currentView();
    const inRoom = name === "room" || name === "add";
    $("stage").hidden = inRoom && state.paired;
    $("plan").hidden = !$("stage").hidden;
    plan.visible = !$("plan").hidden;
    if (plan.visible) plan.update(state.settings.room, state.lamps, selected);
    const heights = views.open(name, state, blocks.map(block => block.node));
    renderRail(name === "add" ? (state.paired ? "room" : null) : name === "editor" ? "scene" : name);
    $("rail").inert = !state.paired; // пока ламп нет, переключать нечего
    layout(heights);
    view = name;

    const on = state.online && state.settings.mode !== "off" && !state.heldOff;
    brightness.set(state.settings.brightness);
    $("power").setAttribute("aria-label", on ? t("Turn lights off") : t("Turn lights on"));
    $("power").setAttribute("aria-pressed", on);
    $("power").disabled = !state.online;
    $("title").textContent = !state.ready && !state.lamps.length ? t("Starting up") : name === "editor" ? views.draftName()
        : inRoom && state.paired ? t("Room") : state.status;
    $("status").textContent = statusLine(name);
    renderNow();
    renderNotice();
}

function statusLine(name) {
    const { lamps, ready } = state;
    if (!lamps.length) return ready ? t("After this, lamps find their own way back, even after a power cut.") : "";
    if (plan.visible) return t("Place the lamps around your desk the way they stand in real life.");
    if (!state.online) return t("It reconnects by itself as soon as it is back. Check that the wall switch is on.");
    const lamp = lampOf(selected);
    if (lamp) return name === "color" ? t("Changing only “{0}”. Click away from it to return to all lamps.", lamp.name) : lamp.name;
    if (lamps.length === 1) return lamps[0].name;
    const lost = lamps.filter(item => !item.online).length;
    const count = plural(lamps.length, "lamp");
    return lost ? t("{0}, offline: {1}", count, lost) : t("{0} online", count);
}

function renderNotice() {
    if (!state) return;
    const { failure, online, paired, ready } = state;
    const text = localNotice ?? (paired ? failure : null);
    const retry = ready && paired && !online;
    $("notice").hidden = !text && !retry;
    $("notice").firstElementChild.textContent = text ?? t("Searching every few seconds. No need to pair again.");
    const button = $("notice").lastElementChild;
    button.hidden = !(retry || localNotice);
    button.textContent = retry ? t("Search now") : t("Got it");
    button.onclick = () => {
        localNotice = null;
        if (retry) void act("reconnect");
        renderNotice();
    };
}

$("power").addEventListener("click", () => {
    notch.velocity += 260; // выемка вздрагивает от нажатия
    animate(layoutJob);
    void act("power");
});
$("minimize").addEventListener("click", () => host.call("minimize"));
$("close").addEventListener("click", () => host.call("close"));

host.on("state", render);
host.on("show", next => show(next));
host.on("live", frame => views.live(frame));
host.on("sound", sound => {
    views.sound(sound);
    if (sound.beat > 0.7) stage.nudge(0.05 * sound.beat); // лампы чуть вздрагивают на сильный удар
});
host.on("mood", mood => {
    state.mood = mood;
    views.mood(mood);
});
host.on("zones", zones => {
    state.zones = zones;
    views.zones(zones);
});
host.on("step", index => views.step(index));

host.call("state").then(first => {
    render(first);
    document.body.classList.add("ready");
});
