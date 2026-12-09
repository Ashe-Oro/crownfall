#!/usr/bin/env python3
# OWNER: assets
"""Merefold asset packer.

    python3 tools/pack-assets/pack.py [--src /workspace/pixellab-burn/rts] [--out public/assets] [--debug DIR]

Reads the art folder READ-ONLY (manifest.json + images; never executes anything from it, never
touches b0/) and writes  <out>/<atlas>.png, <out>/index.json, <out>/ui/**.png and <out>/../poster.png.

Source resolution per needed image (automatic, so a re-run picks up prod/out when it re-appears):
  1. the path named in manifest.json, if the file exists (this covers everything in the current art folder)
  2. for a missing prod/out/ path: the same relative path under prod/sprites/, then prod/out-orig/ (for
     unit+siege stills out-orig holds the REJECTED pre-fix originals, so there it is only the last resort)
  3. codex-fix/p2/<id>__all8*/frames (repaired 8-direction siege stills)
  4. crops from the labelled contact sheets in prod/sheets (*.png stills, *-walks.gif / *-attacks.gif clips)
  5. a documented fallback (still instead of clip, neighbouring direction, painted placeholder)
Needs Python 3, Pillow and numpy.
"""
import argparse
import glob
import hashlib
import json
import os
import re
import sys
import time

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import paint  # noqa: E402  (procedural placeholders, same folder)

CIVS = ['br', 'sp', 'ch', 'az']
ART_DIRS = [('s', 'south'), ('se', 'south-east'), ('e', 'east'), ('ne', 'north-east'), ('n', 'north')]
R8 = ['south', 'south-east', 'east', 'north-east', 'north', 'north-west', 'west', 'south-west']
# row order of the <civ>-units.png / -walks.gif / -attacks.gif sheets -> contract line name
FOOT_ROWS = ['villager-m', 'villager-f', 'inf', 'spear', 'archer', 'cav', 'unique', 'monk']
FOOT_ASSET = {'villager-m': 'villager-m', 'villager-f': 'villager-f', 'inf': 'inf-1', 'spear': 'spear-1',
              'archer': 'archer-1', 'cav': 'cav-1', 'unique': 'unique', 'monk': 'monk'}
SIEGE = ['ram', 'mangonel', 'scorpion', 'trebuchet']
SIEGE_SHEET = ['ram', 'mangonel', 'scorpion', 'trebuchet', 'boat-net', 'boat-watch', 'transport']
SIEGE_TARGET = {'ram': 74, 'mangonel': 64, 'scorpion': 60, 'trebuchet': 96}  # px, larger bbox side of the SE view
BUILD_KIND = {'town': 'town', 'house': 'house', 'barracks': 'barracks', 'range': 'range', 'stable': 'stable',
              'eagle-lodge': 'stable', 'smith': 'smith', 'market': 'market', 'monastery': 'monastery',
              'castle': 'castle', 'special': 'special', 'tower-watch': 'tower', 'wonder': 'wonder'}
BUILD_SIZE = {'house': 2, 'barracks': 3, 'range': 3, 'stable': 3, 'smith': 3, 'market': 3, 'monastery': 3,
              'special': 3, 'town': 4, 'castle': 4, 'wonder': 5, 'tower': 1, 'mill': 2, 'lumbercamp': 2,
              'minecamp': 2, 'farm': 2}
STAGE_NAME = {'s-foundation': 'foundation', 's-build-50': 'build50', 's-heavy-damage': 'damaged', 's-rubble': 'rubble'}
CONSTRUCTION_SHEET = [['br.b.house.a1', 'br.b.house.s-foundation', 'br.b.house.s-build-50',
                       'br.b.house.s-heavy-damage', 'br.b.house.s-rubble'],
                      ['br.b.town.a1', 'br.b.town.s-foundation', 'br.b.town.s-build-50',
                       'br.b.town.s-heavy-damage', 'br.b.town.s-rubble']]
RES_SHEET = [['x.r.tree-oak', 'x.r.tree-pine', 'x.r.berries', 'x.r.gold', 'x.r.stone', 'x.r.fish'],
             ['x.a.deer:south', 'x.a.deer:south-east', 'x.a.deer:east', 'x.a.deer:north', 'x.a.boar:south',
              'x.a.boar:south-east'],
             ['x.a.boar:east', 'x.a.boar:north', 'x.a.sheep:south', 'x.a.sheep:south-east', 'x.a.sheep:east',
              'x.a.sheep:north']]
ANIMALS = ['deer', 'boar', 'sheep']
UI_SHEET = [['ui.icons-res', 'ui.icons-units'], ['ui.bar', 'ui.panel']]
TILE_W, TILE_H = 64, 32
ATLAS_MAX = 2048
FPS = {'idle': 1, 'walk': 10, 'attack': 12}

# fallback terrain targets (RGB) if the reference board cannot be sampled
TERRAIN_REF_FALLBACK = {'meadow': (131, 149, 70), 'dirt': (150, 112, 74), 'forest': (62, 72, 40),
                        'shallows': (118, 160, 140), 'deep': (40, 84, 88), 'shore': (196, 176, 138)}
# swatch centres on ref/final/map-terrain-black-forest.png (bottom row of tiles)
TERRAIN_REF_SWATCH = {'forest': (114, 930), 'meadow': (260, 930), 'dirt': (552, 930), 'shore': (842, 930),
                      'shallows': (986, 930), 'deep': (1130, 930)}


# --------------------------------------------------------------------------------------------------
# small image helpers (numpy HxWx4 uint8 arrays everywhere)
# --------------------------------------------------------------------------------------------------
def load_rgba(path):
    with Image.open(path) as im:
        return np.array(im.convert('RGBA'))


def bbox_of(a, thr=0):
    """(l, t, r, b) of pixels with alpha > thr, or None."""
    al = a[..., 3] > thr if a.ndim == 3 else a
    ys = np.where(al.any(axis=1))[0]
    if len(ys) == 0:
        return None
    xs = np.where(al.any(axis=0))[0]
    return int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1


def to_img(a):
    return Image.fromarray(a, 'RGBA')


def resize(a, w, h, resample=Image.LANCZOS):
    w, h = max(1, int(round(w))), max(1, int(round(h)))
    return np.array(to_img(a).resize((w, h), resample))  # Pillow premultiplies RGBA internally


def scale_by(a, s, resample=Image.LANCZOS):
    return resize(a, a.shape[1] * s, a.shape[0] * s, resample)


def paste(dst, src, x, y):
    """alpha-over src onto dst (both RGBA uint8 arrays), clipping."""
    x, y = int(round(x)), int(round(y))
    h, w = src.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(dst.shape[1], x + w), min(dst.shape[0], y + h)
    if x1 <= x0 or y1 <= y0:
        return
    s = src[y0 - y:y1 - y, x0 - x:x1 - x].astype(np.float32)
    d = dst[y0:y1, x0:x1].astype(np.float32)
    sa = s[..., 3:4] / 255.0
    da = d[..., 3:4] / 255.0
    oa = sa + da * (1 - sa)
    rgb = (s[..., :3] * sa + d[..., :3] * da * (1 - sa)) / np.maximum(oa, 1e-6)
    dst[y0:y1, x0:x1, :3] = np.clip(rgb + 0.5, 0, 255).astype(np.uint8)
    dst[y0:y1, x0:x1, 3] = np.clip(oa[..., 0] * 255 + 0.5, 0, 255).astype(np.uint8)


def shift4(m):
    """OR of the 4-neighbour shifts of a bool mask."""
    o = np.zeros_like(m)
    o[1:] |= m[:-1]
    o[:-1] |= m[1:]
    o[:, 1:] |= m[:, :-1]
    o[:, :-1] |= m[:, 1:]
    return o


def flood_border(cand):
    """bool mask of `cand` pixels 4-connected to the image border."""
    reach = np.zeros_like(cand)
    reach[0], reach[-1], reach[:, 0], reach[:, -1] = cand[0], cand[-1], cand[:, 0], cand[:, -1]
    n = -1
    while True:
        reach = cand & (reach | shift4(reach))
        c = int(reach.sum())
        if c == n:
            return reach
        n = c


def key_exact(rgb, bg):
    """Pixel-exact sheets (integer-upscaled pixel art on a flat colour): alpha = colour differs from bg."""
    al = (rgb != np.asarray(bg, rgb.dtype)).any(axis=2)
    out = np.zeros(rgb.shape[:2] + (4,), np.uint8)
    out[..., :3] = rgb
    out[..., 3] = al * 255
    out[~al] = 0
    return out


def key_smooth(rgb, tol_flood=16, tol_glob=5, defringe=True):
    """Smooth art on a flat background: flood from the border, drop enclosed pure-bg pockets,
    then un-mix the 1-px fringe (estimate alpha of edge pixels against the nearest interior colour)."""
    rgb = rgb[..., :3]
    f = rgb.astype(np.int32)
    bg = np.median(np.concatenate([f[0], f[-1], f[:, 0], f[:, -1]]), axis=0)
    d = np.abs(f - bg).max(axis=2)
    bgm = flood_border(np.pad(d <= tol_flood, 1, constant_values=True))[1:-1, 1:-1]
    bgm |= d <= tol_glob
    al = ~bgm
    # specks
    nb = sum(np.roll(np.roll(np.pad(al, 1), dy, 0), dx, 1)[1:-1, 1:-1].astype(np.int32)
             for dy in (-1, 0, 1) for dx in (-1, 0, 1)) - al
    al &= nb >= 2
    out = np.zeros(rgb.shape[:2] + (4,), np.uint8)
    out[..., :3] = rgb
    out[..., 3] = al * 255
    if defringe:
        for _ in range(2):
            out = _defringe(out, bg)
    out[out[..., 3] == 0] = 0
    return out


