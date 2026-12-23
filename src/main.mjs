import {
    app, BaseWindow, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage,
    powerMonitor, safeStorage, screen, session, shell, Tray,
} from "electron";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SPEEDS } from "./director.mjs";
import { UserError } from "./errors.mjs";
import { LampRegistry } from "./lamps/index.mjs";
import { MOODS } from "./music.mjs";
import { cleanScene, LIMITS, SYSTEM_SCENES } from "./scenes.mjs";
import { MODES, Settings } from "./settings.mjs";
import { Show } from "./show.mjs";
import { setLanguage, t } from "./i18n.mjs";

const DIR = path.join(app.getAppPath(), "ui");
const APP_ID = "kz.jcs.ambientlamp"; // с версии 1.0 не меняется, иначе обновление встанет второй программой
const HOTKEY = "Control+Alt+P";
const LOG_LIMIT = 1024 * 1024;
const CAPTURE_RETRY_MS = 3000;
const SOUND_RETRY_MS = 15_000; // наушники подключают не каждую секунду
const GITHUB = "https://github.com/A01L/auracover";
const OLD_NAME = "Ambient Lamp"; // так программа называлась в версии 1.0
const startHidden = process.argv.includes("--hidden");

// Программа работает только в локальной сети: фоновые службы Chromium не нужны
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-features", "SpareRendererForSitePerProcess,HardwareMediaKeyHandling,MediaRouter");

let settings, registry, show, tray, window, captureWindow, sessionWatcher, logPath;
let logSize = 0;
let quitting = false;
let ready = false;           // протоколы запущены
let painted = false;         // окно уже есть что показать
let matterError = null;
const failures = new Map();  // лампа -> последняя неудачная команда
const shows = new Map();     // лампа -> что она сейчас показывает
let bluetoothMarker = null;
let captureKey = null;       // что снимаем сейчас: монитор и частота
let captureRetry = null;
let captureError = null;
let preview = null;          // пресет, который пробуют в редакторе, ещё не сохранённый
let searchingSince = Date.now();
const secrets = new Set();   // пароль Wi-Fi не должен попасть в журнал

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", (_event, argv) => {
        if (!argv.includes("--hidden")) showWindow();
    });
    app.on("window-all-closed", () => {}); // живём в трее
    app.on("before-quit", event => {
        if (quitting) return;
        event.preventDefault();
        void quit();
    });
    app.whenReady().then(run).catch(fatal);
}

function fatal(error) {
    log(`FATAL ${error.stack}`);
    clearBluetoothMarker(); // это обычная ошибка, а не падение нативного модуля
    dialog.showErrorBox("Auracover", t("The app could not start: {0}", error.message));
    app.exit(1);
}

async function run() {
    app.setAppUserModelId(APP_ID);
    const data = app.getPath("userData");
    const moved = adoptOldData(data);
    openLog(path.join(data, "auracover.log"));
    log(`Start ${app.getVersion()}, Windows ${process.getSystemVersion()}, Electron ${process.versions.electron}`);
    if (moved) log("Pairing and settings moved from Ambient Lamp");

    settings = new Settings(data, vault);
    setLanguage(settings.values.language);
    if (moved) {
        setAutostart(oldAutostart());
        settings.update({ firstRunDone: true });
    } else if (!settings.values.firstRunDone) {
        setAutostart(true);
        settings.update({ firstRunDone: true });
    } else if (autostart()) {
        setAutostart(true); // путь к программе мог смениться после обновления
    }

    session.defaultSession.setSpellCheckerLanguages([]); // иначе Chromium попытается скачать словарь
    session.defaultSession.setSpellCheckerEnabled(false);
    allowOwnCapture();
    registerIpc();
    createTray();
    if (!startHidden) showWindow(); // окно сразу, лампы подключатся следом
    if (!globalShortcut.register(HOTKEY, togglePower)) log(`${HOTKEY} is taken by another program`);

    bluetoothMarker = path.join(data, "bluetooth.loading");
    await startLamps(data);
    if (!registry.lamps.size) showWindow();

    // Выключение ПК или выход из Windows: успеваем отправить команду лампе
    sessionWatcher = new BaseWindow({ show: false, width: 1, height: 1, skipTaskbar: true });
    sessionWatcher.on("query-session-end", () => {
        void calm();
        setTimeout(wake, 30_000); // если выключение отменили
    });
    powerMonitor.on("suspend", () => void calm());
    powerMonitor.on("resume", () => wake());
    powerMonitor.on("unlock-screen", () => restartCapture());
    for (const event of ["display-added", "display-removed", "display-metrics-changed"]) {
        screen.on(event, () => {
            restartCapture();
            pushState();
        });
    }
}

