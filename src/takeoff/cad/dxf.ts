// Minimal reader for AutoCAD DXF files (group codes per Autodesk's DXF Reference).
//
// How AutoCAD stores a building, and what this file does about it:
//   • A DXF is pairs of lines: a group code, then its value. Code 0 starts each object.
//   • Everything sits on a LAYER (code 8); layers can be off (negative colour) or frozen (flag 1).
//   • Doors and windows are usually BLOCKs placed with INSERT (position, scale, rotation, attributes).
//     Objects drawn on layer "0" inside a block take the layer of the INSERT.
//   • Model space is drawn at real size; paper space (code 67 = 1) holds the printed sheets and is skipped.

export type Seg = { x1: number; y1: number; x2: number; y2: number; layer: string; color: number; curve?: boolean; dim?: boolean; block?: string };
export type CadText = { s: string; x: number; y: number; h: number; a: number; layer: string; dim?: boolean };
export type CadInsert = { name: string; layer: string; x: number; y: number; attrs: Record<string, string>; box: [number, number, number, number] | null };
export type CadDim = { value: number; override: string; linear: boolean };
export type CadDrawing = {
  insunits: number;
  segs: Seg[];
  texts: CadText[];
  inserts: CadInsert[];
  dims: CadDim[];
  /** Object types present but not drawn (hatches, splines, 3D solids…), with counts. */
  skipped: Record<string, number>;
};

type Ent = { type: string; tags: Array<[number, string]>; children: Ent[] };
type Mat = [number, number, number, number, number, number]; // x' = a·x + c·y + e, y' = b·x + d·y + f

const ID: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const at = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const MAX_SEGS = 400_000;

const str = (e: Ent, code: number, dflt = '') => e.tags.find((t) => t[0] === code)?.[1] ?? dflt;
const num = (e: Ent, code: number, dflt = 0) => {
  const v = e.tags.find((t) => t[0] === code)?.[1];
  const n = v === undefined ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : dflt;
};

