import ru from "./ru.mjs";

/** Языки интерфейса. Английские строки стоят прямо в коде, остальные берутся из словарей. */
export const LANGUAGES = { en: "English", ru: "Русский" };
const DICTIONARIES = { ru };
const FORMS = {
    lamp: { en: ["lamp", "lamps"], ru: ["лампа", "лампы", "ламп"] },
    color: { en: ["color", "colors"], ru: ["цвет", "цвета", "цветов"] },
};

// Окну язык известен с самого начала, главному процессу его сообщают настройки
let language = globalThis.host?.language ?? "en";

export function setLanguage(next) {
    language = next in LANGUAGES ? next : "en";
}

/** t("Color {0} of {1}", 2, 5) */
export function t(text, ...values) {
    const line = DICTIONARIES[language]?.[text] ?? text;
    return values.length ? line.replace(/\{(\d)\}/g, (_, i) => values[i]) : line;
}

/** plural(3, "lamp") -> "3 lamps", «3 лампы» */
export function plural(n, word) {
    const forms = FORMS[word][language];
    if (language !== "ru") return `${n} ${forms[n === 1 ? 0 : 1]}`;
    const tail = n % 100 > 10 && n % 100 < 20 ? 2 : n % 10 === 1 ? 0 : n % 10 > 1 && n % 10 < 5 ? 1 : 2;
    return `${n} ${forms[tail]}`;
}

/** Дробь по правилам языка: 2.5 или 2,5 */
export const decimal = (value, digits) => {
    const text = digits === undefined ? String(value) : value.toFixed(digits);
    return language === "ru" ? text.replace(".", ",") : text;
};
export const percent = value => (language === "ru" ? `${Math.round(value)} %` : `${Math.round(value)}%`);