/** Ключи ламп и мостов шифрует сама Windows: прочитать их сможет только этот пользователь на этом ПК. */
const vault = {
    seal: text => (safeStorage.isEncryptionAvailable() ? `s:${safeStorage.encryptString(text).toString("base64")}` : `p:${text}`),
    open: text => (text.startsWith("s:") ? safeStorage.decryptString(Buffer.from(text.slice(2), "base64")) : text.slice(2)),
};

/** Версия 1.0 хранила ключи лампы в папке со старым именем: забираем их, чтобы не привязывать лампу заново. */
function adoptOldData(data) {
    fs.mkdirSync(data, { recursive: true });
    const old = path.join(path.dirname(data), OLD_NAME);
    if (fs.existsSync(path.join(data, "matter")) || !fs.existsSync(path.join(old, "matter"))) return false;
    const temp = path.join(data, "matter.new"); // сначала целиком копия, потом имя: обрыв не оставит половину ключей
    fs.cpSync(path.join(old, "matter"), temp, { recursive: true, filter: file => !/\.lock$|[\\/]lock$/.test(file) });
    if (fs.existsSync(path.join(old, "settings.json"))) {
        fs.copyFileSync(path.join(old, "settings.json"), path.join(data, "settings.json"));
    }
    fs.renameSync(temp, path.join(data, "matter"));
    return true;
}

/** Запись автозапуска версии 1.0 ведёт на старый файл, и Electron её не видит: смотрим в реестре сами. */
function oldAutostart() {
    try {
        execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", APP_ID], { stdio: "ignore", windowsHide: true });
        return true;
    } catch {
        return false;
    }
}

// --- лампа ----------------------------------------------------------------

/**
 * Bluetooth нужен только для новой лампы Matter. Его нативный модуль при сбое драйвера может уронить
 * весь процесс: тогда останется метка, и в следующий раз мы сначала предупредим.
 */
async function enableBluetooth() {
    const { matter } = registry;
    if (!matter?.started || matter.bluetoothReady) return;
    if (fs.existsSync(bluetoothMarker)) {
        clearBluetoothMarker();
        throw new UserError(t("Last time Bluetooth crashed the app. Update the adapter driver, or add the lamp with a code from another app."));
    }
    fs.writeFileSync(bluetoothMarker, "");
    try {
        await matter.enableBluetooth();
        if (matter.bluetoothError) log(`Bluetooth unavailable: ${matter.bluetoothError.message}`);
    } finally {
        setTimeout(clearBluetoothMarker, 5000);
    }
}

function clearBluetoothMarker() {
    if (bluetoothMarker) fs.rmSync(bluetoothMarker, { force: true });
}

