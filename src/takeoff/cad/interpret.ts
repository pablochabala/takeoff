import type { CadDrawing, CadInsert, Seg } from './dxf';

// Turns AutoCAD geometry into building figures. How a plan is drawn, and how it is read back:
//   • A wall is two parallel lines, one per face; the distance between them is the thickness.
//   • A door or window interrupts both faces, so the two wall pieces either side are one wall with an opening.
//   • At a junction a face stops at the crossing wall, so each centre line runs on to the next centre line.
//   • External walls have the outside on one side; walls with rooms on both sides are internal.

export type CadRole = 'wall' | 'foundation' | 'door' | 'window' | 'roof' | 'column' | 'dimension' | 'text' | 'hatch' | 'services' | 'furniture' | 'other';

export type CadOpening = { tag: string; kind: 'door' | 'window'; w: number | null; h: number | null; count: number };

/** Figures measured from the CAD walls, in metres. */
export type CadFacts = {
  units: string;
  /** Set when the file's unit setting did not fit the drawing and was corrected. */
  unitsNote?: string;
  layers: Array<{ name: string; role: CadRole; count: number }>;
  plan: null | {
    L: number;
    W: number;
    t: number;
    ti: number;
    extLen: number;
    intLen: number;
    area: number;
    /** True when the external walls form a closed outline, so area and girth are measured. */
    closed: boolean;
    /** False when no wall layer was found and parallel lines were used instead. */
    fromWallLayer: boolean;
  };
  openings: CadOpening[];
  /** Dimensions whose text was typed over and disagrees with the geometry. */
  overridden: string[];
  skipped: Record<string, number>;
};

const ROLES: Array<[CadRole, RegExp]> = [
  ['dimension', /dim/i],
  ['hatch', /hatch|patt|fill|poch/i],
  ['text', /text|note|anno|title|label|symb|tag/i],
  ['foundation', /found|footing|fdn|strip/i],
  ['door', /door|(^|[^a-z])dr([^a-z]|$)/i],
  ['window', /window|glaz|(^|[^a-z])(win|wdw?)([^a-z]|$)/i],
  ['roof', /roof|truss|purlin|rafter|ceil/i],
  ['services', /plumb|sanit|sewer|drain|elec|light|water|hvac|fixture/i],
  ['furniture', /furn|fitting|appl|tree|plant|car/i],
  ['column', /col(umn|s)?($|[^ou])/i],
  ['wall', /wall|brick|block|mason/i],
];
export function layerRole(name: string): CadRole {
  return ROLES.find(([, re]) => re.test(name))?.[0] ?? 'other';
}

const UNIT: Record<number, [string, number]> = { 1: ['inches', 0.0254], 2: ['feet', 0.3048], 4: ['millimetres', 0.001], 5: ['centimetres', 0.01], 6: ['metres', 1] };

/** Metres per drawing unit. Files are often saved with the wrong unit setting, so it is checked against the sizes. */
export function metresPerUnit(d: CadDrawing): { k: number; name: string; note?: string } {
  const dims = d.dims.filter((x) => x.linear).map((x) => x.value);
  let max = dims.length ? Math.max(...dims) : 0;
  if (!max) {
    const xs = d.segs.flatMap((s) => [s.x1, s.x2]).sort((a, b) => a - b);
    max = xs.length ? xs[Math.floor(xs.length * 0.98)] - xs[Math.floor(xs.length * 0.02)] : 0;
  }
  // The longest dimension on a building drawing is a few metres up to a couple of hundred.
  const fits = (k: number) => max * k >= 2 && max * k <= 200;
  const set = UNIT[d.insunits];
  if (set && fits(set[1])) return { k: set[1], name: set[0] };
  const guess = [4, 6, 5, 1, 2].map((c) => UNIT[c]).find(([, k]) => fits(k)) ?? UNIT[4];
  return {
    k: guess[1],
    name: guess[0],
    note: set ? `The file says ${set[0]}, but the sizes only make sense in ${guess[0]}, so ${guess[0]} was used.` : `The file has no unit setting; ${guess[0]} fits the sizes.`,
  };
}

// ── Walls ──────────────────────────────────────────────
/** A wall as a centre line: direction `a`, offset `d` from the origin, running s0 → s1, thickness t. */
type Strip = { a: number; d: number; s0: number; s1: number; t: number };
type Face = { a: number; d: number; s0: number; s1: number };

