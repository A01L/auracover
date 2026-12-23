import { t } from "./i18n.mjs";
/** Ошибка с текстом, который можно показать человеку. */
export class UserError extends Error {}

export function withTimeout(promise, ms, text = t("The lamp did not answer in time")) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(text)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export const delay = ms => new Promise(resolve => setTimeout(resolve, Math.max(ms, 0)));