async function startLamps(data) {
    registry = new LampRegistry(settings, { dir: data, log });
    show = new Show(registry, settings, currentScene);
    registry.on("added", lamp => {
        const name = () => lampName(lamp);
        lamp.on("link", online => {
            log(online ? `${name()}: online` : `${name()}: lost, searching`);
            if (online) failures.delete(lamp.id);
            else searchingSince = Date.now();
            refresh();
        });
        refresh();
    });
    registry.on("removed", lamp => {
        failures.delete(lamp.id);
        shows.delete(lamp.id);
        refresh();
    });
    registry.on("change", () => {
        if (ready) settings.update({ paired: registry.lamps.size > 0 });
        pushState();
    });
    registry.on("bluetooth", pushState);
    show.on("held", refresh);
    show.on("failure", (id, error) => {
        if (failures.get(id) !== error.message) log(`${id}: command failed: ${error.message}`);
        failures.set(id, error.message);
        pushState();
    });
    show.on("show", (id, state) => {
        shows.set(id, state);
        send("show", { id, ...state });
    });
    show.on("step", index => send("step", index));
    show.on("mood", state => {
        send("mood", state);
        updateTray();
    });
    const error = await registry.start({ matterPath: path.join(data, "matter") });
    if (error) {
        matterError = /EAFNOSUPPORT/.test(String(error?.stack) + String(error?.cause?.stack))
            ? t("IPv6 is off in Windows, and Matter lamps need it. Turn it on in the network adapter properties and restart the app.")
            : t("Could not start Matter: {0}", error.message);
        log(`${matterError}\n${error.stack}\n${error.cause?.stack ?? ""}`);
    }
    ready = true;
    settings.update({ paired: registry.lamps.size > 0 });
    refresh();
}

const lampName = lamp => settings.values.lamps[lamp.id]?.name ?? lamp.name ?? t("Lamp");

function currentScene() {
    if (preview) return preview;
    const all = [...SYSTEM_SCENES, ...settings.values.scenes];
    return all.find(scene => scene.id === settings.values.sceneId) ?? all[0];
}

function setMode(mode) {
    if (!MODES.includes(mode)) return;
    if (mode !== "scene") preview = null;
    settings.update({ mode, ...(mode !== "off" && { lastMode: mode }) });
    show?.play();
    refresh();
}

function togglePower() {
    setMode(settings.values.mode === "off" || show?.heldOff ? settings.values.lastMode : "off");
}

/** Перед сном, выключением ПК и выходом оставить лампу в спокойном состоянии. */
async function calm() {
    stopCapture();
    if (!show) return;
    const { mode, exitMode } = settings.values;
    if (!show.online || mode === "off" || mode === exitMode) return show.stop();
    await show.finish(exitMode).catch(error => log(`Could not restore the light: ${error.message}`));
}

function wake() {
    if (quitting || !ready) return;
    void registry.reconnect();
    show.play();
    refresh();
}

async function quit() {
    quitting = true;
    log("Quit");
    clearBluetoothMarker();
    settings?.save();
    globalShortcut.unregisterAll();
    window?.destroy();
    sessionWatcher?.destroy();
    const deadline = new Promise(resolve => setTimeout(resolve, 6000));
    await Promise.race([deadline, (async () => {
        await calm();
        await registry?.close();
    })().catch(error => log(`Error on exit: ${error.stack}`))]);
    tray?.destroy();
    app.exit(0);
}

// --- захват экрана ----------------------------------------------------------

function allowOwnCapture() {
    const own = contents => contents?.getURL().startsWith("file://");
    const allowed = ["media", "display-capture"];
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
        callback(own(contents) && allowed.includes(permission)));
    session.defaultSession.setPermissionCheckHandler((contents, permission) =>
        own(contents) && allowed.includes(permission));
    // Режим «Музыка»: звук, который играет на ПК, без микрофона
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
        const [source] = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
        callback(source && request.frame?.url.startsWith("file://") ? { video: source, audio: "loopback" } : {});
    });
}

