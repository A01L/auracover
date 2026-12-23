import { line, panel, pill } from "./parts.js";
import { Choice, el, toggle } from "./widgets.js";
import { decimal, percent, t } from "../src/i18n.mjs";

export const PROTOCOLS = { matter: "Matter", zigbee: "Zigbee", wiz: "WiZ, Wi-Fi", yeelight: "Yeelight, Wi-Fi", lifx: "LIFX, Wi-Fi", govee: "Govee, Wi-Fi", wled: "WLED, Wi-Fi", tuya: "Tuya, Wi-Fi" };
const metres = v => t("{0} m", decimal(v, 1));

export function roomView({ act, change, flush, open, select, selected }) {
    let state = null;
    const lamp = () => selected() ?? state.lamps[0];
    const patch = values => act("lamp", { id: lamp().id, patch: values });

    const name = el("input", {
        class: "field", maxlength: 40, "aria-label": t("Lamp name"), style: "width:236px;margin-top:-4px",
        onkeydown: event => event.key === "Enter" && name.blur(),
        onblur: () => name.value.trim() && name.value.trim() !== lamp().name && patch({ name: name.value.trim() }),
    });
    const status = el("p", { class: "quiet small", style: "margin:8px 0 12px 2px" });
    const active = toggle(t("Takes part"), on => patch({ on }));
    const [bright, brightLine] = line(t("Brightness"), { min: 5, max: 100, format: percent, onInput: v => patch({ brightness: v }) });
    const height = new Choice({
        label: t("Lamp height"), items: [["high", t("Ceiling")], ["middle", t("Eye level")], ["low", t("Floor")]],
        onInput: value => patch({ height: value }),
    });
    const code = el("p", { class: "code", hidden: true, style: "margin-top:12px" });
    const blink = pill(t("Blink"), () => act("blink", lamp().id));
    const share = pill(t("Share"), async () => {
        const { id } = lamp();
        share.disabled = true;
        const answer = await act("share", id);
        share.disabled = false;
        if (!answer) return;
        code.dataset.id = id;
        code.replaceChildren(answer.replace(/^(\d{4})(\d{3})(\d{4})$/, "$1-$2-$3"),
            el("small", {}, t("Enter it in another app within 10 minutes")));
        paint();
    });
    const remove = pill(t("Remove"), () => act("remove-lamp", lamp().id));

    const list = el("div", { class: "lamps" });
    const room = (key, values) => change({ room: { ...state.settings.room, [key]: values } });
    const [width, widthLine] = line(t("Width"), { min: 2, max: 8, step: 0.1, format: metres, onInput: v => room("width", v), onDone: flush });
    const [depth, depthLine] = line(t("Depth"), { min: 2, max: 8, step: 0.1, format: metres, onInput: v => room("depth", v), onDone: flush });

    let listKey = "";
    function paint() {
        const item = lamp();
        if (!item) return;
        if (document.activeElement !== name) name.value = item.name;
        status.textContent = [PROTOCOLS[item.source] ?? PROTOCOLS[item.protocol],
            !item.online ? t("not answering, searching") : item.heldOff ? t("switched off elsewhere") : t("online")].join(", ");
        active.set(item.on !== false);
        bright.set(item.brightness);
        height.set(item.height);
        blink.disabled = share.disabled = !item.online;
        share.hidden = item.protocol !== "matter" || code.dataset.id === item.id;
        code.hidden = code.dataset.id !== item.id;
        remove.hidden = item.source === "hue" || item.source === "z2m";
        const key = JSON.stringify([item.id, state.lamps.map(l => [l.id, l.name, l.online])]);
        if (key !== listKey) {
            listKey = key;
            list.replaceChildren(pill(t("Add a lamp"), () => open("add"), "solid"), ...state.lamps.map(l => el("button", {
                type: "button", class: `lampchip${l.online ? "" : " lost"}`, "aria-pressed": String(l.id === item.id),
                onclick: () => {
                    select(l.id);
                    paint();
                },
            }, l.name)));
        }
        width.set(state.settings.room.width);
        depth.set(state.settings.room.depth);
    }

    return {
        heights: [330, 210, 144],
        nodes: [
            [panel(name, status, el("div", { class: "row", style: "height:40px" }, el("span", { class: "small" }, t("Takes part")), active),
                brightLine, el("div", { class: "line", style: "grid-template-columns:92px 1fr" }, el("span", {}, t("Height")), height.node),
                code, el("div", { class: "pills", style: "margin-top:16px" }, blink, share, remove))],
            [list],
            [panel(el("h2", { style: "margin:-2px 0 6px" }, t("Room size")), widthLine, depthLine)],
        ],
        update(next) {
            state = next;
            paint();
        },
    };
}

// --- добавление ламп ------------------------------------------------------------------------------

