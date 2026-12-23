import { hsToRgb, kelvinToHs, mixHs } from "./color.js";
import { animate, Spring } from "./shape.js";

// Проходы света отрендерены в Blender отдельно и складываются как настоящий свет:
// комната без ламп + (комната при белой лампе × цвет) + сами лампы + (их свечение × цвет).
const LAYERS = ["amb", "light", "body", "shade", "glow", "core"];
const PIVOT = -260;        // точка подвеса провода выше экрана
const BULB = 0.462;        // центр колбы по высоте блока
const PULL_TO_SWITCH = 34; // на столько пикселей надо потянуть лампу, чтобы щёлкнуть
const CROP = { x: 0.33, w: 0.34, h: 0.72 }; // лампа занимает только середину слоёв
const SCALES = [1, 1, 0.8, 0.68, 0.58, 0.5, 0.46];
const MAX_BULBS = 6;
const DROP = { high: -46, middle: 8, low: 62 };

/** Состояние света одной лампы и переход к новому: повторяет то, что делает настоящая. */
export class Light {
    now = { h: 0.085, s: 0.3, v: 0 };
    #fade = null;

    show({ h, s, kelvin, level, seconds = 0.3, dip = 1 }) {
        const color = kelvin ? kelvinToHs(kelvin) : h === undefined ? { h: this.now.h, s: this.now.s } : { h, s };
        const v = level ? 0.12 + 0.88 * (level / 254) ** 0.7 : 0;
        this.#fade = { from: { ...this.now }, to: { ...color, v }, dip, start: performance.now(), ms: Math.max(seconds * 1000, 60) };
    }

    get rgb() {
        return hsToRgb(this.now.h, this.now.s);
    }

    /** true, пока цвет ещё меняется */
    step(now) {
        const fade = this.#fade;
        if (!fade) return false;
        const { from, to, dip } = fade;
        const t = Math.min((now - fade.start) / fade.ms, 1);
        if (dip < 1) {
            const low = Math.min(from.v, to.v) * Math.max(dip, 0.1);
            const down = t < 0.4;
            const k = down ? t / 0.4 : (t - 0.4) / 0.6;
            this.now = { ...(down ? from : to), v: down ? from.v + (low - from.v) * k : low + (to.v - low) * k };
        } else {
            this.now = { ...mixHs(from, to, t), v: from.v + (to.v - from.v) * t };
        }
        if (t >= 1) this.#fade = null;
        return t < 1;
    }
}

class Bulb {
    light = new Light();
    angle = 0;
    spin = 0;
    pull = new Spring(0, 260, 13);
    x = new Spring(0, 120, 18);
    drop = new Spring(0, 120, 18);
    scale = new Spring(1, 120, 18);
    name = "";

    constructor(id) {
        this.id = id;
    }

    swing(dt, grab) {
        if (grab) {
            this.angle += (grab.angle - this.angle) * Math.min(dt * 18, 1);
            this.spin = 0;
        } else {
            this.spin += (-21 * Math.sin(this.angle) - 1.15 * this.spin) * dt;
            this.angle += this.spin * dt;
        }
        const still = Math.abs(this.angle) < 0.0004 && Math.abs(this.spin) < 0.002;
        if (still && !grab) this.angle = this.spin = 0;
        return [this.pull.step(dt), this.x.step(dt), this.drop.step(dt), this.scale.step(dt), !still].some(Boolean);
    }
}

export class Stage {
    #canvas;
    #context;
    #scratch;
    #images = null;
    #width;
    #height;
    #bulbs = [];
    #grab = null;
    #selected = null;
    #job = (dt, now) => this.#tick(dt, now);