/** Страница захвата живёт, только пока нужен режим «Экран» или «Музыка»: в остальных режимах памяти она не занимает. */
async function openCaptureWindow() {
    if (captureWindow && !captureWindow.isDestroyed()) return captureWindow;
    captureWindow = new BrowserWindow({
        show: false,
        width: 100,
        height: 100,
        skipTaskbar: true,
        webPreferences: {
            preload: path.join(DIR, "capture-preload.cjs"), backgroundThrottling: false, spellcheck: false,
            autoplayPolicy: "no-user-gesture-required",
        },
    });
    captureWindow.webContents.on("render-process-gone", (_event, details) => {
        if (quitting) return;
        log(`Capture crashed: ${details.reason}`);
        closeCaptureWindow();
        restartCapture();
    });
    const created = captureWindow;
    await created.loadFile(path.join(DIR, "capture.html"));
    return created;
}

function closeCaptureWindow() {
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.destroy();
    captureWindow = null;
}

function wantCapture() {
    return !quitting && ["screen", "music"].includes(settings.values.mode) && show?.online && !show.heldOff;
}

function captureTarget() {
    if (settings.values.mode === "music") return { key: "music" };
    const display = screen.getAllDisplays().find(d => String(d.id) === settings.values.display) ?? screen.getPrimaryDisplay();
    const { fps } = SPEEDS[settings.values.speed];
    return { id: String(display.id), fps, key: `${display.id}@${fps}` };
}

async function startCapture() {
    captureRetry = null;
    const { id, fps, key } = captureTarget();
    if (captureKey === key) return;
    captureKey = key;
    if (key === "music") return startMusic();
    try {
        const [target, sources] = await Promise.all([
            openCaptureWindow(),
            desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }),
        ]);
        const source = sources.find(item => item.display_id === id) ?? sources[0];
        if (!source) throw new Error("Windows did not provide the screen image");
        if (captureKey !== key || target.isDestroyed()) return; // пока ждали, захват остановили
        target.webContents.send("start", source.id, fps);
        log(`Capturing ${source.name}, ${fps} fps`);
    } catch (error) {
        if (captureKey !== key) return; // окно захвата закрыли, пока оно открывалось
        captureFailed(error.message);
    }
}

async function startMusic() {
    show.conductor.reset();
    try {
        const target = await openCaptureWindow();
        if (captureKey !== "music" || target.isDestroyed()) return;
        // Chromium отдаёт звук системы только «по нажатию», второй аргумент его имитирует
        await target.webContents.executeJavaScript("startMusic()", true);
        log("Listening to this PC");
    } catch (error) {
        if (captureKey !== "music") return;
        captureFailed(error.message);
    }
}

function stopCapture() {
    clearTimeout(captureRetry);
    captureRetry = null;
    captureKey = null;
    closeCaptureWindow();
}

function restartCapture() {
    clearTimeout(captureRetry);
    captureKey = null;
    captureRetry = wantCapture() ? setTimeout(startCapture, 400) : null;
}

function captureFailed(message) {
    if (captureError !== message) log(`Capture failed: ${message}`);
    captureError = message;
    stopCapture();
    if (wantCapture()) captureRetry = setTimeout(startCapture, settings.values.mode === "music" ? SOUND_RETRY_MS : CAPTURE_RETRY_MS);
    pushState();
}

// --- окно, трей, автозапуск ---------------------------------------------------

function showWindow() {
    if (window && !window.isDestroyed()) {
        if (!painted) return; // появится само, как только нарисуется
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        return;
    }
    window = new BrowserWindow({
        width: 1120,
        height: 740,
        useContentSize: true,
        frame: false,
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        title: "Auracover",
        backgroundColor: "#0a0a0b",
        icon: path.join(DIR, "icon.png"),
        webPreferences: {
            preload: path.join(DIR, "ui-preload.cjs"), spellcheck: false,
            additionalArguments: [`--language=${settings.values.language}`],
        },
    });
    painted = false;
    const opening = window;
    const reveal = () => {
        if (painted || opening !== window) return;
        painted = true;
        window.show();
    };
    window.once("ready-to-show", reveal);
    setTimeout(reveal, 4000); // видеодрайвер может и не сообщить, что окно готово
    window.on("closed", () => {
        window = null; // закрытое окно память не занимает, программа остаётся в трее
        if (preview) {
            preview = null;
            show?.play();
        }
    });
    window.loadFile(path.join(DIR, "ui.html"));
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
}

