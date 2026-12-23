import { animate, Spring } from "./shape.js";
import { el } from "./widgets.js";
import { decimal, t } from "../src/i18n.mjs";

// План комнаты сверху: монитор с рабочим местом и лампы, которые можно переставить мышью или стрелками.
const AREA = { x: 34, y: 116, w: 552, h: 508 }; // куда вписываем комнату внутри блока
const SPILL = 1.55;                             // на сколько метров от лампы виден её свет
const HEIGHTS = { high: t("near the ceiling"), middle: t("at eye level"), low: t("near the floor") };

export class Plan {
    #canvas;
    #context;
    #room = { width: 4, depth: 3, monitor: { x: 2, y: 0.5, angle: 0 } };
    #tokens = new Map();
    #texture = null;
    #angle = new Spring(0, 200, 22);
    #job = dt => {
        const more = this.#angle.step(dt);
        this.desk.style.rotate = `${this.#angle.value.toFixed(2)}deg`;
        return more;
    };
    visible = false;

    /** light(id) — текущий свет лампы, onMove(id, {x, y}, done), onDesk({x, y, angle}, done), onSelect(id) */
    constructor(node, { light, onMove, onDesk, onSelect }) {
        Object.assign(this, { node, light, onMove, onDesk, onSelect });
        this.#canvas = el("canvas", { width: 620, height: 712 });
        this.#context = this.#canvas.getContext("2d");
        this.turn = el("button", { type: "button", class: "turn", "aria-label": t("Rotate the desk"), title: t("Drag to rotate") });
        this.desk = el("div", { class: "desk", tabindex: "0", role: "button", "aria-label": t("Monitor and desk. Arrow keys move it, Q and E rotate it.") }, this.turn);
        this.size = el("span", { class: "roomsize" });
        node.append(this.#canvas, this.desk, this.size);
        this.#drag(this.desk, () => this.#room.monitor, (spot, done) => {
            Object.assign(this.#room.monitor, spot);
            this.#place();
            this.onDesk(this.#room.monitor, done);
        });
        this.desk.addEventListener("keydown", event => {
            const way = { KeyQ: -15, KeyE: 15 }[event.code];
            if (way) this.#rotate(this.#room.monitor.angle + way, true);
        });
        this.#spin();
        const image = new Image();
        image.src = "assets/floor.webp";
        void image.decode().then(() => {
            this.#texture = image;
            this.draw();
        });
    }

    get #scale() {
        return Math.min(AREA.w / this.#room.width, AREA.h / this.#room.depth);
    }

    get #origin() {
        const k = this.#scale;
        return { x: AREA.x + (AREA.w - this.#room.width * k) / 2, y: AREA.y + (AREA.h - this.#room.depth * k) / 2 };
    }

    #rotate(angle, done) {
        const next = ((((Math.round(angle / 5) * 5 + 180) % 360) + 360) % 360) - 180;
        this.#room.monitor.angle = next;
        // Поворачиваем коротким путём
        this.#angle.target += ((((next - this.#angle.target) % 360) + 540) % 360) - 180;
        animate(this.#job);
        this.onDesk(this.#room.monitor, done);
    }

    #spin() {
        const angle = event => {
            const box = this.desk.getBoundingClientRect();
            return (Math.atan2(event.clientX - box.x - box.width / 2, box.y + box.height / 2 - event.clientY) * 180) / Math.PI;
        };
        let held = null;
        this.turn.addEventListener("pointerdown", event => {
            event.stopPropagation();
            this.turn.setPointerCapture(event.pointerId);
            held = { from: angle(event), start: this.#room.monitor.angle };
        });
        this.turn.addEventListener("pointermove", event => held && this.#rotate(held.start + angle(event) - held.from, false));
        const end = () => {
            if (held) this.onDesk(this.#room.monitor, true);
            held = null;
        };
        this.turn.addEventListener("pointerup", end);
        this.turn.addEventListener("pointercancel", end);
    }

    /** Перетаскивание и стрелки для монитора и ламп. Не выпускаем за стены. */
    #drag(node, get, move) {
        let held = null;
        const inside = spot => ({
            x: Number(Math.min(Math.max(spot.x, 0.1), this.#room.width - 0.1).toFixed(2)),
            y: Number(Math.min(Math.max(spot.y, 0.1), this.#room.depth - 0.1).toFixed(2)),
        });
        node.addEventListener("pointerdown", event => {
            node.setPointerCapture(event.pointerId);
            const { x, y } = get();
            held = { px: event.clientX, py: event.clientY, x, y };
            node.classList.add("held");
        });
        node.addEventListener("pointermove", event => {
            if (!held) return;
            const k = this.#scale;
            move(inside({ x: held.x + (event.clientX - held.px) / k, y: held.y + (event.clientY - held.py) / k }), false);
        });
        const end = () => {
            if (!held) return;
            held = null;
            node.classList.remove("held");
            const { x, y } = get();
            move({ x, y }, true);
        };
        node.addEventListener("pointerup", end);
        node.addEventListener("pointercancel", end);
        node.addEventListener("keydown", event => {
            const [dx, dy] = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[event.key] ?? [];
            if (dx === undefined) return;
            event.preventDefault();
            const { x, y } = get();
            move(inside({ x: x + dx, y: y + dy }), true);
        });
    }

    update(room, lamps, selected) {
        const held = this.node.querySelector(".held") || this.turn.matches(":active");
        if (!held) {
            this.#room = structuredClone(room);
            this.#angle.target += ((((room.monitor.angle - this.#angle.target) % 360) + 540) % 360) - 180;
            animate(this.#job);
        }
        for (const [id, token] of this.#tokens) {
            if (lamps.some(lamp => lamp.id === id)) continue;
            token.node.remove();
            this.#tokens.delete(id);
        }
        for (const lamp of lamps) {
            let token = this.#tokens.get(lamp.id);
            if (!token) {
                const node = el("button", { type: "button", class: "token" }, el("i"), el("span"));
                token = { node, lamp };
                this.#tokens.set(lamp.id, token);
                this.#drag(node, () => token.lamp, (spot, done) => {
                    token.lamp = { ...token.lamp, ...spot };
                    this.#place();
                    this.onMove(lamp.id, spot, done);
                });
                node.addEventListener("pointerdown", () => this.onSelect(lamp.id));
                node.addEventListener("focus", () => this.onSelect(lamp.id));
                this.node.append(node);
            }
            if (!token.node.classList.contains("held")) token.lamp = lamp;
            token.node.lastElementChild.textContent = lamp.name;
            token.node.dataset.height = lamp.height;
            token.node.classList.toggle("lost", !lamp.online);
            token.node.classList.toggle("muted", lamp.on === false);
            token.node.setAttribute("aria-pressed", lamp.id === selected);
            token.node.setAttribute("aria-label", t("{0}, {1}. Arrow keys move the lamp.", lamp.name, HEIGHTS[lamp.height]));
        }
        this.#place();
    }

    #place() {
        const k = this.#scale;
        const o = this.#origin;
        const { monitor, width, depth } = this.#room;
        this.desk.style.translate = `${o.x + monitor.x * k}px ${o.y + monitor.y * k}px`;
        this.desk.style.setProperty("--k", (k / 138).toFixed(3));
        for (const { node, lamp } of this.#tokens.values()) node.style.translate = `${o.x + lamp.x * k}px ${o.y + lamp.y * k}px`;
        this.size.textContent = t("{0} × {1} m", decimal(width), decimal(depth));
        this.size.style.translate = `${o.x}px ${o.y + depth * k + 10}px`;
        this.draw();
    }

    /** Пол, залитый светом ламп их настоящими цветами. Вызывается на каждое изменение света. */
    draw() {
        if (!this.visible) return;
        const c = this.#context;
        const k = this.#scale;
        const o = this.#origin;
        const [w, h] = [this.#room.width * k, this.#room.depth * k];
        c.globalCompositeOperation = "source-over";
        c.clearRect(0, 0, 620, 712);
        c.save();
        c.beginPath();
        c.roundRect(o.x, o.y, w, h, 26);
        c.clip();
        c.fillStyle = "#1b1b1f";
        c.fillRect(o.x, o.y, w, h);
        c.globalCompositeOperation = "lighter";
        for (const [id, { node, lamp }] of this.#tokens) {
            const light = this.light(id);
            const v = light ? light.now.v : 0;
            const [r, g, b] = (light?.rgb ?? [0, 0, 0]).map(part => Math.round(part * 255));
            node.style.setProperty("--c", `rgb(${r} ${g} ${b})`);
            node.style.setProperty("--v", v.toFixed(3));
            if (v <= 0) continue;
            const [x, y, radius] = [o.x + lamp.x * k, o.y + lamp.y * k, SPILL * k * { high: 1.25, middle: 1, low: 0.75 }[lamp.height]];
            const spill = c.createRadialGradient(x, y, 0, x, y, radius);
            for (const [at, a] of [[0, 0.95], [0.22, 0.6], [0.55, 0.2], [1, 0]]) spill.addColorStop(at, `rgb(${r} ${g} ${b} / ${a * v})`);
            c.fillStyle = spill;
            c.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        }
        if (this.#texture) {
            c.globalCompositeOperation = "multiply";
            c.drawImage(this.#texture, o.x, o.y, Math.max(w, h), Math.max(w, h));
        }
        c.restore();
        c.strokeStyle = "#ffffff24";
        c.lineWidth = 2;
        c.beginPath();
        c.roundRect(o.x, o.y, w, h, 26);
        c.stroke();
    }
}
