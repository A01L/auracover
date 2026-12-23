const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("host", {
    onStart: handler => ipcRenderer.on("start", (_event, id, fps) => handler(id, fps)),
    onStop: handler => ipcRenderer.on("stop", () => handler()),
    frame: (pixels, width, height) => ipcRenderer.send("frame", pixels, width, height),
    sound: sound => ipcRenderer.send("sound", sound),
    error: message => ipcRenderer.send("capture-error", message),
});