function createTray() {
    tray = new Tray(nativeImage.createFromPath(path.join(DIR, "tray.png")).resize({ width: 16, height: 16, quality: "best" }));
    tray.on("click", showWindow);
    updateTray();
}

let trayKey = "";
function updateTray() {
    const { mode, sceneId, scenes } = settings.values;
    const key = JSON.stringify([settings.values.language, mode, sceneId, scenes.map(s => [s.id, s.name]), statusText(), autostart()]);
    if (key === trayKey) return; // меню Windows дорогое, без нужды не пересобираем
    trayKey = key;
    tray.setToolTip(`Auracover: ${statusText().toLowerCase()}`);
    const item = (label, value) => ({ label, type: "radio", checked: mode === value, click: () => setMode(value) });
    const pick = scene => ({
        label: scene.name, type: "radio", checked: mode === "scene" && scene.id === sceneId,
        click: () => playScene(scene.id),
    });
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: t("Open Auracover"), click: showWindow },
        { type: "separator" },
        item(t("Screen color"), "screen"),
        item(t("Music and SmartMood"), "music"),
        item(t("Custom color"), "color"),
        item(t("White light"), "white"),
        { label: t("Presets"), submenu: [...SYSTEM_SCENES, ...scenes].map(pick) },
        item(t("Turn lights off"), "off"),
        { type: "separator" },
        {
            label: t("Start with Windows"), type: "checkbox", checked: autostart(),
            click: entry => { setAutostart(entry.checked); pushState(); },
        },
        { type: "separator" },
        { label: t("Quit"), click: () => void quit() },
    ]));
}

function autostart() {
    return app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin;
}

function setAutostart(on) {
    if (!app.isPackaged) return;
    app.setLoginItemSettings({ openAtLogin: on, args: ["--hidden"] });
}

function statusText() {
    if (!ready && !registry?.lamps.size) return t("Starting up");
    if (!registry.lamps.size) return t("Add your first lamp");
    if (!show.online) return registry.lamps.size > 1 ? t("Looking for your lamps") : t("Looking for your lamp");
    if (show.heldOff) return t("Switched off elsewhere");
    const { mode } = settings.values;
    if (mode === "scene") return currentScene().name;
    return { screen: t("Screen color"), music: settings.values.music.source === "smart" ? "SmartMood" : t("Music light"), color: t("Custom color"), white: t("White light"), off: t("Lights off") }[mode];
}

function failureText() {
    if (show?.online) {
        if (captureError && settings.values.mode === "screen") return t("Cannot see the screen: {0}", t(captureError));
        if (captureError && settings.values.mode === "music") return t("Cannot hear this PC. Check that Windows has an output device selected: speakers or headphones.");
        return failures.values().next().value ?? null;
    }
    const matter = !registry?.lamps.size || [...registry.lamps.values()].some(lamp => lamp.protocol === "matter");
    return matter ? matterError ?? ipv6Hint() : null;
}

function ipv6Hint() {
    const ipv6 = Object.values(os.networkInterfaces()).flat().some(item => item.family === "IPv6" && !item.internal);
    return ipv6 ? null
        : t("IPv6 is off on the network adapter, and Matter lamps cannot be found without it. Turn on “Internet Protocol Version 6 (TCP/IPv6)” in the adapter properties.");
}

/**
 * SmartMood без музыки смотрит, занят ли человек. Windows сообщает только, сколько секунд назад
 * мышь или клавиатуру трогали в последний раз: какие клавиши нажаты, программа не знает и узнать не может.
 */
const TOUCH_EVERY_MS = 500;
let touchTimer = null;
function watchHands() {
    const needed = !quitting && settings.values.mode === "music" && settings.values.music.source === "smart";
    if (!needed) {
        clearInterval(touchTimer);
        touchTimer = null;
        return;
    }
    touchTimer ??= setInterval(() => show?.conductor.touch(powerMonitor.getSystemIdleTime() < 1, TOUCH_EVERY_MS / 1000), TOUCH_EVERY_MS);
}

