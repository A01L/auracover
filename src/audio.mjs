/**
 * Разбор звука: 24 полосы эквалайзера, удары, темп и характер музыки.
 * Работает на странице захвата, поэтому без зависимостей и без обращений к Node.
 */
const SIZE = 2048;          // окно, 43 мс при 48 кГц
const TONE_SIZE = 8192;     // для нот нужна точность 6 Гц, это окно 170 мс
const TONE_EVERY = 8;       // и считать его достаточно 12 раз в секунду
const HOP = 512;            // шаг, 11 мс: с такой точностью видны удары
export const BANDS = 24;
const TEMPO_SECONDS = 8;
const MIN_BPM = 62, MAX_BPM = 186;
const SILENCE = 1e-4;       // тише этого играть нечему (-80 дБ)

const clamp = (v, lo = 0, hi = 1) => Math.min(Math.max(v, lo), hi);

/** Быстрое преобразование Фурье на месте, размер — степень двойки */
class Fft {
    constructor(size) {
        this.size = size;
        this.cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
        this.sin = Float32Array.from({ length: size / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / size));
        const bits = Math.log2(size);
        this.order = Uint16Array.from({ length: size }, (_, i) => {
            let r = 0;
            for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
            return r;
        });
        this.re = new Float32Array(size);
        this.im = new Float32Array(size);
    }

    /** Амплитуды половины спектра */
    run(input, out) {
        const { size, re, im, cos, sin, order } = this;
        for (let i = 0; i < size; i++) {
            re[i] = input[order[i]];
            im[i] = 0;
        }
        for (let half = 1; half < size; half *= 2) {
            const stride = size / (half * 2);
            for (let start = 0; start < size; start += half * 2) {
                for (let k = 0; k < half; k++) {
                    const [c, s] = [cos[k * stride], sin[k * stride]];
                    const a = start + k, b = a + half;
                    const tr = re[b] * c + im[b] * s;
                    const ti = im[b] * c - re[b] * s;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
        }
        for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i], im[i]) * (4 / size);
    }
}

/** Находит резкие всплески в потоке значений: порог сам подстраивается под музыку. */
class Peaks {
    #recent = [];
    #last = 0;
    #before = 0;
    #since = 999;

    constructor(rate, gap, over) {
        this.over = over; // во сколько раз удар должен быть выше обычного шума
        this.length = Math.round(rate * 1.2);
        this.gap = Math.round(rate * gap);
    }

