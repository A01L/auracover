"""Готовые картинки программы из рендеров Blender: python export.py <папка ui>"""
import sys, pathlib, cv2, numpy as np
from PIL import Image
UI = pathlib.Path(sys.argv[1]); OUT = pathlib.Path(__file__).parent / "out"; A = UI / "assets"; A.mkdir(parents=True, exist_ok=True)
def load(name):
    a = cv2.imread(str(OUT / f"{name}.png"), cv2.IMREAD_UNCHANGED).astype(np.float32) / 65535
    return np.dstack([a[..., 2::-1], a[..., 3]])
def save(name, a, q=90, size=None):
    im = Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8), "RGBA" if a.shape[2] == 4 else "RGB")
    if size: im = im.resize((size, size), Image.LANCZOS)
    im.save(A / f"{name}.webp", quality=q, method=6, alpha_quality=95); print(name, im.size, (A / f"{name}.webp").stat().st_size)
def gray(m): return np.dstack([m, m, m])
def dither(a): return a + (np.random.default_rng(1).random(a.shape[:2])[..., None] - .5) / 200   # без полос на плавных тенях
save("amb", dither(load("room_amb")[..., :3]), 95); save("light", dither(load("room_light")[..., :3] ** 1.25), 95)
b = load("lamp_body"); b[..., :3] *= .42; save("body", b)
g = load("lamp_glow"); g = g[..., :3] * g[..., 3:]; m = np.clip(g.max(2), 0, 1)
save("glow", g, 92); save("core", gray(np.clip(m - .75, 0, 1) * .42), 90)
save("shade", np.dstack([g * 0, np.clip(m, 0, 1) * .6]), 90)
for n, s in (("knob", 512), ("button", 320), ("caph", 192), ("cap", 192)): save(n, load(n), 92, s)
def rim(n, s):
    a = load(n); l = np.clip(a[..., :3].max(2) * a[..., 3], 0, 1); save(n, np.dstack([a[..., :3] * 0 + 1, l]), 90, s)
for n, s in (("desk", 640), ("puck", 240)): save(n, load(n), 90, s)
save("floor", load("floor")[..., :3], 82, 1000)
rim("puck_glow", 240); rim("knob_rim", 512); rim("button_rim", 320)
icon = Image.fromarray((np.clip(load("icon"), 0, 1) * 255 + .5).astype(np.uint8), "RGBA")
box = icon.getbbox(); icon = icon.crop(box); n = max(icon.size); sq = Image.new("RGBA", (n, n)); sq.paste(icon, ((n - icon.width) // 2, (n - icon.height) // 2))
# Тонкая грань по краю плитки и мягкий свет сверху, чтобы иконка читалась на тёмной панели задач
a = np.asarray(sq).astype(np.float32) / 255; h = a.shape[0]
def tile(rim):
    k = 2 * rim + 1; inner = cv2.GaussianBlur(cv2.erode(a[..., 3], cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))), (0, 0), max(rim / 5, .6))
    y = np.linspace(0, 1, h)[:, None]; edge = np.clip(a[..., 3] - inner, 0, 1) * (.50 - .22 * y); top = np.clip(1 - y / .55, 0, 1) ** 1.3 * .11 * (a[..., :3].max(2) < .2)
    out = a.copy(); out[..., :3] = np.clip(a[..., :3] + (edge + cv2.GaussianBlur(top.astype(np.float32), (0, 0), 6))[..., None], 0, 1); return Image.fromarray((out * 255 + .5).astype(np.uint8), "RGBA")
b = UI.parent / "build"; big = tile(7)
sizes = {k: (tile(max(7, round(h / k * .55))) if k < 64 else big).resize((k, k), Image.LANCZOS) for k in (16, 20, 24, 32, 40, 48, 64, 128, 256)}
sizes[256].save(b / "icon.ico", sizes=[(k, k) for k in sizes], append_images=[im for k, im in sizes.items() if k != 256])
big.resize((512, 512), Image.LANCZOS).save(b / "icon.png"); big.resize((128, 128), Image.LANCZOS).save(UI / "icon.png")
# В трее 16 точек: оставляем одну сферу
r = round(h * .3205); c = h // 2; ball = np.asarray(sq.crop((c - r, c - r, c + r, c + r))).copy(); m = np.zeros(ball.shape[:2], np.uint8); cv2.circle(m, (r, r), r - 2, 255, -1, cv2.LINE_AA); ball[..., 3] = m
ball[..., :3] = np.maximum(ball[..., :3], 58)
Image.fromarray(ball, "RGBA").resize((32, 32), Image.LANCZOS).save(UI / "tray.png")