/** Привести захват, трей и окно в соответствие с состоянием. */
function refresh() {
    if (quitting) return;
    watchHands();
    if (!wantCapture()) stopCapture();
    else if (captureKey !== captureTarget().key && !captureRetry) void startCapture();
    pushState();
}

function send(channel, payload) {
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function pushState() {
    if (quitting) return;
    updateTray();
    send("state", state());
}

function lampStates() {
    return [...(registry?.lamps.values() ?? [])].map(lamp => ({
        ...settings.values.lamps[lamp.id],
        id: lamp.id,
        protocol: lamp.protocol,
        source: lamp.id.split(":")[0],
        name: lampName(lamp),
        online: lamp.online,
        heldOff: Boolean(show.directors.get(lamp.id)?.heldOff),
        kelvinRange: lamp.kelvinRange,
        failure: failures.get(lamp.id) ?? null,
        show: shows.get(lamp.id) ?? null,
    }));
}

function state() {
    const { devices, hubs, lamps, ...open } = settings.values; // ключи ламп окну не нужны
    return {
        ready,
        paired: ready ? registry.lamps.size > 0 : settings.values.paired,
        online: Boolean(show?.online),
        heldOff: Boolean(show?.heldOff),
        bluetooth: Boolean(registry?.matter?.bluetoothReady),
        matterError: matterError ?? ipv6Hint(),
        lamps: lampStates(),
        hubs: registry?.hubs ?? [],
        zones: show?.zones() ?? [],
        status: statusText(),
        failure: failureText(),
        searchingSince,
        settings: open,
        systemScenes: SYSTEM_SCENES,
        moods: Object.fromEntries(Object.entries(MOODS).map(([id, { name, colors }]) => [id, { name, colors }])),
        mood: show?.conductor.state ?? null,
        limits: LIMITS,
        autostart: autostart(),
        version: app.getVersion(),
        github: GITHUB,
        displays: screen.getAllDisplays().map((display, index) => ({
            id: String(display.id),
            label: `${display.label || `Монитор ${index + 1}`}, ${display.size.width}×${display.size.height}`,
        })),
    };
}

// --- связь с окнами -------------------------------------------------------------

function playScene(id) {
    preview = null;
    settings.update({ sceneId: id });
    setMode("scene");
}

/** Настройки, которые меняют свет прямо сейчас. Остальные просто сохраняются. */
const LIVE = ["brightness", "whiteKelvin", "color", "sceneSpeed"];
const LAYOUT = ["area", "focusSize", "anchorSize", "room"];
const INTERNAL = ["mode", "lastMode", "firstRunDone", "paired", "language", "scenes", "sceneId", "lamps", "devices", "hubs"];

function registerIpc() {
    let lastPreviewAt = 0;
    ipcMain.on("frame", (event, pixels, width, height) => {
        if (event.sender !== captureWindow?.webContents || !captureKey) return;
        if (captureError) {
            captureError = null;
            pushState();
        }
        show.frame(pixels, width, height);
        const now = Date.now();
        if (now - lastPreviewAt < 95 || !window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) return;
        lastPreviewAt = now;
        send("live", { pixels, width, height, rtt: show.rtt });
    });
    ipcMain.on("sound", (event, sound) => {
        if (event.sender !== captureWindow?.webContents || captureKey !== "music") return;
        if (captureError) {
            captureError = null;
            pushState();
        }
        show.conductor.feed(sound);
        const now = Date.now();
        if (now - lastPreviewAt < 30 && !sound.beat) return;
        if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) return;
        lastPreviewAt = now;
        send("sound", { bands: sound.bands, beat: sound.beat, ...show.conductor.state });
    });
    ipcMain.on("capture-error", (event, message) => {
        if (event.sender === captureWindow?.webContents && captureKey) captureFailed(message);
    });

    const handlers = {
        state: () => state(),
        mode: mode => setMode(mode),
        power: () => togglePower(),
        settings: patch => {
            const safe = Object.fromEntries(Object.entries(patch).filter(([key]) => !INTERNAL.includes(key)));
            settings.update(safe);
            if (LAYOUT.some(key => key in safe)) {
                show?.arrange();
                send("zones", show?.zones() ?? []);
            }
            if (LIVE.some(key => key in safe)) show?.adjust();
            if ("sceneSpread" in safe && settings.values.mode === "scene") show?.play();
            if ("display" in safe || "speed" in safe || "music" in safe) refresh();
            else updateTray();
        },
        /** Место, имя и личные настройки одной лампы. all — применить цвет ко всем и забыть личные. */
        lamp: ({ id, patch }) => {
            settings.updateLamp(id, patch);
            if ("on" in patch) show.toggle(id);
            if (["x", "y", "height", "anchor"].some(key => key in patch)) {
                show.arrange();
                send("zones", show.zones());
            }
            if ("brightness" in patch || "color" in patch) show.directors.get(id)?.adjust();
            if ("name" in patch || "on" in patch || "height" in patch) refresh();
        },
        "same-color": () => {
            for (const id of Object.keys(settings.values.lamps)) settings.updateLamp(id, { color: null });
            show.adjust();
            pushState();
        },
        blink: async id => {
            const lamp = registry.lamps.get(id);
            if (!lamp?.online) throw new UserError(t("The lamp is offline."));
            show.directors.get(id).stop();
            for (const level of [20, 254, 20, 254]) {
                await lamp.set({ h: 0.55, s: 0.6, level }, 0.2, true);
                await new Promise(resolve => setTimeout(resolve, 350));
            }
            show.toggle(id);
        },
        discover: () => registry.discover(),
        "add-device": device => {
            if (device.key) secrets.add(device.key);
            return registry.addDevice(device).then(() => refresh());
        },
        "add-hub": async hub => {
            if (hub.password) secrets.add(hub.password);
            await registry.addHub(hub);
            refresh();
        },
        "remove-hub": async kind => {
            const { name } = registry.hubs.find(hub => hub.kind === kind);
            if (!(await confirm(t("Disconnect {0}?", name), t("Its lamps will disappear from Auracover. Nothing changes on the bridge itself."), t("Disconnect")))) return;
            await registry.removeHub(kind);
            refresh();
        },
        "join-zigbee": () => registry.joinZigbee(),
        bluetooth: () => enableBluetooth(),
        /** Подписи в окне создаются один раз, поэтому на новом языке открываем его заново на том же месте. */
        language: next => {
            settings.update({ language: next });
            setLanguage(settings.values.language);
            const [x, y] = window.getPosition();
            window.destroy();
            showWindow();
            window.setPosition(x, y);
            updateTray();
        },
        github: () => shell.openExternal(GITHUB),
        "play-scene": id => playScene(id),
        "preview-scene": raw => {
            const scene = raw && cleanScene({ ...raw, id: "preview" });
            preview = scene || null;
            if (scene) settings.update({ mode: "scene", lastMode: "scene" });
            show?.play();
            refresh();
        },
        "save-scene": raw => {
            const { scenes } = settings.values;
            const known = scenes.findIndex(scene => scene.id === raw?.id);
            if (known < 0 && scenes.length >= LIMITS.scenes) throw new UserError(t("You cannot save more than {0} presets.", LIMITS.scenes));
            const scene = cleanScene({ ...raw, id: known < 0 ? randomUUID() : raw.id });
            if (!scene) throw new UserError(t("The preset has no colors."));
            settings.update({ scenes: known < 0 ? [...scenes, scene] : scenes.with(known, scene) });
            playScene(scene.id);
            return scene.id;
        },
        "delete-scene": id => {
            const { scenes, sceneId } = settings.values;
            settings.update({ scenes: scenes.filter(scene => scene.id !== id) });
            if (sceneId === id) playScene(SYSTEM_SCENES[0].id);
            else pushState();
        },
        autostart: on => {
            setAutostart(Boolean(on));
            pushState();
        },
        pair,
        "cancel-pair": () => registry.matter?.cancelPairing(),
        reconnect: () => {
            searchingSince = Date.now();
            return registry.reconnect();
        },
        "remove-lamp": async id => {
            const lamp = registry.lamps.get(id);
            if (!lamp) return;
            const again = { matter: t("To bring it back you will need the code from the lamp or from another app."), tuya: t("To bring it back you will need its local key again.") }[lamp.protocol] ?? "";
            const sure = await confirm(t("Remove the lamp “{0}”?", lampName(lamp)),
                t("If it is only offline, there is no need to remove it: it reconnects by itself as soon as it is back.") + (again && `\n\n${again}`), t("Remove"));
            if (!sure) return;
            await registry.remove(id);
            settings.forgetLamp(id);
            refresh();
        },
        share: id => registry.lamps.get(id).shareCode(),
        copy: text => clipboard.writeText(String(text).slice(0, 200)),
        "open-log": () => shell.openPath(logPath),
        licenses: () => shell.openPath(app.isPackaged ? path.join(path.dirname(app.getPath("exe")), "THIRD-PARTY-LICENSES.txt")
            : path.join(app.getAppPath(), "out", "THIRD-PARTY-LICENSES.txt")),
        minimize: () => window?.minimize(),
        close: () => window?.close(),
    };
    for (const [name, handler] of Object.entries(handlers)) {
        ipcMain.handle(name, async (event, payload) => {
            if (event.sender !== window?.webContents) return { error: t("No access") };
            try {
                return { result: await handler(payload) };
            } catch (error) {
                log(`${name}: ${error.stack}\n${error.cause?.stack ?? ""}`);
                return { error: error instanceof UserError ? error.message : t("That did not work: {0}", error.message) };
            }
        });
    }
}

