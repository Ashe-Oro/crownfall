# OWNER: assets
"""Procedural painterly placeholders for pack.py (PAL31 palette, light from the top-left).
Everything returns numpy RGBA uint8 arrays. Deterministic (seeded)."""
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

PAL = {
    'cream': '#F2DBAD', 'sand': '#DCC7A4', 'grey': '#9F9991', 'dark': '#544C44', 'straw': '#DAB268',
    'tan': '#C9A57E', 'ochre': '#C09345', 'clay': '#BE8762', 'wood': '#B2773B', 'wood2': '#A16A3E',
    'rust': '#9D5435', 'umber': '#795936', 'bark': '#60402D', 'lime': '#ACAC5B', 'olive': '#90934D',
    'moss': '#797B35', 'green': '#687847', 'pine': '#53613B', 'deep': '#43543B', 'night': '#293924',
    'team': '#2C5CB4', 'team_d': '#2E4778', 'team_l': '#4F73B2',
}


def rgb(name):
    h = PAL.get(name, name).lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def smooth_noise(h, w, cell, seed, lo=-1.0, hi=1.0):
    rs = np.random.RandomState(seed)
    small = rs.uniform(0, 255, (max(2, h // cell + 2), max(2, w // cell + 2))).astype(np.uint8)
    im = Image.fromarray(small, 'L').resize((w, h), Image.BICUBIC)
    return lo + (hi - lo) * (np.asarray(im, np.float32) / 255.0)


def soften_alpha(a):
    a = a.copy()
    a[a[..., 3] < 20] = 0
    return a


def shadow_of(a, blur, color, opacity):
    pad = 2 * blur
    h, w = a.shape[:2]
    al = np.zeros((h + 2 * pad, w + 2 * pad), np.uint8)
    al[pad:pad + h, pad:pad + w] = a[..., 3]
    al = np.asarray(Image.fromarray(al, 'L').filter(ImageFilter.GaussianBlur(blur)), np.float32) * opacity
    out = np.zeros(al.shape + (4,), np.uint8)
    out[..., :3] = color
    out[..., 3] = np.clip(al, 0, 255).astype(np.uint8)
    return out


def paper(W, H, seed=11):
    base = np.array(rgb('#ECE2CB'), np.float32)
    n1 = smooth_noise(H, W, 180, seed)[..., None] * 7.0
    n2 = smooth_noise(H, W, 24, seed + 1)[..., None] * 3.0
    grain = np.random.RandomState(seed + 2).normal(0, 1.6, (H, W, 1))
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float32)
    v = ((xs / W - 0.5) ** 2 + (ys / H - 0.5) ** 2)[..., None] * -34.0
    tint = np.array([1.0, 0.96, 0.86], np.float32)
    img = base + (n1 + n2 + grain + v) * tint
    out = np.zeros((H, W, 4), np.uint8)
    out[..., :3] = np.clip(img, 0, 255).astype(np.uint8)
    out[..., 3] = 255
    return out


def _diamond_alpha(w, h, seed, soft=0.16, wobble=0.07):
    """soft irregular diamond alpha (0..1) filling a w x h box."""
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.abs(xs - (w - 1) / 2.0) / (w / 2.0) + np.abs(ys - (h - 1) / 2.0) / (h / 2.0)
    d = d + smooth_noise(h, w, 9, seed) * wobble
    return np.clip((1.0 - wobble - d) / soft, 0, 1)


def ground_patch(size, seed=0, color='tan', color2='clay', opacity=0.9):
    """trodden-earth diamond covering a size x size footprint (size*64 x size*32)."""
    w, h = size * 64, size * 32
    al = _diamond_alpha(w, h, 100 + seed)
    c1, c2 = np.array(rgb(color), np.float32), np.array(rgb(color2), np.float32)
    t = np.clip(0.5 + smooth_noise(h, w, 14, 200 + seed) * 0.6 + smooth_noise(h, w, 4, 300 + seed) * 0.25, 0, 1)
    img = c1 + (c2 - c1) * t[..., None]
    img += smooth_noise(h, w, 2, 400 + seed)[..., None] * 5
    out = np.zeros((h, w, 4), np.uint8)
    out[..., :3] = np.clip(img, 0, 255).astype(np.uint8)
    out[..., 3] = np.clip(al * 255 * opacity, 0, 255).astype(np.uint8)
    return out


def flat_tile(color, seed=0):
    w, h = 64, 32
    c = np.array(color, np.float32)
    img = c + smooth_noise(h, w, 6, seed)[..., None] * 9 + smooth_noise(h, w, 2, seed + 50)[..., None] * 4
    out = np.zeros((h, w, 4), np.uint8)
    out[..., :3] = np.clip(img, 0, 255).astype(np.uint8)
    out[..., 3] = 255
    return out


class Iso:
    """tiny supersampled iso painter: local tile coords (x right-down, y left-down), z in px up."""
    SS = 4

    def __init__(self, w, h, cx, cy):
        self.w, self.h, self.cx, self.cy = w, h, cx, cy
        self.im = Image.new('RGBA', (w * self.SS, h * self.SS), (0, 0, 0, 0))
        self.dr = ImageDraw.Draw(self.im)

    def pt(self, x, y, z=0.0):
        return ((self.cx + (x - y) * 32.0) * self.SS, (self.cy + (x + y) * 16.0 - z) * self.SS)

    def poly(self, pts, color, outline=None):
        p = [self.pt(*q) for q in pts]
        self.dr.polygon(p, fill=rgb(color) + (255,))
        if outline:
            self.dr.line(p + [p[0]], fill=rgb(outline) + (255,), width=self.SS)

    def line(self, a, b, color, width=1.0):
        self.dr.line([self.pt(*a), self.pt(*b)], fill=rgb(color) + (255,), width=max(1, int(width * self.SS)))

    def strokes(self, quad, color, n, seed, length=0.5, width=0.6, alpha=110):
        """short hatch strokes inside a quad (p0..p3), running from the p0-p1 edge towards p3-p2."""
        rs = np.random.RandomState(seed)
        lay = Image.new('RGBA', self.im.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        p = [np.array(self.pt(*q)) for q in quad]
        for _ in range(n):
            u, v = rs.rand(), rs.rand() * (1 - length)
            a = (p[0] + (p[1] - p[0]) * u)
            b = (p[3] + (p[2] - p[3]) * u)
            s, e = a + (b - a) * v, a + (b - a) * (v + length * (0.5 + rs.rand() * 0.5))
            d.line([tuple(s), tuple(e)], fill=rgb(color) + (alpha,), width=max(1, int(width * self.SS)))
        self.im.alpha_composite(lay)
        self.dr = ImageDraw.Draw(self.im)

    def result(self, seed=0):
        im = self.im.filter(ImageFilter.GaussianBlur(0.6 * self.SS / 4.0))
        a = np.array(im.resize((self.w, self.h), Image.LANCZOS))
        n = 1.0 + smooth_noise(self.h, self.w, 5, seed)[..., None] * 0.07 + smooth_noise(self.h, self.w, 2, seed + 9)[..., None] * 0.04
        a[..., :3] = np.clip(a[..., :3].astype(np.float32) * n, 0, 255).astype(np.uint8)
        return soften_alpha(a)


def _over(dst, src, x, y):
    d = Image.fromarray(dst, 'RGBA')
    s = Image.fromarray(src, 'RGBA')
    layer = Image.new('RGBA', d.size, (0, 0, 0, 0))
    layer.paste(s, (int(round(x)), int(round(y))))
    return np.array(Image.alpha_composite(d, layer))


def _scaled(a, s):
    im = Image.fromarray(a, 'RGBA')
    return np.array(im.resize((max(1, int(round(a.shape[1] * s))), max(1, int(round(a.shape[0] * s)))), Image.LANCZOS))


def camp(kind, res_imgs, ui_imgs):
    """lean-to work shed with a cobalt cloth + pennant; canvas 132 x 118, footprint centre at (66, 84)
    (i.e. (w/2, h-34)). Props are real sprites (logs / ore) composited in front."""
    W, H = 132, 118
    cx, cy = W / 2.0, H - 34.0
    seed = {'lumbercamp': 1, 'minecamp': 2, 'mill': 3}.get(kind, 4)
    canvas = np.zeros((H, W, 4), np.uint8)
    g = ground_patch(2, seed=seed + 20, opacity=0.82)
    canvas = _over(canvas, g, 2, H - 66)
    iso = Iso(W, H, cx, cy)
    x0, x1, y0, y1 = -0.82, 0.12, -0.80, -0.02
    ym = (y0 + y1) / 2.0
    hw, hr = 17.0, 15.0
    stone = kind == 'minecamp'
    wall_l, wall_r = ('sand', 'grey') if stone else ('wood', 'umber')
    # back roof slope
    iso.poly([(x0 - .06, ym, hw + hr), (x1 + .06, ym, hw + hr), (x1 + .06, y0 - .1, hw - 3), (x0 - .06, y0 - .1, hw - 3)], 'ochre')
    # SE gable wall (shadow side) and SW long wall (lit side)
    iso.poly([(x1, y0, 0), (x1, y1, 0), (x1, y1, hw), (x1, ym, hw + hr), (x1, y0, hw)], wall_r)
    iso.poly([(x0, y1, 0), (x1, y1, 0), (x1, y1, hw), (x0, y1, hw)], wall_l)
    # open bay + posts on the long wall
    iso.poly([(x0 + .14, y1, 0), (x1 - .30, y1, 0), (x1 - .30, y1, hw - 4), (x0 + .14, y1, hw - 4)], 'bark')
    for px in (x0 + .02, x0 + .14, x1 - .30, x1 - .02):
        iso.line((px, y1, 0), (px, y1, hw), 'umber' if not stone else 'dark', 0.9)
    if stone:
        iso.strokes([(x1, y0, hw), (x1, y1, hw), (x1, y1, 0), (x1, y0, 0)], 'dark', 26, seed + 1, 0.12, 0.5, 90)
    else:
        for k in range(1, 7):
            yy = y0 + (y1 - y0) * k / 7.0
            iso.line((x1, yy, 0), (x1, yy, hw + hr * (1 - abs(yy - ym) / (ym - y0)) - 1), 'bark', 0.35)
    # cobalt cloth on the gable
    ya, yb = ym - 0.13, ym + 0.13
    iso.poly([(x1 + .01, ya, hw + 5), (x1 + .01, yb, hw + 5), (x1 + .01, yb, 5), (x1 + .01, ym, 8), (x1 + .01, ya, 5)], 'team')
    iso.line((x1 + .01, ya, hw + 5), (x1 + .01, ya, 5), 'team_d', 0.5)
    iso.line((x1 + .01, ya, hw + 5.5), (x1 + .01, yb, hw + 5.5), 'bark', 0.7)
    # front roof slope (thatch), with overhang
    roof = [(x0 - .08, ym, hw + hr), (x1 + .08, ym, hw + hr), (x1 + .08, y1 + .14, hw - 4), (x0 - .08, y1 + .14, hw - 4)]
    iso.poly(roof, 'straw')
    iso.strokes(roof, 'ochre', 90, seed + 2, 0.45, 0.55, 150)
    iso.strokes(roof, 'cream', 40, seed + 3, 0.3, 0.45, 120)
    iso.strokes(roof, 'wood2', 30, seed + 4, 0.25, 0.45, 110)
    iso.line(roof[0], roof[1], 'wood2', 0.9)
    iso.line(roof[3], roof[2], 'umber', 0.8)
    # pennant pole at the east corner
    bx, by = 0.86, -0.62
    iso.line((bx, by, 0), (bx, by, 44), 'bark', 0.9)
    iso.poly([(bx, by, 43), (bx + .34, by - .1, 39), (bx, by, 33)], 'team')
    iso.poly([(bx, by, 37), (bx + .2, by - .06, 36.5), (bx, by, 33)], 'team_d')
    canvas = _over(canvas, iso.result(seed), 0, 0)

    def prop(img, s, x, y):
        nonlocal canvas
        if img is None:
            return
        a = _scaled(img, s)
        sx, sy = cx + (x - y) * 32.0, cy + (x + y) * 16.0
        canvas = _over(canvas, shadow_small(a), sx - a.shape[1] / 2.0 - 4 + 2, sy - a.shape[0] * 0.8 - 4 + 3)
        canvas = _over(canvas, a, sx - a.shape[1] / 2.0, sy - a.shape[0] * 0.8)

    if kind == 'lumbercamp':
        prop(ui_imgs.get('wood'), 0.62, -0.38, 0.52)
        prop(ui_imgs.get('wood'), 0.78, 0.42, 0.48)
        prop(ui_imgs.get('wood'), 0.5, 0.62, -0.12)
    elif kind == 'minecamp':
        prop(res_imgs.get('stone'), 0.46, -0.40, 0.50)
        prop(res_imgs.get('gold'), 0.50, 0.44, 0.44)
        prop(ui_imgs.get('stone'), 0.5, 0.64, -0.14)
    else:
        prop(ui_imgs.get('food'), 0.6, 0.4, 0.45)
    return soften_alpha(canvas)


def shadow_small(a):
    return shadow_of(a, 2, rgb('bark'), 0.35)


def farm(seed=5):
    """furrowed 2x2 field diamond, 128 x 64."""
    w, h = 128, 64
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    u = ((xs - 63.5) / 32.0 + (ys - 31.5) / 16.0) / 2.0   # tile x
    v = ((ys - 31.5) / 16.0 - (xs - 63.5) / 32.0) / 2.0   # tile y
    stripe = 0.5 + 0.5 * np.sin(v * np.pi * 2 * 5.0)
    c1, c2 = np.array(rgb('umber'), np.float32), np.array(rgb('wood2'), np.float32)
    img = c1 + (c2 - c1) * stripe[..., None]
    img += smooth_noise(h, w, 5, seed)[..., None] * 9
    sprout = (stripe > 0.86) & (np.sin(u * np.pi * 2 * 6.0) > 0.8)
    img[sprout] = rgb('olive')
    al = _diamond_alpha(w, h, seed, soft=0.08, wobble=0.03)
    out = np.zeros((h, w, 4), np.uint8)
    out[..., :3] = np.clip(img, 0, 255).astype(np.uint8)
    out[..., 3] = (al * 255).astype(np.uint8)
    return out


def foundation(size, seed=0):
    """fallback when no stage art exists: dirt diamond with corner stakes and a plank pile."""
    w, h = size * 64, size * 32 + 14
    canvas = np.zeros((h, w, 4), np.uint8)
    canvas = _over(canvas, ground_patch(size, seed=seed), 0, 14)
    iso = Iso(w, h, w / 2.0, 14 + size * 16.0)
    k = size / 2.0 * 0.86
    for (x, y) in [(-k, -k), (k, -k), (k, k), (-k, k)]:
        iso.line((x, y, 0), (x, y, 9), 'bark', 1.0)
    pts = [(-k, -k, 7), (k, -k, 7), (k, k, 7), (-k, k, 7)]
    for i in range(4):
        iso.line(pts[i], pts[(i + 1) % 4], 'cream', 0.4)
    for i in range(3):
        iso.poly([(-.3, -.1 + i * .12, 0), (.3, -.1 + i * .12, 0), (.3, i * .12, 0), (-.3, i * .12, 0)], ['wood', 'wood2', 'straw'][i])
    return _over(canvas, iso.result(seed + 3), 0, 0)


def rubble(size, seed=0):
    w, h = size * 64, size * 32 + 10
    canvas = np.zeros((h, w, 4), np.uint8)
    canvas = _over(canvas, ground_patch(size, seed=seed + 7, color='clay', color2='umber', opacity=0.8), 0, 10)
    rs = np.random.RandomState(seed + size)
    iso = Iso(w, h, w / 2.0, 10 + size * 16.0)
    k = size / 2.0 * 0.8
    for _ in range(10 * size * size):
        x, y = rs.uniform(-k, k), rs.uniform(-k, k)
        if abs(x) + abs(y) > k * 1.6:
            continue
        s = rs.uniform(0.05, 0.13)
        col = ['grey', 'sand', 'umber', 'dark', 'tan', 'wood2'][rs.randint(6)]
        z = rs.uniform(2, 6)
        iso.poly([(x - s, y - s, z), (x + s, y - s, z), (x + s, y + s, 0), (x - s, y + s, 0)], col)
    return _over(canvas, iso.result(seed + 5), 0, 0)
