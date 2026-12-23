// Форма большого блока: скруглённый прямоугольник, от которого соседи «отталкивают» край.
// Вогнутые углы и выемка под кнопку пересчитываются на каждый кадр анимации, поэтому зазор течёт, как масло.

const STRETCH = 1.22; // насколько угол длиннее обычного радиуса: даёт мягкое, «масляное» скругление
const EASE = 0.7;

function corners(points) {
    const n = points.length;
    return points.map(([x, y, r], i) => {
        const [px, py] = points[(i + n - 1) % n];
        const [nx, ny] = points[(i + 1) % n];
        const before = Math.hypot(x - px, y - py) || 1;
        const after = Math.hypot(nx - x, ny - y) || 1;
        const d = Math.min(r * STRETCH, before / 2, after / 2);
        const [ix, iy] = [(px - x) / before, (py - y) / before];
        const [ox, oy] = [(nx - x) / after, (ny - y) / after];
        const at = (ux, uy, k) => `${(x + ux * d * k).toFixed(2)} ${(y + uy * d * k).toFixed(2)}`;
        return { start: at(ix, iy, 1), curve: `C${at(ix, iy, 1 - EASE)} ${at(ox, oy, 1 - EASE)} ${at(ox, oy, 1)}` };
    });
}

/**
 * Скруглённый блок, у которого соседи отъедают куски.
 * @param br    { w, h } вырез в правом нижнем углу вместе с зазором
 * @param tr    { w, h } вырез в правом верхнем углу вместе с зазором
 * @param notch { x, y, r } круглая выемка на левом краю
 */
export function blockPath(width, height, radius, { br, tr, notch } = {}) {
    const open = cut => cut && cut.w > 2 && cut.h > 2;
    const points = [[0, 0, radius]];
    if (open(tr)) {
        const r = Math.min(radius, tr.h * 0.8);
        points.push([width - tr.w, 0, r], [width - tr.w, tr.h, r], [width, tr.h, radius]);
    } else {
        points.push([width, 0, radius]);
    }
    if (open(br)) {
        const r = Math.min(radius, br.w / 2, br.h / 2); // пока вырез растёт, углы растут вместе с ним
        points.push([width, height - br.h, r], [width - br.w, height - br.h, r], [width - br.w, height, r]);
    } else {
        points.push([width, height, radius]);
    }
    points.push([0, height, radius]);

    const c = corners(points);
    let path = `M${c[0].start}${c[0].curve}`;
    for (const corner of c.slice(1)) path += `L${corner.start}${corner.curve}`;
    if (notch) {
        // Две выпуклые галтели и вогнутая дуга между ними, снизу вверх по левому краю
        const { x, y, r } = notch;
        const f = 20;
        const reach = Math.sqrt((r + f) ** 2 - (f - x) ** 2);
        const tx = x + (r * (f - x)) / (r + f);
        const ty = (r * reach) / (r + f);
        path += `L0 ${(y + reach).toFixed(2)}A${f} ${f} 0 0 1 ${tx.toFixed(2)} ${(y + ty).toFixed(2)}` +
            `A${r.toFixed(2)} ${r.toFixed(2)} 0 ${f < x ? 1 : 0} 0 ${tx.toFixed(2)} ${(y - ty).toFixed(2)}` +
            `A${f} ${f} 0 0 1 0 ${(y - reach).toFixed(2)}`;
    }
    return `${path}Z`;
}

/** Пружина. Возвращает true, пока движется. */
export class Spring {
    constructor(value, stiffness = 190, damping = 20) {
        Object.assign(this, { value, target: value, velocity: 0, stiffness, damping });
    }

    step(dt) {
        const force = (this.target - this.value) * this.stiffness - this.velocity * this.damping;
        this.velocity += force * dt;
        this.value += this.velocity * dt;
        if (Math.abs(this.target - this.value) < 0.05 && Math.abs(this.velocity) < 0.5) {
            this.value = this.target;
            this.velocity = 0;
            return false;
        }
        return true;
    }
}

/** Общий цикл кадров: крутится, только пока кому-то есть что анимировать. */
const active = new Set();
let running = false;
let last = 0;

function frame(now) {
    if (now - last < 11) return void requestAnimationFrame(frame); // на 144 Гц хватает каждого второго кадра
    const dt = Math.min((now - last) / 1000, 0.032);
    last = now;
    for (const job of active) if (!job(dt, now)) active.delete(job);
    if (active.size) requestAnimationFrame(frame);
    else running = false;
}

export function animate(job) {
    active.add(job);
    if (running) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(frame);
}