/** Strip MTEXT formatting codes and %% symbols down to readable text. */
export function cleanText(s: string) {
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\P/g, ' ')
    .replace(/\\S([^;^#/]*)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\[ACcFfHQTWp][^;\\{}]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[uUoO]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDxf(text: string): CadDrawing {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('This is a binary DXF. In AutoCAD use Save As → “AutoCAD DXF” (ASCII) and upload that file.');
  const lines = text.split(/\r\n|\r|\n/);
  const tags: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10);
    if (!Number.isFinite(code)) throw new Error('This DXF file is damaged or incomplete — export it again from AutoCAD.');
    tags.push([code, lines[i + 1].trim()]);
  }
  if (!tags.some((t) => t[0] === 2 && t[1] === 'ENTITIES')) throw new Error('This does not look like an AutoCAD DXF file.');

  // ── Split into sections, then objects ──
  let insunits = 0;
  const hidden = new Set<string>();
  const layerColor = new Map<string, number>();
  const blocks = new Map<string, { x: number; y: number; ents: Ent[] }>();
  const model: Ent[] = [];

  let i = 0;
  const readObjects = (until: string) => {
    const out: Ent[] = [];
    while (i < tags.length && !(tags[i][0] === 0 && tags[i][1] === until)) {
      if (tags[i][0] !== 0) {
        i++;
        continue;
      }
      const e: Ent = { type: tags[i][1], tags: [], children: [] };
      i++;
      while (i < tags.length && tags[i][0] !== 0) e.tags.push(tags[i++]);
      out.push(e);
    }
    return out;
  };
  /** Attach VERTEX and ATTRIB objects to the POLYLINE / INSERT they follow. */
  const nest = (list: Ent[]) => {
    const out: Ent[] = [];
    let owner: Ent | null = null;
    for (const e of list) {
      if (e.type === 'SEQEND') owner = null;
      else if (owner && (e.type === 'VERTEX' || e.type === 'ATTRIB')) owner.children.push(e);
      else {
        out.push(e);
        owner = e.type === 'POLYLINE' || (e.type === 'INSERT' && num(e, 66) === 1) ? e : null;
      }
    }
    return out;
  };

  while (i < tags.length) {
    if (!(tags[i][0] === 0 && tags[i][1] === 'SECTION')) {
      i++;
      continue;
    }
    const name = tags[i + 1]?.[1];
    i += 2;
    if (name === 'HEADER') {
      while (i < tags.length && !(tags[i][0] === 0 && tags[i][1] === 'ENDSEC')) {
        if (tags[i][0] === 9 && tags[i][1] === '$INSUNITS') insunits = parseInt(tags[i + 1]?.[1] ?? '0', 10) || 0;
        i++;
      }
    } else if (name === 'TABLES') {
      for (const e of readObjects('ENDSEC')) {
        if (e.type !== 'LAYER') continue;
        const layer = str(e, 2);
        const color = num(e, 62, 7);
        layerColor.set(layer, Math.abs(color));
        if (color < 0 || (num(e, 70) & 1) === 1) hidden.add(layer);
      }
    } else if (name === 'BLOCKS') {
      let cur: { x: number; y: number; ents: Ent[] } | null = null;
      for (const e of nest(readObjects('ENDSEC'))) {
        if (e.type === 'BLOCK') {
          cur = { x: num(e, 10), y: num(e, 20), ents: [] };
          blocks.set(str(e, 2).toUpperCase(), cur);
        } else if (e.type === 'ENDBLK') cur = null;
        else cur?.ents.push(e);
      }
    } else if (name === 'ENTITIES') {
      model.push(...nest(readObjects('ENDSEC')).filter((e) => num(e, 67) !== 1));
    }
  }

  // ── Flatten to plain geometry at real coordinates ──
  const d: CadDrawing = { insunits, segs: [], texts: [], inserts: [], dims: [], skipped: {} };
  type Ctx = { m: Mat; layer: string; color: number; dim?: boolean; block?: string; depth: number };

  const path = (pts: Array<[number, number]>, c: Ctx, layer: string, color: number, curve = false) => {
    for (let k = 1; k < pts.length; k++) {
      if (d.segs.length >= MAX_SEGS) throw new Error('This drawing is too large to read here. Export just the floor plan, foundation plan and section to a new DXF (WBLOCK command) and upload that.');
      const [x1, y1] = at(c.m, pts[k - 1][0], pts[k - 1][1]);
      const [x2, y2] = at(c.m, pts[k][0], pts[k][1]);
      d.segs.push({ x1, y1, x2, y2, layer, color, ...(curve ? { curve } : {}), ...(c.dim ? { dim: true } : {}), ...(c.block ? { block: c.block } : {}) });
    }
  };
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): Array<[number, number]> => {
    const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 18)));
    return Array.from({ length: n + 1 }, (_, k) => {
      const a = a0 + ((a1 - a0) * k) / n;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as [number, number];
    });
  };
  /** Polyline with bulges: bulge = tan(quarter of the arc's angle). */
  const poly = (v: Array<{ x: number; y: number; b: number }>, closed: boolean, c: Ctx, layer: string, color: number) => {
    const n = v.length;
    for (let k = 0; k < (closed ? n : n - 1); k++) {
      const p = v[k];
      const q = v[(k + 1) % n];
      const chord = Math.hypot(q.x - p.x, q.y - p.y);
      if (!chord) continue;
      if (Math.abs(p.b) < 1e-6) {
        path([[p.x, p.y], [q.x, q.y]], c, layer, color);
        continue;
      }
      const sweep = 4 * Math.atan(p.b);
      const h = (chord / 2) / Math.tan(sweep / 2); // signed distance from chord to centre, to the left
      const cx = (p.x + q.x) / 2 - (h * (q.y - p.y)) / chord;
      const cy = (p.y + q.y) / 2 + (h * (q.x - p.x)) / chord;
      const a0 = Math.atan2(p.y - cy, p.x - cx);
      path(arc(cx, cy, Math.hypot(p.x - cx, p.y - cy), a0, a0 + sweep), c, layer, color, true);
    }
  };
  const addText = (s: string, x: number, y: number, h: number, rot: number, c: Ctx, layer: string) => {
    const t = cleanText(s);
    if (!t) return;
    const [X, Y] = at(c.m, x, y);
    const k = Math.hypot(c.m[0], c.m[1]);
    d.texts.push({ s: t, x: X, y: Y, h: h * k, a: rot + (Math.atan2(c.m[1], c.m[0]) * 180) / Math.PI, layer, ...(c.dim ? { dim: true } : {}) });
  };

  const walk = (list: Ent[], c0: Ctx) => {
    for (const e of list) {
      const own = str(e, 8, '0');
      const layer = own === '0' && c0.depth > 0 ? c0.layer : own;
      if (hidden.has(own) || hidden.has(layer) || num(e, 60) === 1) continue;
      const ci = num(e, 62, 256);
      const color = ci === 0 ? c0.color : ci === 256 ? layerColor.get(layer) ?? 7 : Math.abs(ci);
      // Objects drawn "from behind" (extrusion Z = −1, e.g. mirrored doors) have their X axis flipped.
      const ocs = num(e, 230, 1) < 0 && e.type !== 'LINE' && e.type !== 'DIMENSION';
      const c: Ctx = ocs ? { ...c0, m: mul(c0.m, [-1, 0, 0, 1, 0, 0]) } : c0;

      if (e.type === 'LINE') path([[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)]], c, layer, color);
      else if (e.type === 'LWPOLYLINE') {
        const v: Array<{ x: number; y: number; b: number }> = [];
        for (const [code, val] of e.tags) {
          if (code === 10) v.push({ x: parseFloat(val), y: 0, b: 0 });
          else if (v.length && code === 20) v[v.length - 1].y = parseFloat(val);
          else if (v.length && code === 42) v[v.length - 1].b = parseFloat(val);
        }
        poly(v, (num(e, 70) & 1) === 1, c, layer, color);
      } else if (e.type === 'POLYLINE') {
        if (num(e, 70) & (8 | 16 | 64)) d.skipped['3D polyline/mesh'] = (d.skipped['3D polyline/mesh'] ?? 0) + 1;
        else poly(e.children.filter((x) => x.type === 'VERTEX').map((x) => ({ x: num(x, 10), y: num(x, 20), b: num(x, 42) })), (num(e, 70) & 1) === 1, c, layer, color);
      } else if (e.type === 'CIRCLE') path(arc(num(e, 10), num(e, 20), num(e, 40), 0, 2 * Math.PI), c, layer, color, true);
      else if (e.type === 'ARC') {
        const a0 = (num(e, 50) * Math.PI) / 180;
        let a1 = (num(e, 51) * Math.PI) / 180;
        if (a1 <= a0) a1 += 2 * Math.PI;
        path(arc(num(e, 10), num(e, 20), num(e, 40), a0, a1), c, layer, color, true);
      } else if (e.type === 'TEXT' || e.type === 'ATTRIB') {
        if (e.type === 'TEXT' || !(num(e, 70) & 1)) addText(str(e, 1), num(e, 10), num(e, 20), num(e, 40, 1), num(e, 50), c, layer);
      } else if (e.type === 'MTEXT') {
        const s = e.tags.filter((t) => t[0] === 3).map((t) => t[1]).join('') + str(e, 1);
        const rot = e.tags.some((t) => t[0] === 11) ? (Math.atan2(num(e, 21), num(e, 11)) * 180) / Math.PI : num(e, 50);
        addText(s, num(e, 10), num(e, 20), num(e, 40, 1), rot, c, layer);
      } else if (e.type === 'DIMENSION') {
        const type = num(e, 70) & 7;
        let value = num(e, 42, 0);
        if (!value && type <= 1) {
          // Not stored: measure between the extension-line points along the dimension direction.
          const dx = num(e, 14) - num(e, 13);
          const dy = num(e, 24) - num(e, 23);
          const a = (num(e, 50) * Math.PI) / 180;
          value = type === 1 ? Math.hypot(dx, dy) : Math.abs(dx * Math.cos(a) + dy * Math.sin(a));
        }
        if (value > 0 && !/ADSK_CONSTRAINTS/i.test(own)) d.dims.push({ value: value * Math.hypot(c.m[0], c.m[1]), override: cleanText(str(e, 1)), linear: type <= 1 });
        const pic = blocks.get(str(e, 2).toUpperCase());
        if (pic && c.depth < 8) walk(pic.ents, { ...c, layer, color, dim: true, depth: c.depth + 1 });
      } else if (e.type === 'INSERT') {
        const name = str(e, 2);
        const b = blocks.get(name.toUpperCase());
        const attrs: Record<string, string> = {};
        for (const a of e.children) attrs[str(a, 2).toUpperCase()] = cleanText(str(a, 1));
        const rot = (num(e, 50) * Math.PI) / 180;
        const sx = num(e, 41, 1);
        const sy = num(e, 42, 1);
        const cols = Math.min(200, Math.max(1, num(e, 70, 1)));
        const rows = Math.min(200, Math.max(1, num(e, 71, 1)));
        for (let r = 0; r < rows; r++) {
          for (let k = 0; k < cols; k++) {
            const cos = Math.cos(rot);
            const sin = Math.sin(rot);
            const ox = k * num(e, 44);
            const oy = r * num(e, 45);
            const place: Mat = [cos * sx, sin * sx, -sin * sy, cos * sy, num(e, 10) + cos * ox - sin * oy, num(e, 20) + sin * ox + cos * oy];
            const m = mul(c.m, place);
            const s0 = d.segs.length;
            if (b && c.depth < 8) walk(b.ents, { m: mul(m, [1, 0, 0, 1, -b.x, -b.y]), layer, color, block: name, dim: c.dim, depth: c.depth + 1 });
            let box: CadInsert['box'] = null;
            for (let q = s0; q < d.segs.length; q++) {
              const g = d.segs[q];
              box = box
                ? [Math.min(box[0], g.x1, g.x2), Math.min(box[1], g.y1, g.y2), Math.max(box[2], g.x1, g.x2), Math.max(box[3], g.y1, g.y2)]
                : [Math.min(g.x1, g.x2), Math.min(g.y1, g.y2), Math.max(g.x1, g.x2), Math.max(g.y1, g.y2)];
            }
            if (!c.dim) d.inserts.push({ name, layer, x: m[4], y: m[5], attrs, box });
          }
        }
        // Attribute positions are already in drawing coordinates, not block coordinates.
        walk(e.children.filter((a) => a.type === 'ATTRIB'), c0);
      } else if (e.type === 'ELLIPSE') {
        const mx = num(e, 11);
        const my = num(e, 21);
        const ratio = num(e, 40, 1);
        const a0 = num(e, 41, 0);
        const a1 = num(e, 42, 2 * Math.PI);
        path(Array.from({ length: 37 }, (_, k) => {
          const a = a0 + ((a1 - a0) * k) / 36;
          return [num(e, 10) + mx * Math.cos(a) - my * ratio * Math.sin(a), num(e, 20) + my * Math.cos(a) + mx * ratio * Math.sin(a)] as [number, number];
        }), c0, layer, color, true);
      } else if (!['VIEWPORT', 'ATTDEF', 'POINT', 'LEADER', 'SEQEND', 'WIPEOUT'].includes(e.type)) {
        d.skipped[e.type] = (d.skipped[e.type] ?? 0) + 1;
      }
    }
  };
  walk(model, { m: ID, layer: '0', color: 7, depth: 0 });
  return d;
}