const T_MIN = 0.07;
const T_MAX = 0.45;
const MAX_OPENING = 4.5;

const STEP = Math.PI / 1800; // 0.1°

const dir = (a: number): [number, number] => [Math.cos(a), Math.sin(a)];
const pointOn = (w: Strip, s: number): [number, number] => {
  const [ux, uy] = dir(w.a);
  return [ux * s - uy * w.d, uy * s + ux * w.d];
};

/** Lines → wall faces: grouped by direction and offset, with touching pieces joined. */
function faces(segs: Seg[]): Face[] {
  const out: Face[] = [];
  for (const g of segs) {
    const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1);
    if (len < 0.04) continue;
    let a = Math.atan2(g.y2 - g.y1, g.x2 - g.x1);
    if (a < -0.002) a += Math.PI;
    if (a >= Math.PI - 0.002) a -= Math.PI;
    a = Math.round(a / STEP) * STEP;
    const [ux, uy] = dir(a);
    const s1 = ux * g.x1 + uy * g.y1;
    const s2 = ux * g.x2 + uy * g.y2;
    out.push({ a, d: (-uy * g.x1 + ux * g.y1 - uy * g.x2 + ux * g.y2) / 2, s0: Math.min(s1, s2), s1: Math.max(s1, s2) });
  }
  out.sort((p, q) => p.a - q.a || p.d - q.d || p.s0 - q.s0);
  const joined: Face[] = [];
  for (const f of out) {
    const hit = joined.slice(-40).find((j) => Math.abs(j.a - f.a) < 0.003 && Math.abs(j.d - f.d) < 0.004 && f.s0 <= j.s1 + 0.004 && f.s1 >= j.s0 - 0.004);
    if (hit) {
      hit.s0 = Math.min(hit.s0, f.s0);
      hit.s1 = Math.max(hit.s1, f.s1);
    } else joined.push({ ...f });
  }
  return joined;
}

/** Pair each face with the nearest parallel face a wall's thickness away. */
function pairWalls(fs: Face[]): Strip[] {
  const strips: Strip[] = [];
  for (let i = 0; i < fs.length; i++) {
    let free: Array<[number, number]> = [[fs[i].s0, fs[i].s1]];
    for (let j = i + 1; j < fs.length && free.length; j++) {
      if (fs[j].a - fs[i].a > 0.003) break;
      const t = fs[j].d - fs[i].d;
      if (t > T_MAX) break;
      if (t < T_MIN) continue;
      const next: Array<[number, number]> = [];
      for (const [p, q] of free) {
        const lo = Math.max(p, fs[j].s0);
        const hi = Math.min(q, fs[j].s1);
        // Shorter than it is thick: that is a door jamb or a wall end, not a wall.
        if (hi - lo <= t * 1.05) {
          next.push([p, q]);
          continue;
        }
        strips.push({ a: fs[i].a, d: (fs[i].d + fs[j].d) / 2, s0: lo, s1: hi, t });
        if (lo - p > 0.04) next.push([p, lo]);
        if (q - hi > 0.04) next.push([hi, q]);
      }
      free = next;
    }
  }
  return strips;
}

type Gap = { kind: 'door' | 'window'; w: number; x: number; y: number; insert: CadInsert | null };
type Mark = { x: number; y: number; kind: 'door' | 'window'; insert: CadInsert | null };

/** Join wall pieces broken by a crossing wall or by a door or window. */
function joinStrips(strips: Strip[], marks: Mark[]): { walls: Strip[]; gaps: Gap[] } {
  const gaps: Gap[] = [];
  const list = [...strips].sort((p, q) => p.a - q.a || p.s0 - q.s0);
  const walls: Strip[] = [];
  for (const s of list) {
    let joined = false;
    for (const w of walls) {
      if (Math.abs(w.a - s.a) > 0.003 || Math.abs(w.d - s.d) > 0.03 || Math.abs(w.t - s.t) > 0.03) continue;
      const gap = s.s0 - w.s1;
      if (gap > MAX_OPENING || s.s1 < w.s0) continue;
      if (gap > T_MAX) {
        const [ux, uy] = dir(w.a);
        const near = marks
          .map((m) => ({ m, s: ux * m.x + uy * m.y, off: Math.abs(-uy * m.x + ux * m.y - w.d) }))
          .filter((o) => o.s >= w.s1 - 0.3 && o.s <= s.s0 + 0.3 && o.off <= 0.6)
          .sort((p, q) => p.off - q.off)[0];
        if (!near) continue; // a real break, e.g. an open passage
        const [x, y] = pointOn(w, (w.s1 + s.s0) / 2);
        gaps.push({ kind: near.m.kind, w: gap, x, y, insert: near.m.insert });
      }
      w.s1 = Math.max(w.s1, s.s1);
      w.s0 = Math.min(w.s0, s.s0);
      joined = true;
      break;
    }
    if (!joined) walls.push({ ...s });
  }
  return { walls, gaps };
}

