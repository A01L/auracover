import { GRID_H, GRID_W } from "./color.mjs";

/*
 * Откуда лампа берёт цвет на экране.
 *   immerse  весь кадр
 *   focus    середина кадра: главный герой, перекрестье, лицо
 *   anchor   точка, которую поставил человек, у каждой лампы своя
 *   edges    край экрана, ближайший к лампе: комната продолжает картинку
 */
export const AREAS = ["immerse", "focus", "anchor", "edges"];

const ASPECT = GRID_W / GRID_H;
const REACH = 1.6; // метров вбок от монитора, где лампа уже считается совсем сбоку

/**
 * Куда смотреть на экране, чтобы картинка продолжалась в сторону лампы.
 * Комната видна сверху, монитор повёрнут экраном к человеку, человек смотрит на экран.
 * @returns {{u: number, v: number}} направление от центра экрана: вправо и вниз, -1..1
 */
export function direction(lamp, monitor) {
    const angle = (-monitor.angle * Math.PI) / 180;
    const [dx, dy] = [lamp.x - monitor.x, lamp.y - monitor.y];
    const side = dx * Math.cos(angle) - dy * Math.sin(angle);
    const clamp = v => Math.min(Math.max(v, -1), 1);
    return { u: clamp(side / REACH), v: { high: -0.8, middle: 0, low: 0.8 }[lamp.height] ?? 0 };
}

/**
 * Вес каждой клетки кадра для лампы. null — весь кадр поровну.
 * @param {string} area
 * @param {object} lamp     { x, y, height, anchor: {x, y} }
 * @param {object} options  { monitor, focusSize, anchorSize }  размеры — доля высоты кадра
 */
export function mask(area, lamp, { monitor, focusSize, anchorSize }) {
    if (area === "immerse") return null;
    const weights = new Float32Array(GRID_W * GRID_H);
    const fill = weigh => {
        for (let y = 0; y < GRID_H; y++) {
            for (let x = 0; x < GRID_W; x++) weights[y * GRID_W + x] = weigh((x + 0.5) / GRID_W, (y + 0.5) / GRID_H);
        }
    };
    if (area === "edges") {
        const { u, v } = direction(lamp, monitor);
        const pull = Math.max(Math.abs(u), Math.abs(v));
        // Точка на рамке экрана, через которую картинка «вытекает» к лампе
        const edge = pull > 0.15 ? { x: 0.5 + (u / pull) * 0.5, y: 0.5 + (v / pull) * 0.5 } : null;
        fill((x, y) => {
            const border = Math.min(x * ASPECT, (1 - x) * ASPECT, y, 1 - y);
            const near = Math.exp(-((border / 0.16) ** 2));
            if (!edge) return near; // лампа прямо за монитором: вся рамка
            const away = Math.hypot((x - edge.x) * ASPECT, y - edge.y);
            return near * Math.exp(-((away / 0.55) ** 2));
        });
        return weights;
    }
    const { x: cx, y: cy } = area === "anchor" ? lamp.anchor : { x: 0.5, y: 0.5 };
    const radius = (area === "anchor" ? anchorSize : focusSize) / 2;
    // У фокуса форма кадра, у якоря — круг
    const stretch = area === "anchor" ? ASPECT : ASPECT / 1.5;
    fill((x, y) => {
        const away = Math.hypot((x - cx) * stretch, y - cy) / radius;
        return away <= 0.7 ? 1 : away >= 1.15 ? 0 : (1.15 - away) / 0.45;
    });
    // Очень маленький якорь может не задеть ни одной клетки
    const at = Math.min(Math.floor(cy * GRID_H), GRID_H - 1) * GRID_W + Math.min(Math.floor(cx * GRID_W), GRID_W - 1);
    weights[at] = 1;
    return weights;
}
