/** Анализ кадра: маленький RGBA-кадр -> акцентный цвет и уровень яркости. */

export const GRID_W = 64;
export const GRID_H = 36;

const BINS = 36;
const BLACK_LEVEL = 0.03;    // темнее этого сцена считается чёрной
const BAR_LEVEL = 0.05;      // темнее этого строки по краям считаются чёрными полосами
const MAX_BAR_SHARE = 0.3;   // больше 30% с одной стороны полосой не считаем
const COVERAGE_ON = 0.04;    // доля цветных пикселей, с которой сцена считается цветной
const COVERAGE_OFF = 0.02;   // и ниже которой снова нейтральной: зазор убирает дребезг
const MIN_SATURATION = 0.2;  // белое и серое отсекаем
const MIN_VALUE = 0.12;      // чёрное отсекаем
const NEUTRAL = { h: 0.08, s: 0.42 }; // тёплый свет для чёрно-белых сцен

const clamp = (value, lo, hi) => Math.min(Math.max(value, lo), hi);
const mod = (value, base) => ((value % base) + base) % base;

/** r, g, b в 0..1 -> [h, s, v] в 0..1 */
export function rgbToHsv(r, g, b) {
    const v = Math.max(r, g, b);
    const d = v - Math.min(r, g, b);
    if (d === 0) return [0, 0, v];
    const h = v === r ? mod((g - b) / d, 6) : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h / 6, d / v, v];
}

export function hsvToRgb(h, s, v) {
    const channel = n => {
        const k = mod(n + h * 6, 6);
        return v - v * s * clamp(Math.min(k, 4 - k), 0, 1);
    };
    return [channel(5), channel(3), channel(1)];
}

/**
 * Кадр, разобранный один раз на все лампы.
 * @param {Uint8Array|Uint8ClampedArray} data RGBA, width * height * 4
 */
export function readFrame(data, width = GRID_W, height = GRID_H) {
    const count = width * height;
    const hue = new Float32Array(count);
    const saturation = new Float32Array(count);
    const value = new Float32Array(count);
    for (let i = 0; i < count; i++) {
        [hue[i], saturation[i], value[i]] = rgbToHsv(data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255);
    }
    return { width, height, hue, saturation, value, area: activeArea(value, width, height) };
}

export class ColorAnalyzer {
    #color = NEUTRAL;
    #hueBin = null;

    /**
     * @param {ReturnType<typeof readFrame>} frame
     * @param {Float32Array | null} weights  вес клеток, null — весь кадр поровну
     * @param {boolean} fit  растянуть веса на картинку без чёрных полос кино, а не на весь экран
     * @returns {{ h: number, s: number, level: number }}  всё в 0..1
     */
    analyze(frame, saturationBoost = 1.15, weights = null, fit = true) {
        const { width, height, hue, saturation, value } = frame;
        const { x0, x1, y0, y1 } = fit ? frame.area : { x0: 0, x1: width, y0: 0, y1: height };
        const column = x => Math.floor(((x - x0) * width) / (x1 - x0));
        const levels = [];  // [яркость, вес]
        const pixels = [];  // [h, s, вес]
        let sum = 0, total = 0, colored = 0;
        for (let y = y0; y < y1; y++) {
            const row = Math.floor(((y - y0) * height) / (y1 - y0)) * width;
            for (let x = x0; x < x1; x++) {
                const i = y * width + x;
                const share = weights ? weights[row + column(x)] : 1;
                if (share < 0.02) continue;
                const v = value[i];
                sum += v * share;
                total += share;
                levels.push([v, share]);
                // Насыщенное и яркое важнее большого и блёклого
                const s = saturation[i];
                if (v < MIN_VALUE || s < MIN_SATURATION) continue;
                colored += share;
                pixels.push([hue[i], s, s ** 1.5 * v * share]);
            }
        }
        if (!total) return { ...this.#color, level: 0 };

        // Среднее даёт общий тон, 90-й перцентиль не даёт ночной сцене с огнями стать темнотой
        levels.sort((a, b) => a[0] - b[0]);
        let passed = 0;
        const [bright] = levels.find(([, share]) => (passed += share) >= total * 0.9) ?? levels.at(-1);
        const light = 0.6 * (sum / total) + 0.4 * bright;
        if (light < BLACK_LEVEL) return { ...this.#color, level: 0 };

        this.#color = this.#accent(pixels, colored / total, saturationBoost);
        return { ...this.#color, level: Math.min((light - BLACK_LEVEL) / (0.85 - BLACK_LEVEL), 1) };
    }

    #accent(pixels, coverage, boost) {
        // Цвет сцены либо есть, либо нет. Полутона между ними давали бы белёсые вспышки.
        const colored = coverage > (this.#hueBin === null ? COVERAGE_ON : COVERAGE_OFF);
        if (!colored) {
            this.#hueBin = null;
            return NEUTRAL;
        }
        const raw = new Float64Array(BINS);
        for (const [h, , w] of pixels) raw[Math.min(Math.floor(h * BINS), BINS - 1)] += w;
        const hist = raw.map((w, i) => w + 0.5 * (raw[mod(i - 1, BINS)] + raw[mod(i + 1, BINS)]));
        if (this.#hueBin !== null) {
            // Гистерезис: два равных цвета в кадре не должны перетягивать лампу
            for (const shift of [-1, 0, 1]) hist[mod(this.#hueBin + shift, BINS)] *= 1.25;
        }
        const peak = hist.indexOf(Math.max(...hist));
        this.#hueBin = peak;

        // Точный оттенок: круговое среднее в окне ±1,5 бина вокруг пика
        const center = (peak + 0.5) / BINS;
        let total = 0, hueSum = 0, satSum = 0;
        for (const [h, s, w] of pixels) {
            const offset = mod(h - center + 0.5, 1) - 0.5;
            if (Math.abs(offset) > 1.5 / BINS) continue;
            total += w;
            hueSum += offset * w;
            satSum += s * w;
        }
        return { h: mod(center + hueSum / total, 1), s: Math.min((satSum / total) * boost, 1) };
    }
}

/** Отрезает чёрные полосы кино (21:9 на 16:9), чтобы они не занижали яркость. */
function activeArea(value, width, height) {
    const rows = new Float32Array(height);
    const cols = new Float32Array(width);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const v = value[y * width + x];
            if (v > rows[y]) rows[y] = v;
            if (v > cols[x]) cols[x] = v;
        }
    }
    const edges = lines => {
        const first = lines.findIndex(v => v > BAR_LEVEL);
        if (first < 0) return [0, lines.length];
        const last = lines.findLastIndex(v => v > BAR_LEVEL);
        const limit = Math.floor(lines.length * MAX_BAR_SHARE);
        return [Math.min(first, limit), Math.max(last + 1, lines.length - limit)];
    };
    const [y0, y1] = edges(rows);
    const [x0, x1] = edges(cols);
    return { x0, x1, y0, y1 };
}

/** "#rrggbb" -> оттенок и насыщенность. Яркость у лампы задаётся отдельно. */
export function hexToHs(hex) {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [h, s] = rgbToHsv(r, g, b);
    return { h, s };
}