async function confirm(message, detail, action) {
    const { response } = await dialog.showMessageBox(window, {
        type: "question", message, detail, buttons: [action, t("Cancel")], defaultId: 1, cancelId: 1,
    });
    return response === 0;
}

async function pair({ code, wifi, thread }) {
    if (!registry?.matter?.started) throw new UserError(matterError ?? t("The app is still starting, give it a couple of seconds."));
    for (const secret of [wifi?.password, thread?.dataset]) {
        if (!secret) continue;
        secrets.add(secret);
        secrets.add(Buffer.from(secret).toString("hex"));
    }
    if (wifi || thread) await enableBluetooth();
    const first = registry.lamps.size === 0;
    await registry.matter.pair({
        code,
        wifi,
        thread,
        confirm: text => confirm(t("Continue pairing?"), text, t("Continue")),
    });
    settings.update({ paired: true });
    if (first) setMode("screen");
    else refresh();
}

// --- журнал ---------------------------------------------------------------------

function openLog(file) {
    logPath = file;
    logSize = 0;
    try {
        logSize = fs.statSync(file).size;
        if (logSize > LOG_LIMIT) {
            fs.renameSync(file, `${file}.old`);
            logSize = 0;
        }
    } catch {
        // журнала ещё нет
    }
}

function log(text) {
    let line = String(text);
    for (const secret of secrets) if (secret) line = line.replaceAll(secret, "***");
    if (!/^\d{4}-/.test(line)) line = `${new Date().toLocaleString("sv")} ${line}`;
    if (!app.isPackaged) console.log(line);
    if (!logPath) return;
    if (logSize > LOG_LIMIT) openLog(logPath);
    try {
        fs.appendFileSync(logPath, `${line}\n`); // синхронно: последняя строка перед сбоем самая ценная
        logSize += line.length;
    } catch {
        // диск заполнен: работаем без журнала
    }
}