    /** Возвращает силу удара 0..1 или 0 */
    push(value) {
        const list = this.#recent;
        const sorted = [...list].sort((a, b) => a - b);
        const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
        const high = sorted[Math.floor(sorted.length * 0.92)] ?? 0;
        const threshold = Math.max(middle * this.over, middle + (high - middle) * 0.55, 0.02);
        this.#since++;
        // Вершина — предыдущее значение, если оно выше соседей
        const top = this.#last > this.#before && this.#last >= value && this.#last > threshold && this.#since > this.gap;
        const strength = top ? clamp((this.#last - threshold) / (Math.max(high, 0.05) * 1.2) + 0.45) : 0;
        if (top) this.#since = 0;
        this.#before = this.#last;
        this.#last = value;
        list.push(value);
        if (list.length > this.length) list.shift();
        return strength;
    }
}

export class AudioAnalyzer {
    #ring = new Float32Array(TONE_SIZE);
    #filled = 0;
    #frame = new Float32Array(SIZE);
    #spectrum = new Float32Array(SIZE / 2);
    #previous = new Float32Array(SIZE / 2);
    #fft = new Fft(SIZE);
    #window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
    #peaks = new Float32Array(BANDS).fill(0.02);
    #onsets = [];         // огибающая ударов за последние секунды
    #slow = null;         // сглаженные признаки, по ним судим о характере
    #tempo = { bpm: 0, sure: 0 };
    #hops = 0;
    #quiet = 0;
    #heard = 0;           // сколько шагов музыка играет без перерыва
    #loud = 0;
    #hits = [];
    #tones = [];          // где в спектре были чистые тона в прошлые разы
    #tonal = 0;
    #toneFft = new Fft(TONE_SIZE);
    #toneFrame = new Float32Array(TONE_SIZE);
    #toneSpectrum = new Float32Array(2600);
    #calm = { bass: 0, rest: 0 };
    #jumped = 0;

    constructor(sampleRate) {
        this.rate = sampleRate / HOP;
        const bin = hz => (hz * SIZE) / sampleRate;
        this.edges = Array.from({ length: BANDS + 1 }, (_, i) => bin(40 * (14000 / 40) ** (i / BANDS)));
        this.bass = [Math.max(1, Math.round(bin(35))), Math.round(bin(150))];
        this.binHz = sampleRate / SIZE;
        const toneBin = hz => Math.round((hz * TONE_SIZE) / sampleRate);
        this.toneRange = [toneBin(60), toneBin(2800)];
        this.kick = new Peaks(this.rate, 0.17, 2.6);
        this.any = new Peaks(this.rate, 0.1, 1.6);
    }

    /**
     * @param {Float32Array} samples  моно
     * @returns {object[]}  по одному разбору на каждые 11 мс звука
     */
    push(samples) {
        const out = [];
        let from = 0;
        while (from < samples.length) {
            const take = Math.min(HOP - this.#filled, samples.length - from);
            this.#ring.copyWithin(0, take);
            this.#ring.set(samples.subarray(from, from + take), TONE_SIZE - take);
            this.#filled += take;
            from += take;
            if (this.#filled === HOP) {
                this.#filled = 0;
                out.push(this.#analyze());
            }
        }
        return out;
    }

    #analyze() {
        let power = 0;
        for (let i = 0; i < SIZE; i++) {
            const sample = this.#ring[TONE_SIZE - SIZE + i]; // самые свежие 43 мс
            this.#frame[i] = sample * this.#window[i];
            if (i >= SIZE - HOP * 2) power += sample ** 2;
        }
        const rms = Math.sqrt(power / (HOP * 2));
        const spectrum = this.#spectrum;
        this.#fft.run(this.#frame, spectrum);

        // Насколько спектр вырос с прошлого шага. Логарифм уравнивает тихую и громкую запись.
        this.#loud = Math.max(rms, this.#loud * 0.9995, SILENCE);
        const gain = 60 / (this.#loud * 20);
        let kick = 0, rise = 0, sum = 0, weighted = 0, logs = 0, high = 0;
        for (let i = 1; i < spectrum.length; i++) {
            const now = Math.log1p(spectrum[i] * gain * 20);
            const up = now - this.#previous[i];
            this.#previous[i] = now;
            if (up > 0) {
                rise += up;
                if (i >= this.bass[0] && i <= this.bass[1]) kick += up;
            }
            const e = spectrum[i] ** 2;
            sum += e;
            weighted += spectrum[i] * i;
            high += spectrum[i];
            logs += Math.log(e + 1e-14);
        }
        kick /= this.bass[1] - this.bass[0] + 1;
        rise /= spectrum.length;

        const silent = rms < SILENCE * 3;
        this.#quiet = silent ? this.#quiet + 1 : 0;
        if (this.#quiet > this.rate) this.#forget();
        else this.#heard++;
        // Шум и ровный гул тоже «дышат». Удар — это когда энергии стало заметно больше, чем только что.
        let bassPower = 0;
        for (let i = this.bass[0]; i <= this.bass[1]; i++) bassPower += spectrum[i] ** 2;
        const jump = (power, key) => {
            const ratio = power / (this.#calm[key] + 1e-12);
            this.#calm[key] += (power > this.#calm[key] ? 0.12 : 0.2) * (power - this.#calm[key]);
            return ratio;
        };
        const jumped = jump(bassPower, "bass") > 1.6 && bassPower > this.#loud ** 2 * 0.06;
        this.#jumped = jumped ? 3 : this.#jumped - 1; // вершина видна чуть позже самого скачка
        const kicked = this.#jumped > 0;
        const stirred = jump(sum - bassPower, "rest") > 1.25 || kicked;
        const kickHit = this.kick.push(silent ? 0 : kick);
        const anyHit = this.any.push(silent ? 0 : rise);
        const beat = kicked && kickHit;
        const hit = stirred && anyHit;

        // Полосы: каждая меряется своей недавней вершиной, поэтому видна и тихая музыка
        const bands = new Array(BANDS);
        for (let b = 0; b < BANDS; b++) {
            const lo = Math.max(1, Math.floor(this.edges[b]));
            const hi = Math.max(lo + 1, Math.ceil(this.edges[b + 1]));
            let top = 0;
            for (let i = lo; i < hi && i < spectrum.length; i++) top = Math.max(top, spectrum[i]);
            this.#peaks[b] = Math.max(top, this.#peaks[b] * 0.9985, this.#loud * 0.02, SILENCE);
            bands[b] = silent ? 0 : clamp(top / this.#peaks[b]) ** 0.8;
        }

        this.#hops++;
        this.#onsets.push(rise + kick * 0.6);
        if (this.#onsets.length > this.rate * TEMPO_SECONDS) this.#onsets.shift();
        if (hit) this.#hits.push(this.#hops);
        while (this.#hits.length && this.#hops - this.#hits[0] > this.rate * 6) this.#hits.shift();
        if (this.#hops % Math.round(this.rate) === 0 && !silent) this.#findTempo();

        if (this.#hops % TONE_EVERY === 0) this.#tonal = silent ? 0 : this.#heldTones();
        if (this.#heard > 12) { // первый всплеск из тишины о песне ничего не говорит
            const n = spectrum.length - 1;
            this.#smooth({
                bass: clamp(bassPower / (sum + 1e-12)),
                bright: high ? (weighted / high) * this.binHz : 0,
                noise: Math.exp(logs / n) / (sum / n + 1e-14),    // 0 чистый тон, 1 шум и перегруз
                punch: Math.max(kick, rise),
                tonal: this.#tonal,
                present: rms > this.#loud * 0.06 ? 1 : 0,
            });
        }
        return {
            bands, beat: beat || 0, hit: hit || 0,
            energy: silent ? 0 : clamp((rms / this.#loud) * 1.25),
            silent: this.#quiet > this.rate * 1.5,
        };
    }

    /**
     * Какая доля чистых тонов звучит уже четверть секунды подряд. Ноты держатся,
     * а голос скользит, выстрелы и щелчки тонов почти не имеют. Так музыка отличается от остального.
     */
    #heldTones() {
        for (let i = 0; i < TONE_SIZE; i++) {
            this.#toneFrame[i] = this.#ring[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / TONE_SIZE));
        }
        const spectrum = this.#toneSpectrum;
        this.#toneFft.run(this.#toneFrame, spectrum);
        const [from, to] = this.toneRange;
        let top = 0;
        for (let i = from; i < to; i++) top = Math.max(top, spectrum[i]);
        const tones = [];
        for (let i = from; i < to; i++) {
            const v = spectrum[i];
            if (v < top * 0.05 || v < spectrum[i - 1] || v <= spectrum[i + 1]) continue;
            // Тон — узкий пик: в пяти шагах от него уже почти тихо
            if (v > 3.2 * Math.max(Math.min(spectrum[i - 5], spectrum[i - 4]), Math.min(spectrum[i + 4], spectrum[i + 5]))) tones.push([i, v]);
        }
        this.#tones.push(new Set(tones.map(([i]) => i)));
        if (this.#tones.length < 4) return 0;
        const before = this.#tones.shift(); // четверть секунды назад
        let held = 0, all = 0;
        for (const [i, v] of tones) {
            all += v;
            if (before.has(i) || before.has(i - 1) || before.has(i + 1)) held += v;
        }
        return all ? held / all : 0;
    }

    /** Музыка кончилась: следующую песню слушаем с чистого листа. */
    #forget() {
        this.#heard = 0;
        this.#slow = null;
        this.#onsets.length = this.#hits.length = 0;
        this.#tempo = { bpm: 0, sure: 0 };
    }

    #smooth(values) {
        this.#slow ??= { ...values };
        const k = 1 / Math.min(this.#heard, this.rate * 3.5); // сначала честное среднее, потом скользящее
        for (const [key, value] of Object.entries(values)) this.#slow[key] += k * (value - this.#slow[key]);
    }

    /** Темп: на каком сдвиге удары лучше всего совпадают сами с собой. */
    #findTempo() {
        const list = this.#onsets;
        if (list.length < this.rate * 2.8) return;
        const mean = list.reduce((a, b) => a + b, 0) / list.length;
        const x = list.map(v => Math.max(v - mean, 0));
        const at = lag => {
            let s = 0;
            for (let i = lag; i < x.length; i++) s += x[i] * x[i - lag];
            return s / (x.length - lag);
        };
        const zero = at(0) || 1;
        let best = { score: 0 };
        for (let lag = Math.floor((60 * this.rate) / MAX_BPM); lag <= (60 * this.rate) / MIN_BPM; lag++) {
            const bpm = (60 * this.rate) / lag;
            const raw = Math.max(at(lag), 0.9 * at(lag - 1), 0.9 * at(lag + 1)) + 0.5 * at(lag * 2);
            const score = raw * Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.75) ** 2);
            if (score > best.score) best = { score, bpm, lag, sure: clamp(at(lag) / zero) };
        }
        if (!best.lag) return;
        // Между шагами сетки темп уточняем параболой
        const [a, b, c] = [at(best.lag - 1), at(best.lag), at(best.lag + 1)];
        const shift = a + c - 2 * b ? clamp((0.5 * (a - c)) / (a + c - 2 * b), -0.5, 0.5) : 0;
        const bpm = (60 * this.rate) / (best.lag + shift);
        const near = Math.abs(bpm - this.#tempo.bpm) < 6;
        this.#tempo = { bpm: near ? this.#tempo.bpm * 0.6 + bpm * 0.4 : bpm, sure: this.#tempo.sure ? this.#tempo.sure * 0.5 + best.sure * 0.5 : best.sure * 0.8 };
    }

    /**
     * Насколько это похоже на музыку, 0..1. Два пути: держатся ноты или есть ровный ритм без пауз.
     * Речь, шаги, выстрелы и щелчки мыши не проходят ни по одному.
     */
    #musical(tonal, present) {
        const melody = clamp((tonal - 0.32) / 0.25);
        const hits = this.#hits.length / clamp(this.#heard / this.rate, 1, 6);
        const rhythm = clamp((this.#tempo.sure - 0.28) / 0.18) * clamp((present - 0.55) / 0.25) * clamp(hits / 1.5);
        return Math.max(melody, rhythm) * clamp(present / 0.7);
    }

    /** Признаки, по которым выбирается настроение. */
    get character() {
        const { bass = 0, bright = 0, noise = 0, punch = 0, tonal = 0, present = 0 } = this.#slow ?? {};
        return {
            bpm: Math.round(this.#tempo.bpm), sure: this.#tempo.sure,
            hits: this.#hits.length / clamp(this.#heard / this.rate, 1, 6), bass, bright, noise, punch, musical: this.#musical(tonal, present),
        };
    }
}
