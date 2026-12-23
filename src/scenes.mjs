import { t } from "./i18n.mjs";
/**
 * Пресет: { id, name, loop, flicker, steps: [{ color: "#rrggbb", level: 1..100, fade, hold }] }
 * fade — за сколько секунд прийти к цвету, hold — сколько на нём стоять.
 * flicker 0..1 — живое дрожание яркости, как у огня.
 */
const step = (color, level, fade, hold) => ({ color, level, fade, hold });

export const SYSTEM_SCENES = [
    { id: "candy-land", name: "Candy Land", loop: true, flicker: 0, steps: [
        step("#ff4fa3", 90, 1.6, 1.4), step("#ff7ad9", 100, 1.6, 1.0), step("#b86bff", 85, 1.8, 1.2),
        step("#5fb8ff", 95, 2.0, 1.4), step("#a77bff", 85, 1.6, 0.8), step("#ff6fc4", 95, 1.8, 1.0)] },
    { id: "moonwalk", name: "MoonWalk", loop: true, flicker: 0, steps: [
        step("#8fb4ff", 38, 4, 3), step("#c9d8ff", 60, 5, 2), step("#6d8dff", 26, 5, 3), step("#a9bcff", 48, 4, 2)] },
    { id: "lava-love", name: "Lava Love", loop: true, flicker: 0.35, steps: [
        step("#ff2a00", 85, 2.2, 2), step("#ff5a00", 100, 2.4, 1.6), step("#ff1230", 65, 2.6, 2), step("#ff3d00", 95, 2, 1.4)] },
    { id: "dark-fantasy", name: "Dark Fantasy", loop: true, flicker: 0.12, steps: [
        step("#5a12ff", 34, 4, 3), step("#8a0fd6", 22, 4, 2), step("#c1124f", 30, 4.5, 2.4), step("#7a10c8", 18, 4, 2)] },
    { id: "cyberpunk", name: "Cyberpunk", loop: true, flicker: 0, steps: [
        step("#ff0a8a", 100, 0.5, 1.8), step("#b400ff", 90, 0.6, 1.1), step("#00d5ff", 100, 0.5, 1.8),
        step("#2a4bff", 85, 0.7, 1.1), step("#c800ff", 95, 0.6, 0.9)] },
    { id: "king-gold", name: "King Gold", loop: true, flicker: 0.08, steps: [
        step("#ffb12e", 90, 3, 2.4), step("#ffcf66", 100, 2.4, 1.6), step("#ff9412", 70, 3, 2.2), step("#ffbe45", 95, 2.6, 1.8)] },
    { id: "aurora-veil", name: "Aurora Veil", loop: true, flicker: 0, steps: [
        step("#1dff9a", 60, 4, 2), step("#14e0c4", 75, 3.5, 1.6), step("#2ca8ff", 55, 4, 2), step("#6a6bff", 45, 4, 1.6), step("#18d6d0", 65, 4, 1.4)] },
    { id: "deep-ocean", name: "Deep Ocean", loop: true, flicker: 0, steps: [
        step("#0036ff", 40, 5, 2), step("#0086ff", 62, 4.5, 2), step("#00c2e0", 50, 5, 1.6), step("#0056ff", 34, 5, 2.4)] },
    { id: "campfire", name: "Campfire", loop: true, flicker: 0.75, steps: [
        step("#ff6a14", 78, 1, 4), step("#ff8a2b", 92, 1, 3), step("#ff5208", 60, 1.2, 3.4)] },
    { id: "neon-rain", name: "Neon Rain", loop: true, flicker: 0, steps: [
        step("#00f0ff", 90, 0.4, 0.9), step("#0a7bff", 55, 0.8, 0.8), step("#7a2bff", 90, 0.5, 1.0),
        step("#ff2bd0", 80, 0.6, 0.9), step("#5a3bff", 50, 0.8, 0.7)] },
    { id: "sakura-drift", name: "Sakura Drift", loop: true, flicker: 0, steps: [
        step("#ff8fb8", 70, 4, 2.4), step("#ffb7cf", 85, 3.6, 2), step("#ff7aa0", 58, 4, 2), step("#ffa08c", 72, 4.4, 1.8)] },
];

export const LIMITS = { scenes: 60, steps: 16, fade: 60, hold: 600 };

const number = (value, lo, hi, fallback) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, lo), hi) : fallback;

/** Приводит пресет к рабочему виду или возвращает null, если спасать нечего. */
export function cleanScene(raw) {
    if (!raw || typeof raw.id !== "string" || !Array.isArray(raw.steps)) return null;
    const steps = raw.steps
        .filter(item => /^#[0-9a-f]{6}$/i.test(item?.color))
        .slice(0, LIMITS.steps)
        .map(item => ({
            color: item.color.toLowerCase(),
            level: Math.round(number(item.level, 1, 100, 80)),
            fade: number(item.fade, 0, LIMITS.fade, 1),
            hold: number(item.hold, 0, LIMITS.hold, 1),
        }));
    if (!steps.length) return null;
    return {
        id: raw.id.slice(0, 64),
        name: String(raw.name ?? "").trim().slice(0, 40) || t("Untitled"),
        loop: raw.loop !== false,
        flicker: number(raw.flicker, 0, 1, 0),
        steps,
    };
}