/** Where wall `o` crosses wall `w`, as a distance along each. */
function crossing(w: Strip, o: Strip): { s: number; r: number; sin: number } | null {
  const sin = Math.sin(o.a - w.a);
  if (Math.abs(sin) < 0.17) return null;
  const cos = Math.cos(o.a - w.a);
  return { s: (w.d * cos - o.d) / sin, r: (w.d - o.d * cos) / sin, sin: Math.abs(sin) };
}

/** Run each wall end on to the centre line of the wall it meets. */
function extendEnds(walls: Strip[]): Strip[] {
  return walls.map((w) => {
    const out = { ...w };
    for (const o of walls) {
      const c = crossing(w, o);
      if (!c || c.r < o.s0 - w.t - 0.05 || c.r > o.s1 + w.t + 0.05) continue;
      const reach = o.t / 2 / c.sin + 0.05;
      if (Math.abs(c.s - w.s0) <= reach) out.s0 = c.s;
      if (Math.abs(c.s - w.s1) <= reach) out.s1 = c.s;
    }
    return out;
  });
}

/** Group walls that belong to one drawn view (a sheet of model space often holds several plans). */
function cluster(walls: Strip[]): Strip[][] {
  const box = walls.map((w) => {
    const [x0, y0] = pointOn(w, w.s0);
    const [x1, y1] = pointOn(w, w.s1);
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  });
  const parent = walls.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < walls.length; i++)
    for (let j = i + 1; j < walls.length; j++) {
      const gx = Math.max(box[i][0], box[j][0]) - Math.min(box[i][2], box[j][2]);
      const gy = Math.max(box[i][1], box[j][1]) - Math.min(box[i][3], box[j][3]);
      if (gx < 1.5 && gy < 1.5) parent[find(i)] = find(j);
    }
  const groups = new Map<number, Strip[]>();
  walls.forEach((w, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), w]));
  return [...groups.values()];
}

const bounds = (walls: Strip[]) => {
  const p = walls.flatMap((w) => [pointOn(w, w.s0), pointOn(w, w.s1)]);
  return [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))] as const;
};

const commonThickness = (parts: Array<{ t: number; len: number }>) => {
  const by = new Map<number, number>();
  for (const p of parts) {
    const k = Math.round(p.t * 200) / 200; // nearest 5 mm
    by.set(k, (by.get(k) ?? 0) + p.len);
  }
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
};

