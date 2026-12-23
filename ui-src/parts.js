import { el, Fader } from "./widgets.js";

export function svg(path) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    node.setAttribute("viewBox", "0 0 24 24");
    node.innerHTML = path;
    return node;
}
export const PLUS = '<path d="M12 6v12M6 12h12"/>';
export const MINUS = '<path d="M7 12h10"/>';
export const RAINBOW = "linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)";

export const panel = (...children) => el("div", { class: "panel", style: "width:380px" }, ...children);
export const pill = (text, onclick, style = "") => el("button", { type: "button", class: `pill ${style}`.trim(), onclick }, text);

/** Строка «подпись — ползунок — значение» */
export function line(label, options) {
    const output = el("span", { class: "value" });
    const control = new Fader({ label, length: 166, output, ...options });
    return [control, el("div", { class: "line" }, el("span", {}, label), control.node, output)];
}
