// Невидимая страница: берёт поток экрана и отдаёт кадры 64x36, а в режиме «Музыка» слушает звук ПК.
// Chromium уменьшает картинку до 160x90 ещё до того, как она попадёт сюда.
import { AudioAnalyzer } from "../src/audio.mjs";

const WIDTH = 64;
const HEIGHT = 36;

const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
const context = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
context.imageSmoothingEnabled = true;
context.imageSmoothingQuality = "medium";

let current = null; // { stream, reader }
let generation = 0;

async function start(sourceId, fps) {
    stop();
    const mine = ++generation;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                mandatory: {
                    chromeMediaSource: "desktop",
                    chromeMediaSourceId: sourceId,
                    maxWidth: 160,
                    maxHeight: 90,
                    maxFrameRate: fps,
                },
            },
        });
        const [track] = stream.getVideoTracks();
        if (mine !== generation) return track.stop();

        const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
        current = { stream, reader };
        while (mine === generation) {
            const { value: frame, done } = await reader.read();
            if (done) break;
            context.drawImage(frame, 0, 0, WIDTH, HEIGHT);
            frame.close();
            host.frame(context.getImageData(0, 0, WIDTH, HEIGHT).data, WIDTH, HEIGHT);
        }
        if (mine === generation) throw new Error("the screen stream stopped");
    } catch (error) {
        if (mine !== generation) return;
        stop();
        host.error(error.message || error.name);
    }
}

/** Звук системы: новый способ Electron, а если он не дал дорожку — прежний, через захват рабочего стола. */
async function openSound() {
    const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let reason = "Windows did not provide the sound";
    try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ audio: plain, video: { width: 16, height: 16, frameRate: 1 } });
        if (stream.getAudioTracks().length) return stream;
        for (const track of stream.getTracks()) track.stop();
    } catch (error) {
        reason = error.message || error.name;
    }
    const desktop = { mandatory: { chromeMediaSource: "desktop" } };
    return navigator.mediaDevices.getUserMedia({ audio: desktop, video: desktop }).catch(() => {
        throw new Error(reason);
    });
}

/** Вызывает главный процесс. Ошибка уходит ему же. */
async function startMusic() {
    stop();
    const mine = ++generation;
    const stream = await openSound();
    const [track] = stream.getAudioTracks();
    if (mine !== generation) return void stream.getTracks().forEach(item => item.stop());
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    current = { stream, reader };
    void listen(reader, mine);
}

async function listen(reader, mine) {
    let analyzer = null;
    let mono = new Float32Array(0);
    let plane = new Float32Array(0);
    let waiting = 0;
    try {
        while (mine === generation) {
            const { value: data, done } = await reader.read();
            if (done) break;
            const { numberOfFrames: count, numberOfChannels: channels, sampleRate } = data;
            if (mono.length !== count) [mono, plane] = [new Float32Array(count), new Float32Array(count)];
            mono.fill(0);
            for (let channel = 0; channel < channels; channel++) {
                data.copyTo(plane, { planeIndex: channel, format: "f32-planar" });
                for (let i = 0; i < count; i++) mono[i] += plane[i] / channels;
            }
            data.close();
            analyzer ??= new AudioAnalyzer(sampleRate);
            for (const step of analyzer.push(mono)) {
                // Удар отправляем сразу, остальное — 30 раз в секунду
                if (!step.beat && ++waiting < 3) continue;
                waiting = 0;
                host.sound({ ...step, character: analyzer.character });
            }
        }
        if (mine === generation) throw new Error("the sound stream stopped");
    } catch (error) {
        if (mine !== generation) return;
        stop();
        host.error(error.message || error.name);
    }
}

function stop() {
    generation++;
    if (!current) return;
    current.reader.cancel().catch(() => {});
    for (const track of current.stream.getTracks()) track.stop();
    current = null;
}

host.onStart(start);
host.onStop(stop);
window.startMusic = startMusic;