    /** onColor(rgb, v, last) — цвет для ободков, onSwitch(id) — дёрнули, onSelect(id | null) — нажали */
    constructor(canvas, width, height, events) {
        this.#canvas = canvas;
        this.#width = width;
        this.#height = height;
        this.events = events;
        this.#resize();
        canvas.addEventListener("pointerdown", event => this.#down(event));
        canvas.addEventListener("pointermove", event => this.#move(event));
        canvas.addEventListener("pointerup", () => this.#release(true));
        canvas.addEventListener("pointercancel", () => this.#release(false));
        void document.fonts.load("500 12px Onest").then(() => animate(this.#job));
    }

    #resize() {
        const scale = Math.min(devicePixelRatio, 1.6); // больше, чем в рендере, точек всё равно нет
        const [w, h] = [Math.round(this.#width * scale), Math.round(this.#height * scale)];
        Object.assign(this.#canvas, { width: w, height: h });
        this.#context = this.#canvas.getContext("2d", { alpha: false });
        this.#scratch = new OffscreenCanvas(w, h).getContext("2d", { alpha: false });
        void this.load();
        // Окно перенесли на монитор с другим масштабом: слои нужны в новом размере
        matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => this.#resize(), { once: true });
    }

    async load() {
        const { width, height } = this.#canvas;
        const loaded = await Promise.all(LAYERS.map(async name => {
            const image = new Image();
            image.src = `assets/${name}.webp`;
            await image.decode();
            return [name, await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" })];
        }));
        if (width !== this.#canvas.width) return; // пока грузили, масштаб сменился ещё раз
        this.#images = Object.fromEntries(loaded);
        animate(this.#job);
    }

    /** Лампы слева направо, как они стоят в комнате. Без ламп показываем одну погасшую. */
    setLamps(lamps) {
        const shown = lamps.length ? lamps.slice(0, MAX_BULBS) : [{ id: "none", x: 0, height: "middle", name: "" }];
        const order = [...shown].sort((a, b) => a.x - b.x);
        const count = order.length;
        const known = new Map(this.#bulbs.map(bulb => [bulb.id, bulb]));
        const fresh = this.#bulbs.length === 0 || known.has("none");
        this.#bulbs = order.map((lamp, i) => {
            const bulb = known.get(lamp.id) ?? new Bulb(lamp.id);
            const span = count > 1 ? 190 - 24 / count : 0;
            bulb.x.target = count > 1 ? -span + (2 * span * i) / (count - 1) : 0;
            bulb.drop.target = count > 1 ? (DROP[lamp.height] ?? 0) + (1 - SCALES[count]) * 250 : 0; // маленькие висят ниже, под заголовком
            bulb.scale.target = SCALES[count];
            bulb.name = count > 1 ? lamp.name : "";
            if (!known.has(lamp.id) || fresh) for (const key of ["x", "drop", "scale"]) bulb[key].value = bulb[key].target;
            return bulb;
        });
        animate(this.#job);
    }

    light(id) {
        return this.#bulbs.find(bulb => bulb.id === id)?.light;
    }

    select(id) {
        this.#selected = id;
        animate(this.#job);
    }

    show(id, state) {
        this.light(id)?.show(state);
        animate(this.#job);
    }

    /** Толкнуть лампу: сильнее — заметнее качнётся. */
    nudge(force, id = null) {
        for (const bulb of this.#bulbs) if (!id || bulb.id === id) bulb.spin += force * (0.8 + Math.random() * 0.4);
        animate(this.#job);
    }

    #tick(dt, now) {
        let moving = this.#grab !== null;
        let fading = false;
        for (const bulb of this.#bulbs) {
            if (bulb.swing(dt, this.#grab?.bulb === bulb ? this.#grab : null)) moving = true;
            if (bulb.light.step(now)) fading = true;
        }
        const main = this.#bulbs.find(bulb => bulb.id === this.#selected) ??
            this.#bulbs.reduce((a, b) => (b.light.now.v > a.light.now.v ? b : a), this.#bulbs[0]);
        if (main) this.events.onColor(main.light.rgb, main.light.now.v, !fading);
        this.#draw();
        this.events.onFrame();
        return moving || fading;
    }

    /** Кусок белого прохода × цвет, результат остаётся в scratch */
    #tint(image, color, x, y, w, h) {
        const s = this.#scratch;
        s.globalCompositeOperation = "source-over";
        s.drawImage(image, x, y, w, h, x, y, w, h);
        s.globalCompositeOperation = "multiply";
        s.fillStyle = color;
        s.fillRect(x, y, w, h);
        return s.canvas;
    }

    #draw() {
        if (!this.#images || !this.#canvas.offsetParent) return;
        const c = this.#context;
        const { width, height } = this.#canvas;
        const { amb, light } = this.#images;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalAlpha = 1;
        c.globalCompositeOperation = "copy";
        c.drawImage(amb, 0, 0);

        // Свет всех ламп на стене складывается, но две лампы не вдвое ярче одной
        const share = 1 / Math.max(this.#bulbs.length, 1) ** 0.6;
        const sum = [0, 0, 0];
        for (const { light: { now, rgb } } of this.#bulbs) rgb.forEach((part, i) => (sum[i] += part * now.v * share));
        if (sum.some(part => part > 0.002)) {
            const top = Math.max(1, ...sum);
            c.globalCompositeOperation = "lighter";
            c.drawImage(this.#tint(light, `rgb(${sum.map(part => Math.round((part / top) * 255)).join(" ")})`, 0, 0, width, height), 0, 0);
        }
        for (const bulb of this.#bulbs) this.#drawBulb(bulb);
    }

    #drawBulb(bulb) {
        const c = this.#context;
        const { width, height } = this.#canvas;
        const { body, shade, glow, core } = this.#images;
        const { now: { s, v }, rgb } = bulb.light;
        const dpr = height / this.#height;
        const size = bulb.scale.value;
        // Маятник: вращение вокруг точки подвеса, поэтому наклон лампы честный
        const pivot = PIVOT * dpr;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.translate(width / 2 + bulb.x.value * dpr, pivot);
        c.rotate(-bulb.angle);
        c.scale(size, size);
        c.translate(-width / 2, (-pivot + (bulb.pull.value + bulb.drop.value) * dpr) / size);

        const [x, w, h] = [Math.round(CROP.x * width), Math.round(CROP.w * width), Math.round(CROP.h * height)];
        // Без крайних точек: в рабочем холсте рядом лежит чужая картинка, и она просвечивала бы полоской
        const layer = image => c.drawImage(image, x + 3, 0, w - 6, h - 3, x + 3, 0, w - 6, h - 3);
        if (v > 0) { // сияние позади лампы: корпус остаётся плотным
            c.globalCompositeOperation = "lighter";
            const y = height * BULB;
            const halo = c.createRadialGradient(width / 2, y, 0, width / 2, y, height * 0.34);
            const [r, g, b] = rgb.map(part => Math.round(part * 255));
            for (const [at, a] of [[0, 0.36], [0.3, 0.25], [0.6, 0.07], [1, 0]]) halo.addColorStop(at, `rgb(${r} ${g} ${b} / ${a * v})`);
            c.fillStyle = halo;
            c.fillRect(width / 2 - height * 0.34, y - height * 0.34, height * 0.68, height * 0.68);
        }
        c.globalCompositeOperation = "source-over";
        c.drawImage(body, x, 0, w, 30, x, -900 * dpr, w, 902 * dpr); // провод за верхним краем
        layer(body);
        if (v > 0) {
            c.globalAlpha = v;
            layer(shade); // гасим белый пластик под свечением, иначе цвет выйдет разбавленным
            c.globalAlpha = 1;
            c.globalCompositeOperation = "lighter";
            const power = Math.min(v * 1.05, 1);
            layer(this.#tint(glow, `rgb(${rgb.map(part => Math.round(part * 255 * power)).join(" ")})`, x, 0, w, h));
            c.globalAlpha = v * (1 - 0.6 * s); // раскалённый центр у насыщенных цветов слабее, чтобы не уводил оттенок
            layer(core);
            c.globalAlpha = 1;
        }
        if (bulb.name) this.#drawName(bulb, dpr);
    }

    #drawName(bulb, dpr) {
        const c = this.#context;
        const { width, height } = this.#canvas;
        const size = bulb.scale.value;
        c.scale(1 / size, 1 / size);
        c.globalCompositeOperation = "source-over";
        c.font = `500 ${12 * dpr}px Onest`;
        c.textAlign = "center";
        c.textBaseline = "middle";
        const x = (width / 2) * size;
        const y = height * 0.6 * size + 18 * dpr;
        const limit = 104 * dpr;
        let text = bulb.name;
        while (text.length > 4 && c.measureText(text).width > limit) text = `${text.slice(0, -2).trimEnd()}…`;
        const chosen = bulb.id === this.#selected;
        const w = c.measureText(text).width + 22 * dpr;
        c.fillStyle = chosen ? "#f1f0ee" : "rgb(10 10 11 / .42)";
        c.beginPath();
        c.roundRect(x - w / 2, y - 13 * dpr, w, 26 * dpr, 13 * dpr);
        c.fill();
        c.fillStyle = chosen ? "#0a0a0b" : "#ffffffd0";
        c.fillText(text, x, y + dpr);
    }

    // --- лампу можно взять мышью: качнуть вбок, дёрнуть вниз, чтобы переключить, или просто выбрать ---

    #at({ offsetX, offsetY }) {
        return [...this.#bulbs].reverse().find(bulb => {
            const size = bulb.scale.value;
            const x = (offsetX - this.#width / 2 - bulb.x.value) / size;
            const y = (offsetY - bulb.drop.value) / size;
            return Math.abs(x) < 78 && y > this.#height * 0.14 && y < this.#height * 0.66;
        });
    }

    #down(event) {
        const bulb = this.#at(event);
        if (!bulb) return this.events.onSelect(null);
        this.#canvas.setPointerCapture(event.pointerId);
        this.#grab = { bulb, x: event.clientX, y: event.clientY, angle: bulb.angle, start: bulb.angle, fired: false, moved: false };
        this.#canvas.style.cursor = "grabbing";
        animate(this.#job);
    }

    #move(event) {
        const grab = this.#grab;
        if (!grab) {
            this.#canvas.style.cursor = this.#at(event) ? "grab" : "";
            return;
        }
        const [dx, dy] = [event.clientX - grab.x, event.clientY - grab.y];
        if (Math.hypot(dx, dy) > 4) grab.moved = true;
        const length = (this.#height * BULB - PIVOT) * grab.bulb.scale.value;
        grab.angle = Math.max(-0.42, Math.min(0.42, grab.start - dx / length));
        const pull = Math.max(0, dy);
        grab.bulb.pull.target = grab.bulb.pull.value = 46 * (1 - Math.exp(-pull / 60));
        if (pull > PULL_TO_SWITCH && Math.abs(dx) < pull && !grab.fired) {
            grab.fired = true;
            this.events.onSwitch(grab.bulb.id);
        }
        animate(this.#job);
    }

    #release(tap) {
        const grab = this.#grab;
        if (!grab) return;
        this.#grab = null;
        grab.bulb.pull.target = 0;
        if (tap && !grab.moved) this.events.onSelect(grab.bulb.id);
        this.#canvas.style.cursor = "";
        animate(this.#job);
    }
}
