const wrap = value => ((value % 1) + 1) % 1;

export function hsToRgb(h, s) {
    const f = n => {
        const k = (n + h * 6) % 6;
        return 1 - s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)];
}

export function rgbToHs(r, g, b) {
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    if (d === 0) return { h: 0, s: 0 };
    const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: wrap(h / 6), s: d / max };
}

export const toHex = rgb => `#${rgb.map(c => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;
export const fromHex = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
export const hsToHex = ({ h, s }) => toHex(hsToRgb(h, s));
export const hexToHs = hex => rgbToHs(...fromHex(hex));

/** Белый свет как оттенок и насыщенность, чтобы лампа на картинке меняла его вместе с цветами. */
export function kelvinToHs(kelvin) {
    if (kelvin <= 5200) return { h: 0.085, s: 0.52 * ((5200 - kelvin) / 2900) ** 0.85 };
    return { h: 0.6, s: 0.16 * ((kelvin - 5200) / 1300) };
}

/** Цвет между двумя оттенками по короткой дуге круга. */
export function mixHs(a, b, t) {
    const from = a.s < 0.04 ? b.h : a.h;
    const to = b.s < 0.04 ? from : b.h;
    return { h: wrap(from + (wrap(to - from + 0.5) - 0.5) * t), s: a.s + (b.s - a.s) * t };
}
