import { animate, Spring } from "./shape.js";

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
export const calmMotion = matchMedia("(prefers-reduced-motion: reduce)");

export function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (key === "class") node.className = value;
        else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
        else if (key in node && typeof value !== "string") node[key] = value;
        else node.setAttribute(key, value);
    }
    node.append(...children.filter(child => child !== null && child !== undefined));
    return node;
}

/** Общее для ползунка и ручки: значение, клавиатура, колесо, озвучка для экранного диктора. */
class Control {
    constructor(node, { min, max, step = 1, wrap = false, value = min, format = String, onInput, onDone }) {
        Object.assign(this, { node, min, max, step, wrap, value, format, onInput, onDone, held: false });
        node.tabIndex = 0;
        node.setAttribute("role", "slider");
        node.setAttribute("aria-valuemin", min);
        node.setAttribute("aria-valuemax", max);
        node.addEventListener("keydown", event => {
            const jump = event.key.startsWith("Page") ? 10 : 1;
            const way = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 }[event.key];
            const edge = { Home: min, End: max }[event.key];
            if (way === undefined && edge === undefined) return;
            event.preventDefault();
            this.input(edge ?? this.value + way * jump * this.keyStep);
            this.onDone?.(this.value);
        });
        node.addEventListener("wheel", event => {
            event.preventDefault();
            this.input(this.value - Math.sign(event.deltaY) * this.keyStep * 2);
            this.onDone?.(this.value);
        }, { passive: false });
        const finish = () => {
            if (!this.held) return;
            this.held = false;
            node.classList.remove("held");
            this.onDone?.(this.value);
        };
        node.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            node.setPointerCapture(event.pointerId);
            node.focus({ focusVisible: false });
            this.held = true;
            node.classList.add("held");
            this.grab(event);
        });
        node.addEventListener("pointermove", event => this.held && this.drag(event));
        node.addEventListener("pointerup", finish);
        node.addEventListener("pointercancel", finish);
    }

    get keyStep() {
        return Math.max(this.step, (this.max - this.min) / 100);
    }

    get share() {
        return (this.value - this.min) / (this.max - this.min);
    }

    /** Значение от человека */
    input(value) {
        const span = this.max - this.min;
        const next = this.wrap ? this.min + ((((value - this.min) % span) + span) % span) : clamp(value, this.min, this.max);
        const rounded = Number((Math.round((next - this.min) / this.step) * this.step + this.min).toFixed(4));
        if (rounded === this.value) return this.moved();
        this.value = rounded;
        this.moved();
        this.onInput?.(rounded);
    }

    /** Значение от программы: пока ручку держат, не мешаем */
    set(value) {
        if (this.held || value === this.value) return;
        this.value = value;
        this.moved();
    }

    moved() {
        const text = this.format(this.value);
        this.node.setAttribute("aria-valuenow", this.value);
        this.node.setAttribute("aria-valuetext", text);
        if (this.output) this.output.textContent = text;
        this.spring.target = this.position();
        if (calmMotion.matches) this.spring.value = this.spring.target;
        animate(this.job);
    }
}

/** Ползунок с фарфоровой шляпкой, как на микшерном пульте. */
export class Fader extends Control {
    constructor({ label, vertical = false, length, output, track, ...options }) {
        const node = el("div", { class: `fader${vertical ? " vertical" : ""}`, "aria-label": label });
        super(node, options);
        this.vertical = vertical;
        this.length = length;
        this.output = output;
        this.groove = el("div", { class: "groove" });
        this.fill = el("div", { class: "fill" });
        this.cap = el("div", { class: "cap" });
        this.groove.append(this.fill);
        node.append(this.groove, this.cap);
        node.style[vertical ? "height" : "width"] = `${length}px`;
        if (track) this.paint(track);
        this.spring = new Spring(this.position(), 420, 34);
        this.job = dt => {
            const more = this.spring.step(dt);
            this.place();
            return more;
        };
        this.moved();
        this.spring.value = this.spring.target;
        this.place();
    }

    paint(background) {
        this.groove.style.background = background;
        this.fill.hidden = true;
    }

    get travel() {
        return this.length - 40;
    }

    position() {
        return this.share * this.travel;
    }

    place() {
        const at = this.spring.value;
        this.cap.style.transform = this.vertical ? `translate(0, ${(this.travel - at).toFixed(1)}px)` : `translate(${at.toFixed(1)}px, 0)`;
        this.fill.style.transform = `${this.vertical ? "scaleY" : "scaleX"}(${((at + 20) / this.length).toFixed(4)})`;
    }

    point(event) {
        const box = this.node.getBoundingClientRect();
        return this.vertical ? box.bottom - 20 - event.clientY : event.clientX - box.left - 20;
    }

    grab(event) {
        const at = this.point(event);
        const near = Math.abs(at - this.position()) < 20;
        this.offset = near ? this.position() - at : 0; // взяли за шляпку — не прыгаем
        if (!near) this.drag(event);
    }

    drag(event) {
        this.input(this.min + ((this.point(event) + this.offset) / this.travel) * (this.max - this.min));
    }
}