/** Split walls into external and internal, and measure the outline. */
function measureOutline(walls: Strip[]) {
  const [x0, y0, x1, y1] = bounds(walls);
  const cell = Math.max(0.05, Math.max(x1 - x0, y1 - y0) / 900);
  const nx = Math.ceil((x1 - x0) / cell) + 9;
  const ny = Math.ceil((y1 - y0) / cell) + 9;
  const grid = new Uint8Array(nx * ny); // 1 = wall, 2 = outside
  const ix = (x: number) => Math.round((x - x0) / cell) + 4;
  const iy = (y: number) => Math.round((y - y0) / cell) + 4;
  for (const w of walls) {
    const n = Math.ceil((w.s1 - w.s0) / (cell / 3));
    for (let k = 0; k <= n; k++) {
      const [x, y] = pointOn(w, w.s0 + ((w.s1 - w.s0) * k) / Math.max(1, n));
      const p = ix(x) + iy(y) * nx;
      grid[p] = 1;
      grid[p + 1] = 1; // two cells wide, so the outside cannot leak through a diagonal step
    }
  }
  const stack = [0];
  grid[0] = 2;
  while (stack.length) {
    const p = stack.pop()!;
    const cx = p % nx;
    for (const q of [cx > 0 ? p - 1 : -1, cx < nx - 1 ? p + 1 : -1, p - nx, p + nx]) {
      if (q < 0 || q >= grid.length || grid[q]) continue;
      grid[q] = 2;
      stack.push(q);
    }
  }
  const outside = (x: number, y: number) => grid[Math.min(nx - 1, Math.max(0, ix(x))) + Math.min(ny - 1, Math.max(0, iy(y))) * nx] === 2;

  const ext: Array<{ t: number; len: number }> = [];
  const int: Array<{ t: number; len: number }> = [];
  const extPts: Array<[number, number]> = [];
  let area = 0;
  for (const w of walls) {
    // A wall can be external for part of its length only, so test it between junctions.
    const cuts = [w.s0, w.s1];
    for (const o of walls) {
      const c = crossing(w, o);
      if (c && c.s > w.s0 + 0.01 && c.s < w.s1 - 0.01 && c.r > o.s0 - 0.05 && c.r < o.s1 + 0.05) cuts.push(c.s);
    }
    cuts.sort((a, b) => a - b);
    const [ux, uy] = dir(w.a);
    for (let k = 1; k < cuts.length; k++) {
      const len = cuts[k] - cuts[k - 1];
      if (len < 0.01) continue;
      const [mx, my] = pointOn(w, (cuts[k] + cuts[k - 1]) / 2);
      const off = cell * 3.5;
      const left = outside(mx - uy * off, my + ux * off);
      const right = outside(mx + uy * off, my - ux * off);
      if (left !== right) {
        ext.push({ t: w.t, len });
        extPts.push(pointOn(w, cuts[k - 1]), pointOn(w, cuts[k]));
        // Area from the boundary (divergence theorem): ½ Σ (offset along the outward normal × length).
        const sgn = left ? 1 : -1;
        area += 0.5 * sgn * ((mx - x0) * -uy + (my - y0) * ux) * len;
      } else int.push({ t: w.t, len });
    }
  }
  const sum = (l: Array<{ len: number }>) => l.reduce((s, p) => s + p.len, 0);
  return { ext, int, extLen: sum(ext), intLen: sum(int), area, extPts };
}

// ── Doors and windows ──────────────────────────────────
const SIZE_RE = /(\d{3,4})\s*(?:mm)?\s*[xX×*/]\s*(\d{3,4})/;

function kindOf(name: string, layer: string, attrs: Record<string, string>): 'door' | 'window' | null {
  const tag = attrs.TAG ?? attrs.MARK ?? attrs.NO ?? attrs.NUMBER ?? '';
  const s = `${name} ${tag}`;
  if (/door|(^|[^a-z])dr?[-_ ]?\d/i.test(s)) return 'door';
  if (/window|(^|[^a-z])w(in|dw?)?[-_ ]?\d/i.test(s)) return 'window';
  const r = layerRole(layer);
  return r === 'door' || r === 'window' ? r : null;
}

const toMetres = (s: string | undefined, k: number): number | null => {
  const n = parseFloat((s ?? '').replace(',', '.'));
  if (!(n > 0)) return null;
  return n >= 100 ? n / 1000 : n <= 10 ? n : n * k;
};

/** Read one opening's tag and size from its attributes, block name or shape. */
function describe(i: CadInsert, kind: 'door' | 'window', k: number, gapW: number | undefined) {
  const a = i.attrs;
  const any = (...keys: string[]) => keys.map((x) => a[x]).find(Boolean);
  const size = [...Object.values(a), i.name].map((s) => s.match(SIZE_RE)).find(Boolean);
  const tagAttr = any('TAG', 'MARK', 'NO', 'NUMBER', 'REF', kind === 'door' ? 'DOOR' : 'WINDOW');
  const tag = tagAttr || (/^\*/.test(i.name) ? (kind === 'door' ? 'Door' : 'Window') : i.name);
  const shape = i.box ? Math.max(i.box[2] - i.box[0], i.box[3] - i.box[1]) : null;
  const w = (size ? +size[1] / 1000 : null) ?? toMetres(any('WIDTH', 'W'), k) ?? (gapW ? Math.round(gapW * 1000) / 1000 : null) ?? (shape && shape >= 0.4 && shape <= MAX_OPENING ? Math.round(shape * 20) / 20 : null);
  const h = (size ? +size[2] / 1000 : null) ?? toMetres(any('HEIGHT', 'H'), k);
  return { tag, w, h };
}

