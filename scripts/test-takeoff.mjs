// Checks the free takeoff, the AutoCAD reader and the material schedule against worked examples.
// Usage: npm test
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takeoff-test-'));
const out = path.join(dir, 'bundle.mjs');
await build({
  stdin: {
    contents: `export * from './src/takeoff/free/engine'; export * from './src/takeoff/cad/dxf'; export * from './src/takeoff/cad/interpret';
      export * from './src/takeoff/materials'; export { readDrawings, calculate } from './src/takeoff/free/freeReader'; export { DEFAULT_CATEGORIES } from './src/takeoff/types';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, external: ['tesseract.js'], logLevel: 'error',
});
const T = await import(pathToFileURL(out).href);

let failed = 0;
const check = (label, got, want, tol = 0.011) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) <= tol : got === want;
  if (!ok) failed++;
  console.log(`${ok ? '  ok ' : 'FAIL '} ${label}: ${typeof got === 'number' ? +got.toFixed(3) : got}${ok ? '' : `  (expected ${want})`}`);
};
const qty = (t, name) => {
  const i = t.items.find((x) => x.name.startsWith(name));
  return i ? i.timesing * i.dims.reduce((a, b) => a * b, 1) : NaN;
};
const inputs = (fields, extra = {}) => {
  const i = T.defaultInputs();
  for (const [k, v] of Object.entries(fields)) i[k] = { value: v, source: 'engineer' };
  return Object.assign(i, extra);
};

console.log('\n2-bedroom house, against the Excel takeoff');
let t = T.computeTakeoff(inputs({ L: 11.95, W: 7, t: 0.15, tf: 0.2, intLen: 18.65, intFoundLen: 18.65, fdepth: 0.9 }));
check('topsoil', qty(t, 'Excavate topsoil'), 92.38);
check('trench excavation', qty(t, 'Excavate foundation'), 25.18);
check('anti-termite', qty(t, 'Anti-termite'), 117.5);
check('strip footing', qty(t, 'Concrete in strip'), 6.71);
check('foundation blockwork', qty(t, 'Foundation blockwork'), 44.76);
check('backfill', qty(t, 'Backfill'), 12.31);
check('DPM', qty(t, 'Damp proof membrane'), 84.6);
check('floor slab', qty(t, 'Concrete floor slab'), 8.46);
check('hardcore (Excel adds rooms singly: 18.06)', qty(t, 'Hardcore'), 18.06, 0.4);

console.log('\nVIP house, against the Excel takeoff');
t = T.computeTakeoff(inputs({ L: 14.6, W: 7.2, t: 0.15, tf: 0.2, intLen: 15, intFoundLen: 25.05, fdepth: 1 }, { pieces: [{ name: 'Small piece', l: 4.75, d: 1, source: 'engineer' }] }));
check('trench excavation', qty(t, 'Excavate foundation'), 35.73);
check('strip footing', qty(t, 'Concrete in strip'), 8.41);
check('backfill', qty(t, 'Backfill'), 15.41);
check('hardcore', qty(t, 'Hardcore'), 24.09, 0.4);
check('DPM (within 2.5%)', qty(t, 'Damp proof membrane'), 108.82, 2.7);
check('floor slab (within 2.5%)', qty(t, 'Concrete floor slab'), 10.88, 0.27);

// ── A DXF of the 2-bedroom floor plan, built from the figures written on the drawing ──
// Walls are x0, y0, x1, y1 in mm; openings cut the faces as AutoCAD drafters do.
const walls = [
  [0, 0, 11950, 150], [0, 0, 150, 7000], [0, 6850, 5150, 7000], [11800, 0, 11950, 5500], [5000, 5350, 11950, 5500], [5000, 5350, 5150, 7000],
  [1350, 0, 1500, 7000], [0, 3500, 5150, 3650], [5000, 0, 5150, 5500], [5000, 2150, 6800, 2300], [6650, 0, 6800, 3000], [6650, 4985, 6800, 5500],
];
// [block, tag, width, height, wall index, start along the wall]
const opens = [
  ['DOOR', 'D1', 900, 2000, 4, 5450], ['DOOR', 'D2', 900, 2400, 8, 3800], ['DOOR', 'D5', 900, 2400, 8, 2400], ['DOOR', 'D3', 800, 2400, 6, 4900], ['DOOR', 'D4', 800, 2400, 6, 1400], ['DOOR', 'D6', 800, 2400, 9, 5500],
  ['WIN', 'W1', 2400, 900, 0, 8850], ['WIN', 'W2', 3000, 1800, 4, 7800], ['WIN', 'W3', 2400, 1800, 2, 2050], ['WIN', 'W4', 600, 600, 2, 450], ['WIN', 'W5', 600, 600, 0, 450], ['WIN', 'W6', 2400, 1800, 0, 2050], ['WIN', 'W7', 600, 600, 0, 5600],
];
function planLines(withOpenings) {
  const lines = [];
  const cut = (parts, a, b) => parts.flatMap(([p, q]) => [[p, Math.min(q, a)], [Math.max(p, b), q]].filter(([u, v]) => v - u > 0.5));
  walls.forEach((w, wi) => {
    const [x0, y0, x1, y1] = w;
    const h = x1 - x0 > y1 - y0;
    for (const c of h ? [y0, y1] : [x0, x1]) {
      let parts = [h ? [x0, x1] : [y0, y1]];
      walls.forEach((o, oi) => {
        if (oi === wi) return;
        const [a0, a1, b0, b1] = h ? [o[0], o[2], o[1], o[3]] : [o[1], o[3], o[0], o[2]];
        if (c > b0 && c < b1) parts = cut(parts, a0, a1); // faces stop inside a crossing wall
      });
      if (withOpenings) for (const o of opens) if (o[4] === wi) parts = cut(parts, o[5], o[5] + o[2]);
      for (const [p, q] of parts) lines.push(h ? [p, c, q, c] : [c, p, c, q]);
    }
    if (withOpenings) for (const o of opens) if (o[4] === wi) for (const s of [o[5], o[5] + o[2]]) lines.push(h ? [s, y0, s, y1] : [x0, s, x1, s]);
  });
  return lines;
}
function makeDxf({ insunits, rotate = 0 }) {
  const o = [];
  const p = (...a) => { for (let i = 0; i < a.length; i += 2) o.push(String(a[i]), String(a[i + 1])); };
  const cos = Math.cos(rotate), sin = Math.sin(rotate);
  const R = (x, y) => [cos * x - sin * y + 50000, sin * x + cos * y + 30000];
  const line = (layer, x0, y0, x1, y1) => { const [a, b] = R(x0, y0), [c, d] = R(x1, y1); p(0, 'LINE', 8, layer, 10, a, 20, b, 30, 0, 11, c, 21, d, 31, 0); };
  p(0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, insunits, 0, 'ENDSEC');
  p(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER');
  for (const [n, flag, col] of [['A-WALL', 0, 7], ['A-DOOR', 0, 5], ['A-GLAZ', 0, 4], ['OLD-WALLS', 1, 7], ['WALL-OFF', 0, -7]]) p(0, 'LAYER', 2, n, 70, flag, 62, col);
  p(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS');
  // Unit-size blocks stretched with INSERT scale; drawn on layer 0 so they take the INSERT's layer.
  p(0, 'BLOCK', 2, 'DOOR', 10, 0, 20, 0, 0, 'LINE', 8, 0, 10, 0, 20, 0, 11, 0, 21, 1, 0, 'ARC', 8, 0, 10, 0, 20, 0, 40, 1, 50, 0, 51, 90, 0, 'ENDBLK');
  p(0, 'BLOCK', 2, 'WIN', 10, 0, 20, 0, 0, 'LINE', 8, 0, 10, 0, 20, 0.02, 11, 1, 21, 0.02, 0, 'LINE', 8, 0, 10, 0, 20, 0.04, 11, 1, 21, 0.04, 0, 'ENDBLK');
  p(0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const l of planLines(true)) line('A-WALL', ...l);
  for (const l of planLines(false)) line('A-WALL', l[0] + 25000, l[1], l[2] + 25000, l[3]); // foundation plan alongside
  for (const l of planLines(false)) line('OLD-WALLS', l[0] + 400, l[1] + 700, l[2] + 400, l[3] + 700);
  line('WALL-OFF', 0, 9000, 11950, 9000);
  opens.forEach(([blk, tag, w, h, wi, s], n) => {
    const [x0, y0, x1, y1] = walls[wi];
    const hor = x1 - x0 > y1 - y0;
    const [x, y] = R(hor ? s : (x0 + x1) / 2, hor ? (y0 + y1) / 2 : s);
    const mirror = n % 2 && blk === 'DOOR';
    p(0, 'INSERT', 8, blk === 'DOOR' ? 'A-DOOR' : 'A-GLAZ', 66, 1, 2, blk, 10, x, 20, y, 41, w, 42, mirror ? -w : w, 50, (hor ? 0 : 90) + (rotate * 180) / Math.PI);
    p(0, 'ATTRIB', 8, 0, 10, x, 20, y, 40, 150, 1, tag, 2, 'TAG', 70, 0, 0, 'ATTRIB', 8, 0, 10, x, 20, y, 40, 150, 1, `${w}x${h}`, 2, 'SIZE', 70, 1, 0, 'SEQEND', 8, 0);
  });
  const text = (s, x, y) => { const [a, b] = R(x, y); p(0, 'TEXT', 8, 'TEXT', 10, a, 20, b, 40, 300, 1, s); };
  text('FLOOR PLAN', 0, -2500); text('FOUNDATION PLAN', 25000, -2500);
  p(0, 'DIMENSION', 8, 'DIMS', 2, '*D1', 70, 32, 13, 0, 23, 0, 14, 11950, 24, 0, 42, 11950, 1, '');
  p(0, 'DIMENSION', 8, 'DIMS', 2, '*D2', 70, 32, 42, 7000, 1, '7500', 50, 90);
  p(0, 'LINE', 67, 1, 8, 'A-WALL', 10, 0, 20, 0, 11, 841, 21, 0); // paper space border
  p(0, 'ENDSEC', 0, 'EOF');
  return o.join('\r\n');
}

const expectPlan = (f) => {
  check('length', f.plan.L, 11.95, 0.002);
  check('width', f.plan.W, 7, 0.002);
  check('wall thickness', f.plan.t, 0.15);
  check('external centre line (mean girth)', f.plan.extLen, 37.3, 0.02);
  check('internal centre line', f.plan.intLen, 22.215, 0.03);
  check('area with the verandah recess taken out', f.plan.area, 73.45, 0.05);
  check('doors', f.openings.filter((o) => o.kind === 'door').reduce((s, o) => s + o.count, 0), 6);
  check('windows', f.openings.filter((o) => o.kind === 'window').reduce((s, o) => s + o.count, 0), 7);
};
console.log('\nAutoCAD DXF of the 2-bedroom plan, saved with the wrong units (inches)');
const facts = T.interpret(T.parseDxf(makeDxf({ insunits: 1 })));
check('units corrected', facts.units, 'millimetres');
expectPlan(facts);
check('D1 size', JSON.stringify(facts.openings.find((o) => o.tag === 'D1')), '{"kind":"door","tag":"D1","w":0.9,"h":2,"count":1}');
check('typed-over dimension caught', facts.overridden[0], '7500 (drawn 7000)');
console.log('\nSame plan turned 30°');
const turned = T.interpret(T.parseDxf(makeDxf({ insunits: 4, rotate: Math.PI / 6 })));
expectPlan(turned);

console.log('\nDXF → takeoff → materials');
const sheet = { id: 's', name: 'plan', source: 'dxf', width: 10, height: 10, pxPerPaperMm: null, scale: { mPerPx: 1, label: '' }, regions: [], text: [], cad: facts };
const doc = { sheets: [sheet], measurements: [], categories: [...T.DEFAULT_CATEGORIES] };
const r = await T.readDrawings(doc, new Map(), ['s'], () => {});
check('length taken from CAD', r.inputs.L.source, 'cad');
const c = T.calculate(r.inputs, r.views, r.facts, doc, ['s']);
check('auto items', c.measurements.length > 45, true);

// Hand-worked: 100 m² of 150 mm wall less 10 m² of openings, average site control.
const m = (o) => ({ id: o.name, sheetId: 's', description: '', category: 'Masonry', color: '', timesing: 1, wastePct: 5, rateUsd: 0, depthM: null, points: [], holes: [], ...o });
const line = (s, n) => s.lines.find((l) => l.name.startsWith(n));
let s = T.materialSchedule({ ...doc, measurements: [m({ name: 'Blockwork 150mm', type: 'area', dims: [100] }), m({ name: 'Ddt window W1', type: 'area', dims: [10], deduct: true })] }, T.DEFAULT_MATERIALS);
check('blocks: 90 × 12.5 × 1.05', T.orderQty(line(s, 'Hollow concrete blocks')), 1182);
check('mortar cement: 0.9 × 1.05 × 3 × 0.7 × 290 / 50', line(s, 'Cement').qty, 11.51);
s = T.materialSchedule({ ...doc, measurements: [m({ name: 'Concrete floor slab 100mm', type: 'volume', dims: [10], wastePct: 0 })] }, T.DEFAULT_MATERIALS);
check('concrete cement: 10 × 7.5', T.orderQty(line(s, 'Cement')), 75);
s = T.materialSchedule({ ...doc, measurements: [m({ name: 'Y12 bars to ring beam', type: 'linear', dims: [240], wastePct: 0 })] }, T.DEFAULT_MATERIALS);
check('Y12: 240 m in 12 m bars', T.orderQty(line(s, 'Y12')), 20);
s = T.materialSchedule({ ...doc, measurements: c.measurements }, T.DEFAULT_MATERIALS);
check('every takeoff item has a material rule', s.missing.join('; '), '');
console.log('\n' + s.lines.map((l) => `  ${l.group.padEnd(21)} ${l.name.padEnd(44)} ${String(T.orderQty(l)).padStart(8)} ${l.unit}`).join('\n'));

if (process.env.DXF_OUT) fs.writeFileSync(process.env.DXF_OUT, makeDxf({ insunits: 1 }));
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