def _defringe(a, bg):
    al = a[..., 3] > 0
    pad = np.pad(al, 1)
    edge = al & ~(pad[:-2, 1:-1] & pad[2:, 1:-1] & pad[1:-1, :-2] & pad[1:-1, 2:])
    inner = al & ~edge & (a[..., 3] == 255)
    f = a[..., :3].astype(np.float32)
    acc = np.zeros_like(f)
    cnt = np.zeros(al.shape, np.float32)
    fp = np.pad(f * inner[..., None], ((1, 1), (1, 1), (0, 0)))
    ip = np.pad(inner.astype(np.float32), 1)
    H, W = al.shape
    for dy in (0, 1, 2):
        for dx in (0, 1, 2):
            if dy == 1 and dx == 1:
                continue
            acc += fp[dy:dy + H, dx:dx + W]
            cnt += ip[dy:dy + H, dx:dx + W]
    ok = edge & (cnt > 0)
    fg = acc / np.maximum(cnt, 1)[..., None]
    v = fg - bg
    vv = (v * v).sum(axis=2)
    t = ((f - bg) * v).sum(axis=2) / np.maximum(vv, 1)
    t = np.clip(t, 0, 1)
    ok &= vv > 28 * 28
    out = a.copy()
    cur = a[..., 3].astype(np.float32) / 255
    na = np.where(ok, np.minimum(cur, t), cur)
    na[ok & (na < 0.18)] = 0
    out[..., :3] = np.where(ok[..., None], np.clip(fg + 0.5, 0, 255), f).astype(np.uint8)
    out[..., 3] = np.clip(na * 255 + 0.5, 0, 255).astype(np.uint8)
    # lone edge pixels without interior neighbours that look like background: drop
    lone = edge & (cnt == 0) & (np.abs(f - bg).max(axis=2) < 30)
    out[lone] = 0
    return out