/** Direction most of the walls run in, between 0 and 90°. */
function mainAngle(segs: Seg[]): number {
  const by = new Map<number, { len: number; sum: number }>();
  for (const g of segs) {
    const len = Math.hypot(g.x2 - g.x1, g.y2 - g.y1);
    if (len < 0.3) continue;
    const a = ((Math.atan2(g.y2 - g.y1, g.x2 - g.x1) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
    const signed = a > Math.PI / 2 - STEP ? a - Math.PI / 2 : a; // 89.99° and 0.01° are the same direction
    const key = Math.round(signed / (5 * STEP));
    const b = by.get(key) ?? { len: 0, sum: 0 };
    b.len += len;
    b.sum += signed * len;
    by.set(key, b);
  }
  const best = [...by.values()].sort((p, q) => q.len - p.len)[0];
  return best ? best.sum / best.len : 0;
}

// ── Whole drawing ──────────────────────────────────────
export function interpret(d: CadDrawing): CadFacts {
  const u = metresPerUnit(d);
  const k = u.k;
  // Work in metres along the building's own axes, close to the origin (site coordinates can be huge).
  const onWalls = d.segs.filter((s) => !s.dim && !s.curve && layerRole(s.layer) === 'wall');
  const ref = onWalls.length ? onWalls : d.segs;
  const turn = mainAngle(ref.map((s) => ({ ...s, x1: s.x1 * k, y1: s.y1 * k, x2: s.x2 * k, y2: s.y2 * k })));
  const [cos, sin] = dir(-turn);
  const [ox, oy] = ref.length ? [ref[0].x1, ref[0].y1] : [0, 0];
  const local = (x: number, y: number): [number, number] => [(cos * (x - ox) - sin * (y - oy)) * k, (sin * (x - ox) + cos * (y - oy)) * k];
  const segs = d.segs.map((s) => {
    const [x1, y1] = local(s.x1, s.y1);
    const [x2, y2] = local(s.x2, s.y2);
    return { ...s, x1, y1, x2, y2 };
  });
  const inserts = d.inserts.map((i) => {
    const [x, y] = local(i.x, i.y);
    if (!i.box) return { ...i, x, y };
    const [mx, my] = local((i.box[0] + i.box[2]) / 2, (i.box[1] + i.box[3]) / 2);
    const hw = ((i.box[2] - i.box[0]) * k) / 2;
    const hh = ((i.box[3] - i.box[1]) * k) / 2;
    return { ...i, x, y, box: [mx - hw, my - hh, mx + hw, my + hh] as [number, number, number, number] };
  });

  const counts = new Map<string, number>();
  for (const s of segs) if (!s.dim) counts.set(s.layer, (counts.get(s.layer) ?? 0) + 1);
  const layers = [...counts.entries()].map(([name, count]) => ({ name, role: layerRole(name), count })).sort((a, b) => b.count - a.count);

  const overridden = d.dims
    .filter((x) => x.linear && x.override && x.override !== '<>')
    .flatMap((x) => {
      const typed = x.override.replace(/[\s,]/g, '').match(/^(\d+(?:\.\d+)?)(m|mm)?$/i);
      if (!typed) return [];
      const real = x.value * k;
      const asM = [+typed[1], +typed[1] / 1000];
      return asM.some((v) => Math.abs(v - real) / real < 0.01) ? [] : [`${x.override} (drawn ${Math.round(real * 1000)})`];
    });

  const facts: CadFacts = { units: u.name, unitsNote: u.note, layers, plan: null, openings: [], overridden: [...new Set(overridden)].slice(0, 12), skipped: d.skipped };

  // ── Door and window positions ──
  const openInserts = inserts.map((i) => ({ i, kind: kindOf(i.name, i.layer, i.attrs) })).filter((o): o is { i: CadInsert; kind: 'door' | 'window' } => !!o.kind);
  const marks: Mark[] = [
    ...openInserts.map(({ i, kind }) => ({ x: i.box ? (i.box[0] + i.box[2]) / 2 : i.x, y: i.box ? (i.box[1] + i.box[3]) / 2 : i.y, kind, insert: i as CadInsert | null })),
    ...openInserts.map(({ i, kind }) => ({ x: i.x, y: i.y, kind, insert: i as CadInsert | null })),
    // Doors and windows drawn as plain lines on their own layer.
    ...segs.filter((s) => !s.block && !s.dim).flatMap((s) => {
      const r = layerRole(s.layer);
      return r === 'door' || r === 'window' ? [{ x: (s.x1 + s.x2) / 2, y: (s.y1 + s.y2) / 2, kind: r, insert: null }] : [];
    }),
  ];

  // ── Walls ──
  const usable = segs.filter((s) => !s.dim && !s.curve);
  let wallSegs = usable.filter((s) => layerRole(s.layer) === 'wall');
  const fromWallLayer = wallSegs.length >= 8;
  if (!fromWallLayer) wallSegs = usable.filter((s) => layerRole(s.layer) === 'other' && !s.block);
  const { walls, gaps } = joinStrips(pairWalls(faces(wallSegs)), marks);
  if (!walls.length) return facts;

  const groups = cluster(extendEnds(walls)).filter((g) => g.reduce((s, w) => s + w.s1 - w.s0, 0) >= 8);
  if (!groups.length) return facts;
  const titles = d.texts.filter((t) => /FLOOR\s*PLAN|GROUND\s*FLOOR/i.test(t.s)).map((t) => local(t.x, t.y));
  const ranked = groups
    .map((g) => {
      const b = bounds(g);
      const away = (x: number, y: number) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3]));
      return {
        g,
        b,
        title: titles.length ? Math.min(...titles.map(([x, y]) => away(x, y))) : 0,
        openings: openInserts.filter(({ i }) => away(i.x, i.y) < 1).length,
        len: g.reduce((s, w) => s + w.s1 - w.s0, 0),
      };
    })
    .sort((a, b) => (titles.length ? a.title - b.title : 0) || b.openings - a.openings || b.len - a.len);
  const best = ranked[0];
  const o = measureOutline(best.g);
  const [bx0, by0, bx1, by1] = o.extPts.length
    ? [Math.min(...o.extPts.map((p) => p[0])), Math.min(...o.extPts.map((p) => p[1])), Math.max(...o.extPts.map((p) => p[0])), Math.max(...o.extPts.map((p) => p[1]))]
    : best.b;
  const closed = o.extLen >= 1.9 * (bx1 - bx0 + by1 - by0) && o.area > 4;
  const t = commonThickness(closed ? o.ext : [...o.ext, ...o.int]);
  const ti = commonThickness(o.int) || t;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const L = Math.max(bx1 - bx0, by1 - by0) + t;
  const W = Math.min(bx1 - bx0, by1 - by0) + t;
  const extLen = closed ? o.extLen : 2 * (L + W) - 4 * t;
  facts.plan = {
    L: r3(L),
    W: r3(W),
    t,
    ti,
    extLen: r3(extLen),
    intLen: r3(Math.max(0, o.extLen + o.intLen - extLen)),
    area: r3(closed ? o.area + (o.extLen * t) / 2 + t * t : L * W),
    closed,
    fromWallLayer,
  };

  // ── Openings on the chosen plan ──
  const inPlan = (x: number, y: number) => x > best.b[0] - 1 && x < best.b[2] + 1 && y > best.b[1] - 1 && y < best.b[3] + 1;
  const list: Array<Omit<CadOpening, 'count'>> = openInserts
    .filter(({ i }) => inPlan(i.x, i.y))
    .map(({ i, kind }) => ({ kind, ...describe(i, kind, k, gaps.find((g) => g.insert === i)?.w) }));
  for (const g of gaps) if (!g.insert && inPlan(g.x, g.y)) list.push({ kind: g.kind, tag: g.kind === 'door' ? 'Door' : 'Window', w: Math.round(g.w * 1000) / 1000, h: null });
  for (const x of list) {
    const same = facts.openings.find((y) => y.kind === x.kind && y.tag === x.tag && y.w === x.w && y.h === x.h);
    if (same) same.count++;
    else facts.openings.push({ ...x, count: 1 });
  }
  facts.openings.sort((a, b) => a.kind.localeCompare(b.kind) || a.tag.localeCompare(b.tag, undefined, { numeric: true }));
  return facts;
}
