const { contextBridge, ipcRenderer } = require("electron");

const calls = [
    "state", "mode", "power", "settings", "play-scene", "preview-scene", "save-scene", "delete-scene", "autostart",
    "pair", "cancel-pair", "bluetooth", "discover", "add-device", "add-hub", "remove-hub", "join-zigbee",
    "lamp", "same-color", "blink", "remove-lamp", "share", "reconnect", "copy", "open-log", "licenses", "language", "github", "minimize", "close",
];
const events = ["state", "live", "show", "step", "sound", "mood", "zones"];

contextBridge.exposeInMainWorld("host", {
    language: process.argv.find(item => item.startsWith("--language="))?.slice(11) ?? "en",
    async call(name, payload) {
        if (!calls.includes(name)) throw new Error(`Unknown command: ${name}`);
        const { result, error } = await ipcRenderer.invoke(name, payload);
        if (error) throw new Error(error);
        return result;
    },
    on(name, handler) {
        if (events.includes(name)) ipcRenderer.on(name, (_event, payload) => handler(payload));
    },
});