export function addView({ act, host, open }) {
    let state = null;
    let kind = "matter";
    let way = "new";
    let hub = "zigbee";
    let timer = null;
    let found = null;
    let searching = false;

    const tabs = new Choice({
        label: t("Kind of lamp"), items: [["matter", "Matter"], ["wifi", t("Regular Wi-Fi")], ["zigbee", "Zigbee"]],
        onInput: value => {
            kind = value;
            refresh();
            if (kind === "wifi" && !found) void search();
        },
    });
    tabs.set("matter");
    const about = el("p", { class: "small quiet", style: "margin-top:14px" });
    const back = pill(t("Done"), () => open("room"));
    const field = (label, props) => {
        const input = el("input", { class: "field", spellcheck: "false", ...props });
        return [input, el("label", {}, el("span", { class: "label" }, label), input)];
    };
    const refresh = () => paint();

    // Matter
    const ways = new Choice({
        label: t("Lamp state"), items: [["new", t("New, Wi-Fi")], ["thread", t("New, Thread")], ["shared", t("Already set up")]],
        onInput: value => {
            way = value;
            refresh();
            if (way !== "shared") void act("bluetooth");
        },
    });
    ways.set("new");
    const steps = {
        new: t("Switch the lamp on and off 5 times in a row, leaving it off for 2 seconds each time. It will start blinking white."),
        thread: t("You need a Thread border router: an Apple HomePod, Google Nest Hub or Home Assistant. It also shows the network dataset."),
        shared: t("In that app, open the lamp and choose “Share” or “Pairing mode”. This works for Thread lamps too."),
    };
    const text = el("p", { class: "small" });
    const warning = el("p", { class: "small", style: "font-weight:550" });
    const [code, codeField] = field(t("Lamp code, 11 digits"), { inputmode: "numeric", placeholder: "1234-567-8901", maxlength: 80, required: true });
    const [ssid, ssidField] = field(t("Wi-Fi network name, 2.4 GHz"), { maxlength: 32 });
    const [password, passwordField] = field(t("Wi-Fi password"), { type: "password", maxlength: 64 });
    const [dataset, datasetField] = field(t("Thread network dataset"), { type: "password", placeholder: "0e080000…", maxlength: 520 });
    const submit = el("button", { class: "pill solid wide tall" }, t("Pair the lamp"));
    const clock = el("span", { class: "value" });
    const progress = el("div", { class: "row", hidden: true, style: "height:46px" },
        el("span", { class: "small" }, t("Pairing, "), clock, t(". Usually 1–2 minutes.")),
        el("button", { type: "button", class: "link small", onclick: () => host.call("cancel-pair") }, t("Cancel")));
    const matterForm = el("form", {
        class: "stack tight", autocomplete: "off",
        onsubmit: async event => {
            event.preventDefault();
            if (timer) return;
            const before = state.lamps.length;
            const started = Date.now();
            const tick = () => {
                const s = Math.floor((Date.now() - started) / 1000);
                clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
            };
            tick();
            timer = setInterval(tick, 500);
            submit.hidden = true;
            progress.hidden = false;
            await act("pair", {
                code: code.value,
                ...(way === "new" && { wifi: { ssid: ssid.value, password: password.value } }),
                ...(way === "thread" && { thread: { dataset: dataset.value } }),
            });
            clearInterval(timer);
            timer = null;
            submit.hidden = false;
            progress.hidden = true;
            if (state.lamps.length === before) return;
            matterForm.reset(); // пароль в окне не оставляем
            open(before ? "room" : null);
        },
    }, ways.node, text, warning, codeField, ssidField, passwordField, datasetField, submit, progress);

    // Обычные Wi-Fi
    const results = el("div", { class: "found" });
    const again = pill(t("Search again"), () => search());
    async function search() {
        if (searching) return;
        searching = true;
        refresh();
        found = (await act("discover")) ?? found ?? [];
        searching = false;
        refresh();
    }
    const row = device => {
        const isTuya = device.kind === "tuya";
        const [key, keyField] = field(t("Local key, 16 characters"), { maxlength: 16, required: true });
        const add = el("button", { class: "pill" }, device.known ? t("Added") : t("Add"));
        add.disabled = device.known || !device.color;
        return el("form", {
            class: "device",
            onsubmit: async event => {
                event.preventDefault();
                add.disabled = true;
                add.textContent = t("Connecting");
                const before = state.lamps.length;
                await act("add-device", { ...device, key: key.value });
                device.known = state.lamps.length > before;
                add.disabled = device.known;
                add.textContent = device.known ? t("Added") : t("Add");
            },
        }, el("div", { class: "row" }, el("div", {}, el("b", {}, device.name), el("span", { class: "quiet small" },
            device.color ? `${PROTOCOLS[device.kind]}, ${device.ip}` : t("white light only, cannot change color"))), add),
        isTuya && !device.known ? keyField : null);
    };
    const wifiNote = el("p", { class: "small quiet" },
        t("Not here? Join it to your network first. Yeelight and Govee need “LAN Control” on in their apps. "),
        t("Tuya and Smart Life need a local key from iot.tuya.com."));
    const wifi = el("div", { class: "stack tight" }, el("div", { class: "row" }, el("h2"), again), results, wifiNote);

    // Zigbee
    const hubs = new Choice({
        label: t("How to reach Zigbee"), items: [["zigbee", t("USB stick")], ["hue", t("Hue bridge")], ["z2m", "Zigbee2MQTT"]],
        onInput: value => {
            hub = value;
            refresh();
        },
    });
    hubs.set("zigbee");
    const hubText = el("p", { class: "small" });
    const [address, addressField] = field(t("Bridge address"), { placeholder: "192.168.0.20" });
    const [user, userField] = field(t("MQTT username, if any"), { maxlength: 100 });
    const [secret, secretField] = field(t("MQTT password"), { type: "password", maxlength: 200 });
    const connect = el("button", { class: "pill solid wide tall" }, t("Connect"));
    const join = pill(t("Let new lamps in"), async () => {
        const seconds = await act("join-zigbee");
        if (!seconds) return;
        join.disabled = true;
        join.textContent = t("Waiting for lamps, 3 minutes");
        setTimeout(() => {
            join.disabled = false;
            join.textContent = t("Let new lamps in");
        }, seconds * 1000);
    }, "solid wide tall");
    const drop = pill(t("Disconnect"), () => act("remove-hub", hub), "wide");
    const hubForm = el("form", {
        class: "stack tight", autocomplete: "off",
        onsubmit: async event => {
            event.preventDefault();
            connect.disabled = true;
            connect.textContent = t("Connecting");
            await act("add-hub", {
                zigbee: { kind: "zigbee" },
                hue: { kind: "hue", ip: address.value.trim() },
                z2m: { kind: "z2m", url: address.value.trim(), username: user.value.trim(), password: secret.value },
            }[hub]);
            connect.disabled = false;
            connect.textContent = t("Connect");
            secret.value = "";
            refresh();
        },
    }, hubs.node, hubText, addressField, userField, secretField, connect, join, drop);

    function paint() {
        about.textContent = {
            matter: t("The 11-digit code is on the lamp or its box, next to the QR code."),
            wifi: t("WiZ, Yeelight, LIFX, Govee, WLED, Tuya and Smart Life. Controlled over your home network, no cloud."),
            zigbee: t("IKEA, Philips Hue, Aqara, Innr and others. Needs a USB stick or a bridge."),
        }[kind];
        back.hidden = !state.lamps.length;
        matterForm.hidden = kind !== "matter";
        wifi.hidden = kind !== "wifi";
        hubForm.hidden = kind !== "zigbee";

        text.textContent = steps[way];
        warning.hidden = !(state.matterError || (way !== "shared" && state.ready && !state.bluetooth));
        warning.textContent = state.matterError ?? t("Bluetooth is off or missing on this PC. Turn it on in Windows Settings or plug in a USB adapter.");
        ssidField.hidden = passwordField.hidden = way !== "new";
        datasetField.hidden = way !== "thread";
        ssid.required = password.required = way === "new";
        dataset.required = way === "thread";

        wifi.querySelector("h2").textContent = searching ? t("Searching for lamps") : found?.length ? t("Found") : t("No lamps in sight");
        again.disabled = searching;
        const key = JSON.stringify(found);
        if (results.dataset.key !== key) {
            results.dataset.key = key;
            results.replaceChildren(...(found ?? []).map(row));
        }

        const connected = state.hubs.find(item => item.kind === hub);
        hubText.textContent = connected ? [t("{0} is connected, color lamps: {1}.", t(connected.name), connected.lamps),
            hub === "zigbee" ? t("To add a lamp, let new ones in and reset it: usually 5–6 quick switch-ons.") : ""].join(" ").trim() : {
            zigbee: t("Plug in a stick: Sonoff, SMLIGHT, ConBee or another one with a Silicon Labs or Texas Instruments chip. Close any other program that uses it."),
            hue: t("Enter the bridge address from the Hue app, press the round button on the bridge, then “Connect” right away."),
            z2m: t("Enter the address of the MQTT broker that Zigbee2MQTT uses."),
        }[hub];
        addressField.hidden = Boolean(connected) || hub === "zigbee";
        addressField.firstElementChild.textContent = hub === "hue" ? t("Bridge address") : t("Broker address");
        address.required = !addressField.hidden;
        userField.hidden = secretField.hidden = Boolean(connected) || hub !== "z2m";
        connect.hidden = Boolean(connected);
        join.hidden = !connected?.canJoin;
        drop.hidden = !connected;
    }

    return {
        heights: [184, 500],
        nodes: [
            [panel(el("div", { class: "row", style: "width:236px;height:40px;margin:-6px 0 16px" }, el("h2", {}, t("New lamp")), back), tabs.node, about)],
            [el("div", { class: "scroll" }, matterForm, wifi, hubForm)],
        ],
        opened() {
            if (kind === "matter" && way !== "shared") void act("bluetooth");
            if (kind === "wifi") void search();
        },
        update(next) {
            state = next;
            paint();
        },
    };
}