/** Круглая ручка со стрелкой. Полный круг для оттенка, дуга 270° для остального. */
export class Dial extends Control {
    constructor({ label, size, sweep = 270, output, ...options }) {
        const node = el("div", { class: "dial", "aria-label": label });
        super(node, options);
        this.sweep = sweep;
        this.output = output;
        node.style.setProperty("--size", `${size}px`);
        this.hand = el("div", { class: "hand" });
        node.append(el("div", { class: "dial-body" }), el("div", { class: "dial-rim" }), this.hand);
        this.spring = new Spring(this.position(), 300, 26);
        this.job = dt => {
            const more = this.spring.step(dt);
            this.place();
            return more;
        };
        this.moved();
        this.spring.value = this.spring.target;
        this.place();
    }

    position() {
        const angle = (this.share - (this.wrap ? 0 : 0.5)) * this.sweep; // полный круг начинается сверху
        if (!this.wrap || !this.spring) return angle;
        return angle + Math.round((this.spring.target - angle) / 360) * 360; // через ноль идём коротким путём
    }

    place() {
        this.hand.style.transform = `rotate(${this.spring.value.toFixed(2)}deg)`;
        this.onTurn?.(this.spring.value / this.sweep + 0.5);
    }

    angle(event) {
        const box = this.node.getBoundingClientRect();
        return (Math.atan2(event.clientX - box.left - box.width / 2, box.top + box.height / 2 - event.clientY) * 180) / Math.PI;
    }

    grab(event) {
        this.last = this.angle(event);
        this.free = this.value;
        const { left, top, width } = this.node.getBoundingClientRect();
        const far = Math.hypot(event.clientX - left - width / 2, event.clientY - top - width / 2) > width * 0.52;
        // Щелчок по шкале: сразу к этому месту
        const share = this.wrap ? this.last / 360 : clamp(this.last / this.sweep, -0.5, 0.5) + 0.5;
        if (far) this.free = this.min + share * (this.max - this.min);
        if (far) this.input(this.free);
    }

    drag(event) {
        const angle = this.angle(event);
        const turn = ((angle - this.last + 540) % 360) - 180;
        this.last = angle;
        this.free += (turn / this.sweep) * (this.max - this.min);
        if (!this.wrap) this.free = clamp(this.free, this.min, this.max);
        this.input(this.free);
    }
}

/** Переключатель «одно из нескольких»: чёрная капля перетекает к выбранному. */
export class Choice {
    constructor({ label, items, value, onInput }) {
        this.onInput = onInput;
        this.blob = el("div", { class: "blob" });
        this.node = el("div", { class: "choice", role: "radiogroup", "aria-label": label }, this.blob);
        this.buttons = new Map(items.map(([id, text]) => {
            const button = el("button", { type: "button", role: "radio", onclick: () => this.pick(id) }, text);
            this.node.append(button);
            return [id, button];
        }));
        this.node.addEventListener("keydown", event => {
            const way = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
            if (!way) return;
            event.preventDefault();
            const ids = [...this.buttons.keys()];
            const next = ids[(ids.indexOf(this.value) + way + ids.length) % ids.length];
            this.pick(next);
            this.buttons.get(next).focus();
        });
        new ResizeObserver(() => this.place(true)).observe(this.node);
        this.set(value);
    }

    pick(id) {
        if (id === this.value) return;
        this.set(id);
        this.onInput(id);
    }

    set(id) {
        if (id === this.value) return;
        this.value = id;
        for (const [key, button] of this.buttons) {
            button.setAttribute("aria-checked", key === id);
            button.tabIndex = key === id ? 0 : -1;
        }
        this.place();
    }

    place(now = false) {
        const button = this.buttons.get(this.value);
        if (!button?.offsetWidth) return;
        const [left, right] = [button.offsetLeft, button.offsetLeft + button.offsetWidth];
        flow(this, left, right, now, (a, b) => {
            this.blob.style.transform = `translateX(${a.toFixed(1)}px)`;
            this.blob.style.width = `${(b - a).toFixed(1)}px`;
        });
    }
}

/** Капля: передний край уходит быстрее заднего, поэтому она растягивается и догоняет себя, как масло. */
export function flow(owner, start, end, now, draw) {
    owner.edges ??= [new Spring(start), new Spring(end)];
    const [a, b] = owner.edges;
    const forward = end > b.target || start > a.target;
    [a.stiffness, a.damping] = forward ? [170, 23] : [420, 34];
    [b.stiffness, b.damping] = forward ? [420, 34] : [170, 23];
    [a.target, b.target] = [start, end];
    if (now || calmMotion.matches) [a.value, b.value] = [start, end];
    owner.flowJob ??= dt => {
        const more = [a.step(dt), b.step(dt)].some(Boolean);
        owner.flowDraw(a.value, b.value);
        return more;
    };
    owner.flowDraw = draw;
    animate(owner.flowJob);
}

export function toggle(label, onInput) {
    const node = el("button", { type: "button", class: "toggle", role: "switch", "aria-label": label }, el("i"));
    node.addEventListener("click", () => {
        const on = node.getAttribute("aria-checked") !== "true";
        node.setAttribute("aria-checked", on);
        onInput(on);
    });
    node.set = on => node.setAttribute("aria-checked", Boolean(on));
    node.set(false);
    return node;
}