def detect_factor(rgb, x0, y0, w, h):
    """integer nearest-neighbour upscale factor of a sheet region (4, 3, 2 or 1)."""
    reg = rgb[y0:y0 + h, x0:x0 + w].astype(np.int16)
    for f in (4, 3, 2):
        if w % f or h % f:
            continue
        b = reg.reshape(h // f, f, w // f, f, 3)
        if (b == b[:, :1, :, :1]).all():
            return f
    return 1


# --------------------------------------------------------------------------------------------------
# source access
# --------------------------------------------------------------------------------------------------
class Src:
    def __init__(self, root):
        self.root = root
        with open(os.path.join(root, 'manifest.json'), 'r', encoding='utf-8') as fh:
            man = json.load(fh)
        self.assets = {}
        for a in man['assets']:
            aid = a['asset_id']
            if aid.startswith('b0.'):
                continue
            self.assets[aid] = a
        self._sheets = {}
        self._gifs = {}
        self.log = []      # (key, source, note)
        self.holes = []    # human readable fallbacks

    def note(self, key, source, note=''):
        self.log.append((key, source, note))

    def hole(self, msg):
        if msg not in self.holes:
            self.holes.append(msg)

    def p(self, rel):
        rel = rel.replace('\\', '/')
        if rel.startswith('b0/') or '/b0/' in rel or '..' in rel.split('/'):
            return None
        return os.path.join(self.root, rel)

    def exists(self, rel):
        p = self.p(rel)
        return bool(p) and os.path.isfile(p)

    def verdict(self, aid):
        a = self.assets.get(aid)
        return ((a or {}).get('review') or {}).get('verdict', 'MISSING') if a else 'MISSING'

    def files(self, aid):
        a = self.assets.get(aid)
        return a.get('files') if a else None

    def twin(self, rel):
        """manifest path or its prod/out-orig twin; returns (abs path, tag) or (None, None)."""
        if self.exists(rel):
            return self.p(rel), 'manifest'
        if rel.startswith('prod/out/'):
            for alt, tag in (('prod/sprites/', 'prod/sprites'), ('prod/out-orig/', 'out-orig')):
                t = alt + rel[len('prod/out/'):]
                if self.exists(t):
                    return self.p(t), tag
        return None, None

    def sheet(self, name):
        """RGB array of prod/sheets/<name> (png) or None."""
        if name not in self._sheets:
            rel = 'prod/sheets/' + name
            arr = None
            if self.exists(rel):
                with Image.open(self.p(rel)) as im:
                    arr = np.array(im.convert('RGB'))
            self._sheets[name] = arr
        return self._sheets[name]

    def gif(self, name, label=70, cols=8):
        """list of native-resolution RGB frames of a gif contact sheet + cell size, or None."""
        if name not in self._gifs:
            rel = 'prod/sheets/' + name
            res = None
            if self.exists(rel):
                with Image.open(self.p(rel)) as g:
                    frames = []
                    for i in range(getattr(g, 'n_frames', 1)):
                        g.seek(i)
                        frames.append(np.array(g.convert('RGB')))
                H, W = frames[0].shape[:2]
                cell = (W - label) // cols
                if cell > 0 and (W - label) % cols == 0 and H % cell == 0:
                    f = detect_factor(frames[0], label, 0, cols * cell, H)
                    bg = frames[0][1, 1].copy()
                    nat = [fr[f // 2::f, label + f // 2::f] for fr in frames]
                    res = {'frames': nat, 'cell': cell // f, 'bg': bg, 'rows': H // cell}
            self._gifs[name] = res
        return self._gifs[name]


class Fr:
    """One sprite: RGBA array + pivot (px, py) in array coordinates."""
    __slots__ = ('a', 'px', 'py')

    def __init__(self, a, px, py):
        self.a, self.px, self.py = a, float(px), float(py)

    def trimmed(self):
        bb = bbox_of(self.a)
        if bb is None:
            return Fr(np.zeros((1, 1, 4), np.uint8), 0, 0)
        l, t, r, b = bb
        return Fr(np.ascontiguousarray(self.a[t:b, l:r]), self.px - l, self.py - t)

    def scaled(self, s, resample=Image.LANCZOS):
        if abs(s - 1) < 1e-3:
            return self
        a = scale_by(self.a, s, resample)
        return Fr(a, self.px * a.shape[1] / self.a.shape[1], self.py * a.shape[0] / self.a.shape[0])

    def mirrored(self):
        return Fr(np.ascontiguousarray(self.a[:, ::-1]), self.a.shape[1] - self.px, self.py)


class Out:
    """collects frames / anims / meta for the index."""

    def __init__(self):
        self.frames = {}   # key -> (atlas group, Fr)
        self.anims = {}
        self.meta = {}
        self.counts = {}

    def add(self, key, group, fr, cat, trim=True):
        self.frames[key] = (group, fr.trimmed() if trim else fr)
        self.counts[cat] = self.counts.get(cat, 0) + 1

    def setmeta(self, key, **kw):
        self.meta.setdefault(key, {}).update(kw)


# --------------------------------------------------------------------------------------------------
# units
# --------------------------------------------------------------------------------------------------
def canvas_frame(a):
    """A PixelLab canvas: the character is centred, so the pivot reference is the canvas centre."""
    return Fr(a, a.shape[1] / 2.0, a.shape[0] / 2.0)


def unit_sheet_cells(src, civ):
    """native-res cells of <civ>-units.png: dict (row, col) -> RGBA canvas (cell-centred)."""
    rgb = src.sheet('%s-units.png' % civ)
    if rgb is None:
        return None
    H, W = rgb.shape[:2]
    label = 80
    cell = (W - label) // 8
    if (W - label) % 8 or H % cell:
        return None
    f = detect_factor(rgb, label, cell, 8 * cell, cell)
    bg = rgb[2, 2].copy()
    work = rgb.copy()
    work[:14, :] = bg  # header strip with the direction labels
    nat = work[f // 2::f, label + f // 2::f]
    c = cell // f
    return {'nat': key_exact(nat, bg), 'cell': c, 'rows': H // cell, 'factor': f}


def foot_still(src, civ, line, dname, sheets):
    """south/.. still of a foot unit as canvas Fr, plus source tag."""
    unit = FOOT_ASSET[line]
    if civ == 'az' and line == 'cav':
        unit = 'eagle-1'
    aid = '%s.u.%s' % (civ, unit)
    files = src.files(aid) or []
    if isinstance(files, list):
        for rel in files:
            if rel.endswith('/%s.png' % dname) and src.exists(rel):
                return canvas_frame(load_rgba(src.p(rel))), 'manifest'
    sh = sheets.get(civ)
    if sh:
        r, cidx = FOOT_ROWS.index(line), R8.index(dname)
        c = sh['cell']
        if r < sh['rows']:
            a = sh['nat'][r * c:(r + 1) * c, cidx * c:(cidx + 1) * c]
            if bbox_of(a):
                return canvas_frame(a.copy()), 'sheet:%s-units.png' % civ
    for rel in files if isinstance(files, list) else []:
        if rel.endswith('/%s.png' % dname) and rel.startswith('prod/out/'):
            t = 'prod/out-orig/' + rel[len('prod/out/'):]
            if src.exists(t):
                return canvas_frame(load_rgba(src.p(t))), 'out-orig'
    return None, None


def clip_frames(src, civ, line, anim, dname, gif_row=None, gif_name=None, aid=None):
    """list of canvas Fr for a clip + source tag ([] if nothing)."""
    if aid is None:
        unit = FOOT_ASSET[line]
        if civ == 'az' and line == 'cav':
            unit = 'eagle-1'
        aid = '%s.u.%s.%s' % (civ, unit, anim)
    files = src.files(aid)
    lst = files.get(dname) if isinstance(files, dict) else None
    if lst:
        paths = [src.twin(rel) for rel in lst]
        if all(p for p, _ in paths):
            tag = 'manifest' if all(t == 'manifest' for _, t in paths) else 'out-orig'
            if tag == 'manifest' and lst[0].startswith('prod/final/'):
                tag = 'manifest(prod/final)'
            return [canvas_frame(load_rgba(p)) for p, _ in paths], tag
    # gif contact sheet: columns are s, sw, w, nw, n, ne, e, se (west side = mirrors) -> real dirs at 0,7,6,5,4
    name = gif_name or '%s-%ss.gif' % (civ, anim)
    g = src.gif(name)
    if g is not None:
        row = FOOT_ROWS.index(line) if gif_row is None else gif_row
        col = [0, 7, 6, 5, 4][[d for _, d in ART_DIRS].index(dname)]
        c = g['cell']
        if row < g['rows']:
            out = []
            for fr in g['frames']:
                a = key_exact(fr[row * c:(row + 1) * c, col * c:(col + 1) * c], g['bg'])
                if bbox_of(a):
                    out.append(canvas_frame(a))
            # drop exact duplicates of the previous frame at the tail (8-frame clips padded to 9)
            while len(out) > 1 and out[-1].a.shape == out[-2].a.shape and (out[-1].a == out[-2].a).all():
                out.pop()
            want = (src.assets.get(aid) or {}).get('frame_count')
            if isinstance(want, int) and 0 < want < len(out):
                out = out[:want]            # the gif loops short clips to fill its frame count
            if out:
                return out, 'sheet:' + name
    return [], None


def rel_box(fr):
    """bbox relative to pivot reference: (l, t, r, b) or None."""
    bb = bbox_of(fr.a)
    if bb is None:
        return None
    return bb[0] - fr.px, bb[1] - fr.py, bb[2] - fr.px, bb[3] - fr.py


def clean_clip(frames, still, stats):
    """cheap repairs: drop frames whose bbox height deviates >25% from the clip median; reject the clip when
    it does not match the still (height off by >30% / too few frames). Returns (frames, note)."""
    boxes = [rel_box(f) for f in frames]
    keep = [(f, b) for f, b in zip(frames, boxes) if b is not None]
    if not keep:
        return [], 'empty'
    hs = np.array([b[3] - b[1] for _, b in keep], np.float32)
    med = float(np.median(hs))
    good = [(f, b) for (f, b), h in zip(keep, hs) if abs(h - med) <= 0.25 * med]
    dropped = len(keep) - len(good)
    sb = rel_box(still)
    sh = sb[3] - sb[1]
    if len(good) < 3:
        return [], 'too few usable frames'
    if abs(med - sh) > 0.30 * sh:
        return [], 'clip height %.0f vs still %.0f' % (med, sh)
    stats['dropped'] = dropped
    return [f for f, _ in good], ('dropped %d outlier frame(s)' % dropped if dropped else '')


def build_units(src, out, dbg):
    sheets = {civ: unit_sheet_cells(src, civ) for civ in CIVS}
    for civ in CIVS:
        for line in FOOT_ROWS:
            base = 'u/%s/%s' % (civ, line)
            stills = {}
            still_src = set()
            for d, dname in ART_DIRS:
                fr, tag = foot_still(src, civ, line, dname, sheets)
                if fr is None:
                    continue
                stills[d] = fr
                still_src.add(tag)
            if 's' not in stills:
                src.hole('%s: NO ART at all (line skipped)' % base)
                continue
            for d, _ in ART_DIRS:
                if d not in stills:
                    alt = {'se': 's', 'e': 'se', 'ne': 'e', 'n': 'ne'}[d]
                    while alt not in stills:
                        alt = {'se': 's', 'e': 'se', 'ne': 'e', 'n': 'ne'}[alt]
                    stills[d] = stills[alt]
                    src.hole('%s idle/%s: still missing, reused %s' % (base, d, alt))
            sbox = rel_box(stills['s'])
            foot = sbox[3]          # feet line (px below canvas centre), from the south still
            height = sbox[3] - sbox[1]
            out.setmeta(base, scale=1.0, h=int(round(height)), placeholder=False,
                        src='+'.join(sorted(still_src)))
            src.note(base + '/idle', '+'.join(sorted(still_src)))

            def emit(anim, d, frames):
                keys = []
                for i, f in enumerate(frames):
                    k = '%s/%s/%s/%d' % (base, anim, d, i)
                    out.add(k, civ, Fr(f.a, f.px, f.py + foot), 'unit frames')
                    keys.append(k)
                out.anims['%s/%s/%s' % (base, anim, d)] = keys

            unit = 'eagle-1' if (civ == 'az' and line == 'cav') else FOOT_ASSET[line]
            for d, _ in ART_DIRS:
                emit('idle', d, [stills[d]])
            out.setmeta(base + '/idle', fps=FPS['idle'], static=True, verdict=src.verdict('%s.u.%s' % (civ, unit)))
            for anim in ('walk', 'attack'):
                aid = '%s.u.%s.%s' % (civ, unit, anim)
                tags, notes, n_static = set(), [], 0
                for d, dname in ART_DIRS:
                    frames, tag = clip_frames(src, civ, line, anim, dname)
                    note = ''
                    if frames:
                        st = {}
                        frames, note = clean_clip(frames, stills[d], st)
                    if frames:
                        # feet alignment: ground line of the clip (lowest pixel over the clip) vs the still
                        ground = max(rel_box(f)[3] for f in frames)
                        dy = rel_box(stills[d])[3] - ground
                        if dy != 0 and abs(dy) <= 6:
                            frames = [Fr(f.a, f.px, f.py - dy) for f in frames]
                            if abs(dy) >= 3:
                                note = (note + '; ' if note else '') + 'feet shifted %+d px' % dy
                        # PixelLab walk clips start with the reference still: drop it so the loop is clean
                        if anim == 'walk' and len(frames) >= 7:
                            f0, s0 = frames[0], stills[d]
                            b0, bs = rel_box(f0), rel_box(s0)
                            if b0 and bs and all(abs(x - y) <= 1 for x, y in zip(b0, bs)):
                                frames = frames[1:]
                        tags.add(tag)
                    else:
                        frames = [stills[d]]
                        n_static += 1
                        src.hole('%s/%s/%s: %s -> still' % (base, anim, d, note or 'no clip found'))
                        tags.add('still')
                    if note:
                        notes.append('%s: %s' % (d, note))
                    emit(anim, d, frames)
                meta = dict(fps=FPS[anim], verdict=src.verdict(aid), src='+'.join(sorted(t for t in tags if t)))
                if n_static == len(ART_DIRS):
                    meta['static'] = True
                elif n_static:
                    meta['staticDirs'] = n_static
                if notes:
                    meta['fix'] = '; '.join(notes)
                out.setmeta('%s/%s' % (base, anim), **meta)
                src.note('%s/%s' % (base, anim), meta['src'], '; '.join(notes))
                # per-direction static flags so the renderer can add a code bob only where needed
                for d, _ in ART_DIRS:
                    if len(out.anims['%s/%s/%s' % (base, anim, d)]) == 1 and not meta.get('static'):
                        out.setmeta('%s/%s/%s' % (base, anim, d), static=True, fps=FPS[anim], verdict=meta['verdict'])
    build_siege(src, out)


def siege_stills(src, civ, line):
    """dict dir -> trimmed RGBA array (unscaled), source tag, dict of fallback dirs."""
    aid = '%s.u.%s' % (civ, line)
    files = src.files(aid) or []
    got, tag = {}, None
    # 1 manifest
    for d, dname in ART_DIRS:
        for rel in files if isinstance(files, list) else []:
            if rel.endswith('/%s.png' % dname) and src.exists(rel):
                got[d] = load_rgba(src.p(rel))
    if len(got) == 5:
        return got, 'manifest', {}
    got = {}
    # 2 codex-fix repaired 8-direction stills (latest complete revision)
    cands = sorted(glob.glob(os.path.join(src.root, 'codex-fix', 'p2', aid + '__all8*', 'frames')))
    cands = sorted((c for c in cands if len(glob.glob(os.path.join(c, 'frame_*.png'))) == 8),
                   key=lambda c: os.path.basename(os.path.dirname(c)))   # ...__all8 < -r1 < -r2 < -r2b
    if cands:
        best = cands[-1]
        fs = sorted(glob.glob(os.path.join(best, 'frame_*.png')))
        for d, dname in ART_DIRS:
            got[d] = load_rgba(fs[R8.index(dname)])
        return got, 'codex-fix/p2/' + os.path.basename(os.path.dirname(best)), {}
    # 3 contact sheet: south-east, south, south-west only
    rgb = src.sheet('%s-siege-ships.png' % civ)
    if rgb is not None and line in SIEGE_SHEET:
        i = SIEGE_SHEET.index(line)
        cw, ch = rgb.shape[1] // 6, rgb.shape[0] // 4
        r, c0 = (i * 3) // 6, (i * 3) % 6
        for k, d in enumerate(['se', 's']):
            cell = rgb[r * ch:r * ch + ch - 18, (c0 + k) * cw:(c0 + k + 1) * cw]
            a = key_smooth(cell)
            if bbox_of(a):
                got[d] = a
        if 's' in got and 'se' in got:
            fb = {'e': 'se', 'ne': 'se', 'n': 's'}
            for d, s in fb.items():
                got[d] = got[s]
            return got, 'sheet:%s-siege-ships.png' % civ, fb
    # 4 rejected originals
    got = {}
    for d, dname in ART_DIRS:
        rel = 'prod/out-orig/%s/rotations/%s.png' % (aid, dname)
        if src.exists(rel):
            got[d] = load_rgba(src.p(rel))
    if len(got) == 5:
        return got, 'out-orig(rejected original)', {}
    return {}, None, {}


def build_siege(src, out):
    for civ in CIVS:
        for line in SIEGE:
            base = 'u/%s/%s' % (civ, line)
            got, tag, fb = siege_stills(src, civ, line)
            if not got:
                src.hole('%s: NO ART (line missing)' % base)
                continue
            bb = bbox_of(got['se'])
            s = min(1.0, SIEGE_TARGET[line] / float(max(bb[2] - bb[0], bb[3] - bb[1])))
            hmax = 0
            for d, _ in ART_DIRS:
                a = got[d]
                l, t, r, b = bbox_of(a)
                a = a[t:b, l:r]
                if s < 0.999:
                    a = scale_by(a, s)
                h, w = a.shape[:2]
                hmax = max(hmax, h)
                fr = Fr(a, w / 2.0, h - min(10.0, 0.16 * h))
                for anim in ('idle', 'walk', 'attack'):
                    k = '%s/%s/%s/0' % (base, anim, d)
                    out.add(k, civ, fr, 'siege frames')
                    out.anims['%s/%s/%s' % (base, anim, d)] = [k]
            meta = dict(scale=1.0, h=int(hmax), static=True, placeholder=False, src=tag,
                        verdict=src.verdict('%s.u.%s' % (civ, line)), fps=1)
            if fb:
                meta['dirFallback'] = fb
                src.hole('%s: only s/se art on the sheet -> e,ne reuse se; n reuses s (idle=walk=attack=still)' % base)
            out.setmeta(base, **meta)
            src.note(base, tag, 'static; baked scale %.2f' % s)


# --------------------------------------------------------------------------------------------------
# buildings
# --------------------------------------------------------------------------------------------------
def civ_building_ids(src, civ):
    """sorted non-superseded, non-stage building asset ids of a civ (= cell order of <civ>-buildings.png)."""
    ids = []
    for aid, a in src.assets.items():
        m = re.match(r'^%s\.b\.([a-z-]+)\.([a-z0-9-]+)$' % civ, aid)
        if not m or m.group(2).startswith('s-'):
            continue
        if src.verdict(aid).upper().startswith('SUPERSEDED'):
            continue
        ids.append(aid)
    return sorted(ids)


def building_image(src, aid, sheet_ids, civ):
    """(RGBA canvas array, tag) for a building asset id."""
    files = src.files(aid) or []
    for rel in files if isinstance(files, list) else []:
        p, tag = src.twin(rel)
        if p:
            return load_rgba(p), tag
    for r, row in enumerate(CONSTRUCTION_SHEET):
        if aid in row:
            rgb = src.sheet('construction.png')
            if rgb is not None:
                cw, ch = rgb.shape[1] // 5, rgb.shape[0] // 2
                c = row.index(aid)
                return key_smooth(rgb[r * ch:r * ch + ch - 22, c * cw:(c + 1) * cw]), 'sheet:construction.png'
    if aid in sheet_ids:
        rgb = src.sheet('%s-buildings.png' % civ)
        if rgb is not None:
            i = sheet_ids.index(aid)
            cw, ch = rgb.shape[1] // 5, rgb.shape[0] // 3
            r, c = i // 5, i % 5
            if r < 3:
                return key_smooth(rgb[r * ch:r * ch + ch - 22, c * cw:(c + 1) * cw]), 'sheet:%s-buildings.png' % civ
    return None, None


def building_fit(a, kind):
    """scale + pivot (canvas coords) for a building canvas."""
    l, t, r, b = bbox_of(a, 40)
    size = BUILD_SIZE[kind]
    if kind == 'tower':
        s = 110.0 / (b - t)
    else:
        s = 0.92 * size * TILE_W / float(r - l)
    s = max(0.5, min(1.6, s))
    px = (l + r) / 2.0
    py = b - (size * TILE_H / s) / 2.0
    return s, px, py


def build_buildings(src, out):
    stage_src = {}
    for civ in CIVS:
        ids = civ_building_ids(src, civ)
        by_kind = {}
        for aid in ids:
            name = aid.split('.')[2]
            if name in BUILD_KIND:
                by_kind[BUILD_KIND[name]] = aid   # sorted -> the latest version wins
        for kind in ['town', 'house', 'barracks', 'range', 'stable', 'smith', 'market', 'monastery', 'castle',
                     'special', 'tower', 'wonder']:
            key = 'b/%s/%s' % (civ, kind)
            aid = by_kind.get(kind)
            a, tag = building_image(src, aid, ids, civ) if aid else (None, None)
            if a is None or bbox_of(a) is None:
                src.hole('%s: NO ART (asset %s)' % (key, aid))
                continue
            s, px, py = building_fit(a, kind)
            out.add(key, civ, Fr(a, px, py), 'buildings')
            out.setmeta(key, scale=round(s, 3), size=BUILD_SIZE[kind], verdict=src.verdict(aid), placeholder=False,
                        src=tag, asset=aid)
            src.note(key, tag, aid)
            # stage art (same canvas -> same pivot/scale as the finished building)
            name = aid.split('.')[2]
            for sfx, stage in STAGE_NAME.items():
                sid = '%s.b.%s.%s' % (civ, name, sfx)
                if sid not in src.assets:
                    continue
                sa, stag = building_image(src, sid, ids, civ)
                if sa is None or bbox_of(sa) is None:
                    src.hole('%s/%s: stage art listed in manifest but no file' % (key, stage))
                    continue
                if sa.shape != a.shape:
                    # different canvas: align by canvas centre
                    spx, spy = px - a.shape[1] / 2.0 + sa.shape[1] / 2.0, py - a.shape[0] / 2.0 + sa.shape[0] / 2.0
                else:
                    spx, spy = px, py
                out.add('%s/%s' % (key, stage), civ, Fr(sa, spx, spy), 'building stages')
                out.setmeta('%s/%s' % (key, stage), scale=round(s, 3), size=BUILD_SIZE[kind],
                            verdict=src.verdict(sid), placeholder=False, src=stag, asset=sid)
                src.note('%s/%s' % (key, stage), stag, sid)
                stage_src[(civ, kind, stage)] = sa
    return stage_src


def build_generic_stages(src, out, stage_src):
    """b/x/foundation/<1..5>, b/x/rubble/<1..5>: Briton stage art rescaled (house for 1-2, town for 3-5),
    procedural paint if that art is missing."""
    for stage in ('foundation', 'rubble'):
        for size in range(1, 6):
            key = 'b/x/%s/%d' % (stage, size)
            pref = ['house', 'town'] if size <= 2 else ['town', 'house']
            used = next((k for k in pref if ('br', k, stage) in stage_src), None)
            a = stage_src[('br', used, stage)] if used else None
            target_w = 0.9 * size * TILE_W
            if a is not None:
                l, t, r, b = bbox_of(a, 40)
                a = a[t:b, l:r]
                a = scale_by(a, target_w / a.shape[1])
                if stage == 'foundation' and used == 'house':
                    under = paint.ground_patch(size, seed=size)
                    need = under.shape[0] / 2.0 + a.shape[0] - a.shape[1] / 4.0 + 4
                    canvas = np.zeros((int(max(under.shape[0], need)), under.shape[1], 4), np.uint8)
                    paste(canvas, under, 0, canvas.shape[0] - under.shape[0])
                    paste(canvas, a, (canvas.shape[1] - a.shape[1]) / 2.0,
                          canvas.shape[0] - a.shape[0] - (under.shape[0] - a.shape[1] / 2.0) / 2.0 - 1)
                    a = canvas
                    fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - under.shape[0] / 2.0)
                else:
                    fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - a.shape[1] / 4.0)
                ph, tag = False, 'derived from br %s art' % stage
            else:
                a = paint.foundation(size) if stage == 'foundation' else paint.rubble(size)
                fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - size * TILE_H / 2.0)
                ph, tag = True, 'painted'
                src.hole('%s: painted placeholder (no br stage art)' % key)
            out.add(key, 'shared', fr, 'generic stages')
            out.setmeta(key, scale=1.0, size=size, placeholder=ph, src=tag)
            src.note(key, tag)


def build_camps(src, out, res_imgs, ui_imgs, house_img):
    """b/x/mill, lumbercamp, minecamp (team atlas 'gen'), b/x/farm (shared)."""
    # mill: Sol reference-board windmill (has a cobalt band)
    key = 'b/x/mill'
    rel = 'ref/cut/buildings-britons/sprite_09.png'
    a = load_rgba(src.p(rel)) if src.exists(rel) else None
    if a is not None and bbox_of(a):
        l, t, r, b = bbox_of(a, 30)
        a = a[t:b, l:r]
        a = scale_by(a, 128.0 / a.shape[0])
        a = paint.soften_alpha(a)
        h, w = a.shape[:2]
        # the tower body sits right of centre; its base ellipse is ~45% of the sprite width
        fr = Fr(a, w * 0.60, h - w * 0.45 / 4.0 - 2)
        out.setmeta(key, scale=1.0, size=2, placeholder=False, src=rel, verdict='REF-ART')
        src.note(key, rel, 'reference-board watercolor, downscaled')
    else:
        a = paint.camp('mill', res_imgs, ui_imgs)
        fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - 34)
        out.setmeta(key, scale=1.0, size=2, placeholder=True, src='painted')
        src.hole('%s: painted placeholder' % key)
    out.add(key, 'gen', fr, 'generic buildings')
    for kind in ('lumbercamp', 'minecamp'):
        key = 'b/x/%s' % kind
        a = paint.camp(kind, res_imgs, ui_imgs)
        out.add(key, 'gen', Fr(a, a.shape[1] / 2.0, a.shape[0] - 34), 'generic buildings')
        out.setmeta(key, scale=1.0, size=2, placeholder=True, src='painted shed + real resource sprites')
        src.note(key, 'painted', 'placeholder')
        src.hole('%s: painted placeholder (no PixelLab/Sol art exists)' % key)
    # farm: field from the reference board
    key = 'b/x/farm'
    rel = 'ref/final/resources-animals.png'
    a = None
    if src.exists(rel):
        with Image.open(src.p(rel)) as im:
            board = np.array(im.convert('RGB'))
        if board.shape[0] >= 640 and board.shape[1] >= 1536:
            crop = key_smooth(board[400:640, 1150:1536], tol_flood=14, tol_glob=0)
            bb = bbox_of(crop, 40)
            if bb and (bb[2] - bb[0]) > 200:
                a = crop[bb[1]:bb[3], bb[0]:bb[2]]
                a = scale_by(a, 126.0 / a.shape[1])
                a = paint.soften_alpha(a)
    if a is not None:
        out.setmeta(key, scale=1.0, size=2, placeholder=False, src=rel + ' (crop)', verdict='REF-ART')
        src.note(key, rel, 'reference-board crop, downscaled')
    else:
        a = paint.farm()
        out.setmeta(key, scale=1.0, size=2, placeholder=True, src='painted')
        src.hole('%s: painted placeholder' % key)
    out.add(key, 'shared', Fr(a, a.shape[1] / 2.0, a.shape[0] / 2.0), 'generic buildings')


# --------------------------------------------------------------------------------------------------
# terrain
# --------------------------------------------------------------------------------------------------
def diamond_t():
    """per-pixel 'inside-ness' of the 64x32 diamond: >0 inside, 0 on the edge, in tile-height pixels."""
    ys, xs = np.mgrid[0:TILE_H, 0:TILE_W].astype(np.float32)
    return (1.0 - (np.abs(xs - 31.5) / 32.0 + np.abs(ys - 15.5) / 16.0)) * 16.0


def diamond_mask():
    m = np.zeros((TILE_H, TILE_W), bool)
    for y in range(TILE_H):
        k = y if y < 16 else 31 - y
        m[y, 30 - 2 * k:34 + 2 * k] = True
    return m


def tile_top_face(a):
    """native tile (RGBA, any canvas) -> 64x32 RGB of just the top face (float32) + validity mask."""
    bb = bbox_of(a, 128)
    if bb is None:
        return None
    l, t, r, b = bb
    a = a[t:b, l:r]
    if a.shape[1] != TILE_W:
        a = resize(a, TILE_W, a.shape[0] * TILE_W / float(a.shape[1]), Image.NEAREST)
    h = a.shape[0]
    c0 = int((a[:, 0, 3] > 128).sum())
    c1 = int((a[:, -1, 3] > 128).sum())
    depth = max(0, min(h - 16, min(c0, c1) - 2))
    top = a[:h - depth]
    if top.shape[0] != TILE_H:
        top = resize(top, TILE_W, TILE_H, Image.BICUBIC if depth >= 3 else Image.NEAREST)
    return top


def terrain_sources(src):
    """dict type -> list of native RGBA tiles."""
    def sheet_row(sheet, row, idxs):
        rgb = src.sheet(sheet)
        if rgb is None:
            return []
        res = []
        H = rgb.shape[0]
        for i in idxs:
            x, y = 4 + i * 134, 16 + row * 82      # 2x upscaled 64x32 tiles, pitch 134 x 82
            if y + 66 > H or x + 130 > rgb.shape[1]:
                continue
            cell = rgb[y - 2:y + 66, x - 2:x + 130]
            res.append(np.ascontiguousarray(key_smooth(cell, tol_flood=6, tol_glob=0, defringe=False)[2:66:2, 2:130:2]))
        return res

    def manifest_set(aid, idxs):
        files = src.files(aid) or []
        # manifest lists the tiles lexicographically (_0, _1, _10, ...): index them numerically like the sheets
        num = lambda f: int((re.findall(r'_(\d+)\.png$', f) or ['0'])[0])
        files = sorted(files, key=lambda f: (num(f), f))
        res = []
        for i in idxs:
            if i < len(files) and src.exists(files[i]):
                res.append(load_rgba(src.p(files[i])))
        return res if len(res) == len(idxs) else []

    plan = {  # type: (manifest asset, sheet, row, indices)
        'meadow': ('t.meadow', 'B1-terrain.png', 0, list(range(0, 8))),
        'dirt': ('t.meadow', 'B1-terrain.png', 0, list(range(8, 16))),
        'forest': ('t.forest', 'B1-terrain.png', 2, [0, 2, 3, 5, 6, 7, 8, 13]),
        'shallows': ('t.shallows', 'B1-terrain.png', 3, [0, 1, 2, 3, 4, 7]),
        'deep': ('t.shallows', 'B1-terrain.png', 3, [8, 9, 10, 11]),
        'shore': ('t.dirt2', 'B1-dirt-redo.png', 0, [0, 1, 6]),
    }
    res = {}
    for typ, (aid, sheet, row, idxs) in plan.items():
        tiles = manifest_set(aid, idxs)
        tag = 'manifest'
        if not tiles:
            tiles = sheet_row(sheet, row, idxs)
            tag = 'sheet:' + sheet
        res[typ] = (tiles, tag)
    return res


def terrain_targets(src):
    tg = dict(TERRAIN_REF_FALLBACK)
    rel = 'ref/final/map-terrain-black-forest.png'
    if src.exists(rel):
        with Image.open(src.p(rel)) as im:
            if im.size == (1536, 1024):
                rgb = np.array(im.convert('RGB')).astype(np.float32)
                for typ, (x, y) in TERRAIN_REF_SWATCH.items():
                    tg[typ] = tuple(rgb[y - 9:y + 9, x - 26:x + 26].reshape(-1, 3).mean(axis=0))
    return tg


def build_terrain(src, out):
    rng = np.random.RandomState(7)
    srcs = terrain_sources(src)
    targets = terrain_targets(src)
    T = diamond_t()
    mask = diamond_mask()
    K = {'meadow': 0.55, 'dirt': 0.5, 'forest': 0.6, 'shallows': 0.6, 'deep': 0.6, 'shore': 0.7}
    for typ in ['meadow', 'dirt', 'forest', 'shallows', 'deep', 'shore']:
        tiles, tag = srcs[typ]
        faces = []
        for a in tiles:
            top = tile_top_face(a)
            if top is not None:
                faces.append(top)
        if not faces:
            faces = [paint.flat_tile(targets[typ], seed=i) for i in range(6)]
            tag = 'painted'
            src.hole('t/%s: painted flat tiles (no source art)' % typ)
        # variants by mirroring until we have at least 6 (flat ground: mirroring is harmless)
        i = 0
        while len(faces) < min(8, 2 * len(faces)) or len(faces) < 6:
            faces.append(np.ascontiguousarray(faces[i][:, ::-1]))
            i += 1
        faces = faces[:8]
        inner = T > 3.5
        means = []
        for f in faces:
            ok = inner & (f[..., 3] > 128)
            means.append(f[..., :3][ok].astype(np.float32).mean(axis=0))
        type_mean = np.mean(means, axis=0)
        target = type_mean + K[typ] * (np.asarray(targets[typ], np.float32) - type_mean)
        for n, (f, m) in enumerate(zip(faces, means)):
            rgb = f[..., :3].astype(np.float32)
            valid = f[..., 3] > 128
            rgb = m + (rgb - m) * 0.88 + (target - m)            # soften contrast, move mean onto the target
            # outline / missing pixels -> target colour
            lum = rgb.mean(axis=2)
            bad = ~valid | ((T < 4.0) & (lum < 0.62 * target.mean()))
            rgb[bad] = target
            w = np.clip(T / 5.0, 0, 1)
            w = (w * w * (3 - 2 * w))[..., None]                 # art weight: 0 at the diamond edge
            rgb = target + (rgb - target) * w
            rgb += rng.uniform(-2.0, 2.0, rgb.shape[:2])[..., None]
            o = np.zeros((TILE_H, TILE_W, 4), np.uint8)
            o[..., :3] = np.clip(rgb + 0.5, 0, 255).astype(np.uint8)
            o[..., 3] = mask * 255
            o[~mask] = 0
            out.add('t/%s/%d' % (typ, n), 'shared', Fr(o, TILE_W / 2.0, TILE_H / 2.0), 'terrain tiles', trim=False)
        out.setmeta('t/' + typ, variants=len(faces), src=tag,
                    color='#%02X%02X%02X' % tuple(int(round(c)) for c in np.clip(target, 0, 255)))
        src.note('t/' + typ, tag, '%d variants' % len(faces))


# --------------------------------------------------------------------------------------------------
# resources, animals, ui
# --------------------------------------------------------------------------------------------------
def res_sheet_cell(src, label):
    rgb = src.sheet('resources-animals.png')
    if rgb is None:
        return None
    cw, ch = rgb.shape[1] // 6, rgb.shape[0] // 3
    for r, row in enumerate(RES_SHEET):
        if label in row:
            c = row.index(label)
            return key_smooth(rgb[r * ch:r * ch + ch - 20, c * cw:(c + 1) * cw])
    return None


def goldify(a):
    """v0.2.0: the gold pile read as copper. Pull warm, saturated pixels toward a brighter
    straw-gold hue (~41 deg) and lift them a little; rock and shadow stay as painted."""
    rgb = Image.fromarray(np.ascontiguousarray(a[:, :, :3])).convert('HSV')
    hsv = np.asarray(rgb).astype(np.float32)
    hh, ss, vv = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    warm = (hh < 40) & (ss > 70) & (vv > 60)  # 0..40 of 255 ~ red-orange-amber
    w = np.clip((ss - 70) / 60.0, 0, 1) * warm
    hh2 = hh + (29.0 - np.minimum(hh, 29.0)) * w      # 29/255*360 ~ 41 deg
    vv2 = np.minimum(255, vv * (1 + 0.1 * w))
    out = np.stack([hh2, ss, vv2], -1).clip(0, 255).astype(np.uint8)
    rgb2 = np.asarray(Image.fromarray(out, 'HSV').convert('RGB'))
    res = a.copy()
    res[:, :, :3] = rgb2
    return res


def build_resources(src, out):
    res_imgs = {}
    for name in ['tree-oak', 'tree-pine', 'berries', 'gold', 'stone', 'fish']:
        aid = 'x.r.' + name
        a, tag = None, None
        for rel in src.files(aid) or []:
            p, tag = src.twin(rel)
            if p:
                a = load_rgba(p)
                break
        if a is None:
            a, tag = res_sheet_cell(src, aid), 'sheet:resources-animals.png'
        if a is None or bbox_of(a) is None:
            src.hole('r/%s: NO ART' % name)
            continue
        l, t, r, b = bbox_of(a, 30)
        a = np.ascontiguousarray(a[t:b, l:r])
        if name == 'gold':
            a = goldify(a)
        h, w = a.shape[:2]
        res_imgs[name] = a
        if name.startswith('tree'):
            foot = np.where(a[max(0, h - 4):, :, 3] > 128)[1]
            tx = float(foot.mean()) + 0.5 if len(foot) else w / 2.0
            base = Fr(a, tx, h - 2)
            variants = [base, base.mirrored(), base.scaled(1.14, Image.BICUBIC),
                        base.mirrored().scaled(0.9, Image.BICUBIC)]
            for n, v in enumerate(variants):
                out.add('r/%s/%d' % (name, n), 'shared', v, 'resources')
            out.setmeta('r/' + name, variants=len(variants), scale=1.0, verdict=src.verdict(aid), src=tag,
                        placeholder=False)
        else:
            oy = h / 2.0 if name == 'fish' else h - min(w / 4.0, h * 0.45)
            out.add('r/' + name, 'shared', Fr(a, w / 2.0, oy), 'resources')
            out.setmeta('r/' + name, scale=1.0, verdict=src.verdict(aid), src=tag, placeholder=False)
        src.note('r/' + name, tag)
    return res_imgs


def build_animals(src, out):
    dn = dict(ART_DIRS)
    for ai, an in enumerate(ANIMALS):
        aid = 'x.a.' + an
        stills, tags = {}, set()
        files = src.files(aid) or []
        for d, dname in ART_DIRS:
            a = None
            for rel in files if isinstance(files, list) else []:
                if rel.endswith('/%s.png' % dname) and src.exists(rel):
                    a, tag = load_rgba(src.p(rel)), 'manifest'
            if a is None:
                a, tag = res_sheet_cell(src, '%s:%s' % (aid, dname)), 'sheet:resources-animals.png'
            if a is not None and bbox_of(a):
                stills[d] = a
                tags.add(tag)
        # walk clips (gif sheet) - also provides the missing north-east still
        walks = {}
        for d, dname in ART_DIRS:
            frames, tag = clip_frames(src, None, None, 'walk', dname, gif_row=ai, gif_name='animals-walk.gif',
                                      aid=aid + '.walk')
            if frames:
                walks[d] = (frames, tag)
        for d, _ in ART_DIRS:
            key = 'a/%s/%s' % (an, d)
            if d in stills:
                a = stills[d]
                l, t, r, b = bbox_of(a, 30)
                a = a[t:b, l:r]
                fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - 1)
            elif d in walks:
                f0 = walks[d][0][0].trimmed()
                fr = Fr(f0.a, f0.a.shape[1] / 2.0, f0.a.shape[0] - 1)
                tags.add(walks[d][1] + ' frame 0')
                src.hole('%s: no still, used walk-sheet frame 0' % key)
            else:
                alt = next((x for x in ['e', 'n', 'se', 's'] if x in stills), None)
                if alt is None:
                    src.hole('%s: NO ART' % key)
                    continue
                a = stills[alt]
                l, t, r, b = bbox_of(a, 30)
                a = a[t:b, l:r]
                fr = Fr(a, a.shape[1] / 2.0, a.shape[0] - 1)
                src.hole('%s: missing, reused %s' % (key, alt))
            out.add(key, 'shared', fr, 'animals')
        out.setmeta('a/' + an, scale=1.0, verdict=src.verdict(aid), src='+'.join(sorted(tags)), placeholder=False)
        src.note('a/' + an, '+'.join(sorted(tags)))
        # optional walk anims  a/<animal>/walk/<dir>/<n>
        if len(walks) == 5:
            for d, _ in ART_DIRS:
                frames, tag = walks[d]
                boxes = [rel_box(f) for f in frames]
                ground = max(b[3] for b in boxes)
                if len(frames) >= 7:
                    frames = frames[1:]
                keys = []
                for i, f in enumerate(frames):
                    k = 'a/%s/walk/%s/%d' % (an, d, i)
                    out.add(k, 'shared', Fr(f.a, f.px, f.py + ground), 'animal walk frames')
                    keys.append(k)
                out.anims['a/%s/walk/%s' % (an, d)] = keys
            out.setmeta('a/%s/walk' % an, fps=8, verdict=src.verdict(aid + '.walk'), src=walks['s'][1])
            src.note('a/%s/walk' % an, walks['s'][1], 'bonus walk anim')


def split_runs(v, n):
    """split a 1-D bool profile into n content runs (by the widest gaps); fallback = equal split."""
    idx = np.where(v)[0]
    if len(idx) == 0:
        return None
    lo, hi = int(idx[0]), int(idx[-1]) + 1
    runs, s = [], lo
    for i in range(lo, hi):
        if not v[i] and i > s and v[i - 1]:
            runs.append([s, i])
        if v[i] and (i == lo or not v[i - 1]):
            s = i
    runs.append([s, hi])
    runs = [r for r in runs if r[1] > r[0]]
    while len(runs) > n:   # merge across the smallest gap
        gaps = [runs[i + 1][0] - runs[i][1] for i in range(len(runs) - 1)]
        i = int(np.argmin(gaps))
        runs[i][1] = runs[i + 1][1]
        del runs[i + 1]
    if len(runs) != n:
        step = (hi - lo) / float(n)
        runs = [[int(lo + i * step), int(lo + (i + 1) * step)] for i in range(n)]
    return runs


def build_ui(src, out, outdir):
    ui_imgs = {}

    def canvas(aid):
        for rel in src.files(aid) or []:
            p, tag = src.twin(rel)
            if p:
                return load_rgba(p), tag
        rgb = src.sheet('ui.png')
        if rgb is None:
            return None, None
        cw, ch = rgb.shape[1] // 2, rgb.shape[0] // 2
        for r, row in enumerate(UI_SHEET):
            if aid in row:
                c = row.index(aid)
                return key_smooth(rgb[r * ch:r * ch + ch - 22, c * cw:(c + 1) * cw]), 'sheet:ui.png'
        return None, None

    def grid(aid, names, cols, rows):
        a, tag = canvas(aid)
        if a is None or bbox_of(a) is None:
            src.hole('ui: %s NO ART' % aid)
            return
        al = a[..., 3] > 40
        rr = split_runs(al.any(axis=1), rows)
        for ri, (y0, y1) in enumerate(rr):
            cc = split_runs(al[y0:y1].any(axis=0), cols)
            for ci, (x0, x1) in enumerate(cc):
                sub = a[y0:y1, x0:x1]
                bb = bbox_of(sub, 30)
                if not bb:
                    continue
                sub = np.ascontiguousarray(sub[bb[1]:bb[3], bb[0]:bb[2]])
                ui_imgs[names[ri * cols + ci]] = sub
        src.note('ui/icon (%s)' % aid, tag)

    grid('ui.icons-res', ['food', 'wood', 'gold', 'stone'], 2, 2)
    grid('ui.icons-units', ['hammer', 'sword', 'bow', 'horse', 'siege', 'ship'], 3, 2)
    for name in ['food', 'wood', 'gold', 'stone', 'hammer', 'sword', 'bow', 'horse', 'siege', 'ship']:
        if name not in ui_imgs:
            src.hole('ui/icon/%s: missing' % name)
            continue
        a = ui_imgs[name]
        out.add('ui/icon/' + name, 'shared', Fr(a, a.shape[1] / 2.0, a.shape[0] / 2.0), 'ui')
    for name, aid in [('bar', 'ui.bar'), ('panel', 'ui.panel')]:
        a, tag = canvas(aid)
        if a is None or bbox_of(a) is None:
            src.hole('ui/%s: NO ART' % name)
            continue
        bb = bbox_of(a, 30)
        a = np.ascontiguousarray(a[bb[1]:bb[3], bb[0]:bb[2]])
        ui_imgs[name] = a
        out.add('ui/' + name, 'shared', Fr(a, a.shape[1] / 2.0, a.shape[0] / 2.0), 'ui')
        src.note('ui/' + name, tag)
    os.makedirs(os.path.join(outdir, 'ui'), exist_ok=True)
    for name, a in ui_imgs.items():
        to_img(a).save(os.path.join(outdir, 'ui', name + '.png'), optimize=True)
    return ui_imgs


def icon64(a, max_up=1.0):
    bb = bbox_of(a, 20)
    a = a[bb[1]:bb[3], bb[0]:bb[2]]
    h, w = a.shape[:2]
    s = min(60.0 / w, 60.0 / h)
    s = min(s, max_up)
    if abs(s - 1) > 1e-3:
        a = scale_by(a, s, Image.LANCZOS)
    h, w = a.shape[:2]
    c = np.zeros((64, 64, 4), np.uint8)
    paste(c, a, (64 - w) // 2, (64 - h) // 2)
    return c


def write_icons(out, outdir):
    n = 0
    for key, (group, fr) in sorted(out.frames.items()):
        parts = key.split('/')
        name = None
        if parts[0] == 'u' and len(parts) == 6 and parts[3] == 'idle' and parts[5] == '0':
            if parts[4] == ('se' if parts[2] in SIEGE else 's'):
                civ, name = parts[1], parts[2]
        elif parts[0] == 'b' and len(parts) == 3:
            civ, name = parts[1], parts[2]
        if not name:
            continue
        d = os.path.join(outdir, 'ui', 'icons', civ)
        os.makedirs(d, exist_ok=True)
        to_img(icon64(fr.a, 1.0)).save(os.path.join(d, name + '.png'), optimize=True)
        n += 1
    return n


# --------------------------------------------------------------------------------------------------
# atlas packing
# --------------------------------------------------------------------------------------------------
PAD = 2   # every frame reserves w+2*PAD x h+2*PAD: 1 px edge extrusion + >=2 px clear gap to the neighbour


def pack_group(items):
    """items: list of (hash, w, h). Returns list of pages: dict hash -> (x, y), and page heights."""
    order = sorted(items, key=lambda it: (-it[2], -it[1], it[0]))
    pages = []
    cur, x, y, shelf = {}, 0, 0, 0
    for hsh, w, h in order:
        cw, ch = w + 2 * PAD, h + 2 * PAD
        if cw > ATLAS_MAX or ch > ATLAS_MAX:
            raise SystemExit('frame larger than atlas: %dx%d' % (w, h))
        if x + cw > ATLAS_MAX:
            x, y, shelf = 0, y + shelf, 0
        if y + ch > ATLAS_MAX:
            pages.append((cur, y + shelf))
            cur, x, y, shelf = {}, 0, 0, 0
        cur[hsh] = (x + PAD, y + PAD)
        x += cw
        shelf = max(shelf, ch)
    pages.append((cur, y + shelf))
    return pages


def write_atlases(out, outdir, team_groups):
    groups = {}
    for key, (group, fr) in out.frames.items():
        groups.setdefault(group, []).append((key, fr))
    atlases, frames = {}, {}
    total = 0
    order = ['shared'] + CIVS + ['gen']
    for group in sorted(groups, key=lambda g: order.index(g) if g in order else 99):
        uniq = {}
        keyhash = {}
        for key, fr in groups[group]:
            hsh = hashlib.sha1(fr.a.tobytes() + str(fr.a.shape).encode()).hexdigest()
            uniq.setdefault(hsh, fr.a)
            keyhash[key] = hsh
        pages = pack_group([(h, a.shape[1], a.shape[0]) for h, a in uniq.items()])
        where = {}
        for pi, (pos, ph) in enumerate(pages):
            name = group if pi == 0 else '%s%d' % (group, pi + 1)
            ph = min(ATLAS_MAX, (ph + 3) // 4 * 4)
            used_w = max(x + uniq[h].shape[1] + PAD for h, (x, y) in pos.items())
            pw = min(ATLAS_MAX, (used_w + 3) // 4 * 4)
            sheet = np.zeros((ph, pw, 4), np.uint8)
            for hsh, (x, y) in pos.items():
                a = uniq[hsh]
                h, w = a.shape[:2]
                ext = np.pad(a, ((1, 1), (1, 1), (0, 0)), mode='edge')
                sheet[y - 1:y + h + 1, x - 1:x + w + 1] = ext
                where[hsh] = (name, x, y)
            fn = name + '.png'
            path = os.path.join(outdir, fn)
            to_img(sheet).save(path, optimize=True)
            total += os.path.getsize(path)
            atlases[name] = {'file': fn, 'w': pw, 'h': ph, 'team': group in team_groups,
                             'civ': group if group in CIVS else 'x', 'bytes': os.path.getsize(path)}
        for key, fr in groups[group]:
            name, x, y = where[keyhash[key]]
            frames[key] = {'a': name, 'x': x, 'y': y, 'w': int(fr.a.shape[1]), 'h': int(fr.a.shape[0]),
                           'ox': round(fr.px, 1) if fr.px != int(fr.px) else int(fr.px),
                           'oy': round(fr.py, 1) if fr.py != int(fr.py) else int(fr.py)}
    return atlases, frames, total


# --------------------------------------------------------------------------------------------------
# poster + debug
# --------------------------------------------------------------------------------------------------
def write_poster(src, path):
    W, H = 1280, 720
    canvas = paint.paper(W, H)
    rel = 'ref/final/map-terrain-black-forest.png'
    ok = False
    if src.exists(rel):
        with Image.open(src.p(rel)) as im:
            board = np.array(im.convert('RGB'))
        if board.shape[0] >= 880:
            a = key_smooth(board[0:880], tol_flood=12, tol_glob=0)
            bb = bbox_of(a, 60)
            if bb:
                a = a[bb[1]:bb[3], bb[0]:bb[2]]
                s = min((W - 150) / float(a.shape[1]), (H - 70) / float(a.shape[0]))
                a = paint.soften_alpha(scale_by(a, s))
                x, y = (W - a.shape[1]) // 2, (H - a.shape[0]) // 2
                paste(canvas, paint.shadow_of(a, 14, (60, 48, 36), 0.35), x - 28 + 6, y - 28 + 16)
                paste(canvas, a, x, y)
                ok = True
    if not ok:
        src.hole('poster: reference board missing, plain paper poster written')
    to_img(canvas).convert('RGB').save(path, optimize=True)
    src.note('poster', rel if ok else 'painted')


def write_debug(out, index, outdir, dbg):
    os.makedirs(dbg, exist_ok=True)
    F = out.frames

    def blit(dst, key, x, y, scale=None):
        if key not in F:
            return
        fr = F[key][1]
        s = scale if scale is not None else out.meta.get(key, {}).get('scale', 1.0)
        f2 = fr.scaled(s) if abs(s - 1) > 1e-3 else fr
        paste(dst, f2.a, x - f2.px, y - f2.py)

    # 1. scene: terrain + buildings + units, using pivots/scales exactly like the renderer should
    rng = np.random.RandomState(3)
    N = 40
    W, H = N * 64 + 64, N * 32 + 260
    scene = np.zeros((H, W, 4), np.uint8)
    scene[...] = (40, 40, 44, 255)
    ox, oy = W // 2, 200

    def c2p(x, y):
        return ox + (x - y) * 32, oy + (x + y) * 16

    def tt(x, y):
        if 30 <= y <= 33:
            return 'deep' if 8 < x < 30 else 'shallows'
        if y in (28, 29, 34):
            return 'shallows' if y == 29 else 'shore'
        if x >= 33:
            return 'forest'
        if x in (15, 16):
            return 'dirt'
        return 'meadow'
    for y in range(N):
        for x in range(N):
            t = tt(x, y)
            n = out.meta.get('t/' + t, {}).get('variants', 1)
            px, py = c2p(x + 0.5, y + 0.5)
            blit(scene, 't/%s/%d' % (t, rng.randint(n)), px, py, 1.0)
    things = []
    kinds = ['town', 'house', 'barracks', 'range', 'stable', 'smith', 'market', 'monastery', 'castle', 'special',
             'tower', 'wonder']
    for ci, civ in enumerate(CIVS[:2] if False else CIVS):
        for ki, k in enumerate(kinds):
            if (ki + ci) % 2:
                continue
            size = BUILD_SIZE[k]
            bx, by = 1 + (ki // 2) * 5.5, 1 + ci * 6
            things.append((bx + size / 2.0, by + size / 2.0, 'b/%s/%s' % (civ, k), size))
    for i, k in enumerate(['b/x/mill', 'b/x/lumbercamp', 'b/x/minecamp', 'b/x/farm', 'b/br/house/foundation',
                           'b/br/house/build50', 'b/br/house/damaged', 'b/br/house/rubble', 'b/x/foundation/2',
                           'b/x/rubble/2']):
        things.append((2 + i * 3, 26, k, 2))
    things.append((3, 37, 'b/x/foundation/3', 3))
    things.append((8, 37, 'b/x/foundation/4', 4))
    things.append((13, 36.5, 'b/x/rubble/3', 3))
    things.append((17, 36.5, 'b/x/foundation/1', 1))
    things.append((19, 36.5, 'b/x/rubble/1', 1))
    things.append((23.5, 37, 'b/br/town/foundation', 4))
    for i in range(110):
        x, y = 33.2 + rng.rand() * 6.5, rng.rand() * 27
        things.append((x, y, 'r/tree-%s/%d' % ('pine' if i % 3 else 'oak', rng.randint(4)), 0))
    for i, k in enumerate(['r/berries', 'r/gold', 'r/stone', 'a/deer/e', 'a/boar/se', 'a/sheep/s',
                           'a/deer/ne', 'a/sheep/walk/e/2', 'a/boar/n', 'a/deer/s']):
        things.append((31.5, 2 + i * 2.2, k, 0))
    things.append((15, 31.5, 'r/fish', 0))
    lines = FOOT_ROWS + SIEGE
    for i, line in enumerate(lines):
        for j, civ in enumerate(CIVS):
            d = ['s', 'se', 'e', 'ne', 'n'][(i + j) % 5]
            anim = ['idle', 'walk', 'attack'][(i + j) % 3]
            things.append((27.5 + j * 1.2, 2 + i * 1.6, 'u/%s/%s/%s/%s/0' % (civ, line, anim, d), 0))
    img = to_img(scene)
    dr = ImageDraw.Draw(img)
    for x, y, key, size in things:
        if size:
            h = size / 2.0
            dr.polygon([c2p(x - h, y - h), c2p(x + h, y - h), c2p(x + h, y + h), c2p(x - h, y + h)],
                       outline=(255, 255, 255, 255))
    scene = np.array(img)
    for x, y, key, size in sorted(things, key=lambda t: t[0] + t[1]):
        px, py = c2p(x, y)
        blit(scene, key, px, py)
    to_img(scene).convert('RGB').save(os.path.join(dbg, 'scene.png'))
    for nm, box in [('scene_a', (W // 2 - 1300, 150, W // 2 + 100, 1000)), ('scene_b', (W // 2 - 300, 150, W // 2 + 1100, 1000)),
                    ('scene_c', (W // 2 - 1200, 850, W // 2 + 200, 1560)), ('scene_d', (W // 2 - 100, 700, W // 2 + 1300, 1500))]:
        to_img(scene).convert('RGB').crop(box).save(os.path.join(dbg, nm + '.png'))

    # 2. unit sheets per civ: rows = line, cols = dir x (idle, walk mid, attack mid) with pivot crosshair
    for civ in CIVS:
        cw, chh = 74, 100
        cols = 5 * 4
        img = np.zeros((len(lines) * chh, cols * cw, 4), np.uint8)
        img[...] = (112, 124, 92, 255)
        for r, line in enumerate(lines):
            for di, d in enumerate(['s', 'se', 'e', 'ne', 'n']):
                picks = [('idle', 0), ('walk', 2), ('walk', 5), ('attack', 4)]
                for ci, (anim, fi) in enumerate(picks):
                    ks = out.anims.get('u/%s/%s/%s/%s' % (civ, line, anim, d), [])
                    if not ks:
                        continue
                    k = ks[min(fi, len(ks) - 1)]
                    x, y = (di * 4 + ci) * cw + cw // 2, r * chh + chh - 14
                    img[y, x - 12:x + 12] = (255, 255, 255, 255)
                    blit(img, k, x, y, 1.0)
        to_img(img).convert('RGB').save(os.path.join(dbg, 'units_%s.png' % civ))

    # 3. buildings on dark + light backgrounds (halo check)
    keys = sorted(k for k in F if k.startswith('b/'))
    cw, chh = 250, 230
    cols = 7
    rows = (len(keys) + cols - 1) // cols
    img = np.zeros((rows * chh, cols * cw, 4), np.uint8)
    for i, k in enumerate(keys):
        x0, y0 = (i % cols) * cw, (i // cols) * chh
        img[y0:y0 + chh, x0:x0 + cw] = (36, 40, 52, 255) if (i // cols) % 2 == 0 else (150, 160, 110, 255)
        fr = F[k][1]
        blit(img, k, x0 + cw // 2 - fr.a.shape[1] / 2 + fr.px, y0 + chh // 2 - fr.a.shape[0] / 2 + fr.py, 1.0)
    to_img(img).convert('RGB').save(os.path.join(dbg, 'buildings.png'))

    # 4. shared misc (resources/animals/ui) at 2x on dark
    keys = sorted(k for k in F if k.split('/')[0] in ('r', 'ui') or (k.startswith('a/') and '/walk/' not in k))
    cw, chh = 110, 110
    cols = 12
    rows = (len(keys) + cols - 1) // cols
    img = np.zeros((rows * chh, cols * cw, 4), np.uint8)
    img[...] = (36, 40, 52, 255)
    for i, k in enumerate(keys):
        fr = F[k][1]
        x0, y0 = (i % cols) * cw, (i // cols) * chh
        a = fr.a
        if a.shape[1] > cw - 6 or a.shape[0] > chh - 6:
            a = scale_by(a, min((cw - 6.0) / a.shape[1], (chh - 6.0) / a.shape[0]))
        paste(img, a, x0 + (cw - a.shape[1]) // 2, y0 + (chh - a.shape[0]) // 2)
    to_img(img).convert('RGB').save(os.path.join(dbg, 'misc.png'))


# --------------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--src', default='/workspace/pixellab-burn/rts')
    ap.add_argument('--out', default='public/assets')
    ap.add_argument('--debug', default=None, help='write debug contact sheets to this folder (outside the repo)')
    args = ap.parse_args()
    t0 = time.time()
    outdir = os.path.abspath(args.out)
    os.makedirs(outdir, exist_ok=True)
    src = Src(os.path.abspath(args.src))
    out = Out()

    build_units(src, out, args.debug)
    stage_src = build_buildings(src, out)
    build_generic_stages(src, out, stage_src)
    build_terrain(src, out)
    res_imgs = build_resources(src, out)
    build_animals(src, out)
    ui_imgs = build_ui(src, out, outdir)
    house = out.frames.get('b/br/house', (None, None))[1]
    build_camps(src, out, res_imgs, ui_imgs, house.a if house else None)

    # stale atlas pages from an earlier run
    for fn in os.listdir(outdir):
        if re.match(r'^(shared|gen|br|sp|ch|az)\d*\.png$', fn):
            os.remove(os.path.join(outdir, fn))
    atlases, frames, total = write_atlases(out, outdir, team_groups=set(CIVS) | {'gen'})
    n_icons = write_icons(out, outdir)
    write_poster(src, os.path.join(os.path.dirname(outdir), 'poster.png'))

    index = {'atlases': atlases, 'frames': frames, 'anims': out.anims,
             'meta': {k: out.meta[k] for k in sorted(out.meta)}}
    with open(os.path.join(outdir, 'index.json'), 'w', encoding='utf-8') as fh:
        json.dump(index, fh, separators=(',', ':'), sort_keys=True)
    if args.debug:
        write_debug(out, index, outdir, args.debug)

    # ---- report
    print('== sources ==')
    bysrc = {}
    for key, tag, note in src.log:
        bysrc.setdefault(tag, []).append(key)
        print('  %-28s <- %s%s' % (key, tag, ('   [%s]' % note) if note else ''))
    print('== source totals ==')
    for tag in sorted(bysrc):
        print('  %4d  %s' % (len(bysrc[tag]), tag))
    print('== holes / fallbacks / placeholders (%d) ==' % len(src.holes))
    for h in src.holes:
        print('  - ' + h)
    print('== counts ==')
    for cat in sorted(out.counts):
        print('  %5d  %s' % (out.counts[cat], cat))
    print('  %5d  frame keys total, %d anims, %d loose icons' % (len(frames), len(out.anims), n_icons))
    print('== atlases ==')
    for name, a in atlases.items():
        print('  %-7s %4dx%-4d team=%-5s %8d bytes' % (name, a['w'], a['h'], a['team'], a['bytes']))
    print('  total atlas bytes: %d (%.2f MB)   index.json: %d bytes' % (
        total, total / 1048576.0, os.path.getsize(os.path.join(outdir, 'index.json'))))
    print('done in %.1fs' % (time.time() - t0))


if __name__ == '__main__':
    main()
