import { netQuantity } from './geometry';
import type { Measurement, TakeoffDoc } from './types';

// Material schedule: turns measured work (m³ of concrete, m² of blockwork…) into what has to be bought.
//
// Sources
//   [CMA]  Concrete Masonry Manual (Concrete Manufacturers Association, South Africa), Tables 7.1 and 7.2
//   [SEPH] Sephaku Cement 42.5N mix table (bags per m³ and cement : sand : stone by volume)
// Everything in MaterialSettings is a site choice or an assumption and can be changed on screen.

export type MaterialSettings = {
  /** Concrete strength band. */
  mix: '15' | '25' | '30';
  /** Mortar used on site ÷ theoretical mortar: 2 = excellent control, 3 = average [CMA note 3]. */
  siteFactor: 2 | 3;
  /** Share of a hollow block's volume that is core, for walls filled solid. */
  corePct: number;
  /** Extra hardcore bought to allow for compaction. */
  compactionPct: number;
  /** Laps on mesh, DPM, DPC and brickforce. */
  lapPct: number;
  /** Paint coverage, m² per litre per coat. */
  paintCover: number;
};

export const DEFAULT_MATERIALS: MaterialSettings = { mix: '25', siteFactor: 3, corePct: 45, compactionPct: 25, lapPct: 10, paintCover: 8 };

/** [SEPH] 50 kg bags per m³ of concrete and parts of sand and stone to one of cement. */
export const CONCRETE: Record<MaterialSettings['mix'], { label: string; bags: number; sand: number; stone: number }> = {
  '15': { label: '10–15 MPa (1:4:4)', bags: 5, sand: 4, stone: 4 },
  '25': { label: '20–25 MPa (1:2½:2½)', bags: 7.5, sand: 2.5, stone: 2.5 },
  '30': { label: '25–30 MPa (1:2:2)', bags: 9, sand: 2, stone: 2 },
};
/** Loose volume of a 50 kg bag of cement, m³. */
const BAG_M3 = 0.033;

/** [CMA 7.2] Common cement, per m³ of mortar: cement kg and damp loose sand m³. */
const MORTAR = { I: { cement: 420, sand: 1.08 }, II: { cement: 290, sand: 1.15 } };

/** [CMA 7.1] 390 × 190 face blocks: No. per m², mortar m³ per 100 m² (solid units), and the cut for hollow units. */
const BLOCK: Record<90 | 140 | 190, { perM2: number; mortar: number; hollowCut: number }> = {
  90: { perM2: 12.5, mortar: 0.68, hollowCut: 0.2 },
  140: { perM2: 12.5, mortar: 1.05, hollowCut: 0.3 },
  190: { perM2: 12.5, mortar: 1.43, hollowCut: 0.4 },
};
/** A "150 mm wall" is built with 140 mm units and a "200 mm wall" with 190 mm units. */
const blockFor = (mm: number): 90 | 140 | 190 => (mm <= 115 ? 90 : mm <= 165 ? 140 : 190);

export type MaterialLine = { key: string; group: string; name: string; unit: string; qty: number; from: string[]; note: string };
export type MaterialSchedule = { lines: MaterialLine[]; missing: string[]; provisional: string[] };

const GROUPS = ['Cement, sand & stone', 'Blocks & walling', 'Steel', 'Fill & membranes', 'Timber', 'Roofing', 'Doors & windows', 'Finishes'];

/** Whole units for things bought by number; otherwise rounded up to one decimal. */
export function orderQty(l: MaterialLine) {
  const whole = ['bags', 'No.', 'sheets', 'bars'].includes(l.unit);
  const tidy = Math.round(l.qty * 1e6) / 1e6;
  return whole ? Math.ceil(tidy) : Math.ceil(tidy * 10) / 10;
}

export function materialSchedule(doc: TakeoffDoc, st: MaterialSettings): MaterialSchedule {
  const lines = new Map<string, MaterialLine>();
  const missing: string[] = [];
  const provisional: string[] = [];
  const add = (group: string, name: string, unit: string, qty: number, from: string, note = '') => {
    if (!qty) return;
    const key = `${group}|${name}|${unit}`;
    const l = lines.get(key) ?? { key, group, name, unit, qty: 0, from: [], note };
    l.qty += qty;
    if (!l.from.includes(from)) l.from.push(from);
    lines.set(key, l);
  };
  const MIX = 'Cement, sand & stone';
  const concrete = (m3: number, from: string) => {
    const c = CONCRETE[st.mix];
    add(MIX, 'Cement', 'bags', m3 * c.bags, from, '50 kg bags');
    add(MIX, 'Building sand (concrete)', 'm³', m3 * c.bags * BAG_M3 * c.sand, from, 'River / crusher sand');
    add(MIX, 'Crushed stone 19mm', 'm³', m3 * c.bags * BAG_M3 * c.stone, from);
  };
  const mortar = (m3: number, cls: 'I' | 'II', from: string, sand = 'Plaster & mortar sand') => {
    add(MIX, 'Cement', 'bags', (m3 * MORTAR[cls].cement) / 50, from, '50 kg bags');
    add(MIX, sand, 'm³', m3 * MORTAR[cls].sand, from, 'Measured loose and damp');
  };

  // ── Deductions belong to the walling or plaster they follow ──
  type Work = { m: Measurement; q: number };
  const work: Work[] = [];
  const openings = { wall: 0, internal: 0, external: 0 };
  for (const m of doc.measurements) {
    const sheet = doc.sheets.find((s) => s.id === m.sheetId);
    const q = sheet ? netQuantity(m, sheet) : null;
    if (q == null) {
      missing.push(`${m.name} (no scale set)`);
      continue;
    }
    if (m.deduct) {
      const text = `${m.name} ${m.description}`;
      if (/external plaster/i.test(text)) openings.external -= q;
      else if (/plaster/i.test(text)) openings.internal -= q;
      else if (m.type === 'area') openings.wall -= q;
      continue;
    }
    work.push({ m, q });
  }
  const isWalling = (m: Measurement) => m.type === 'area' && /block|brick(?!force)|walling/i.test(`${m.name} ${m.description}`) && !/plaster|paint/i.test(m.name);
  /** Openings come off the superstructure walling, largest first, never off foundations. */
  const superWalls = work.filter((w) => isWalling(w.m) && !/foundation/i.test(w.m.name) && !/parapet/i.test(w.m.name)).sort((a, b) => b.q - a.q);
  for (const w of superWalls) {
    const cut = Math.min(w.q, openings.wall);
    w.q -= cut;
    openings.wall -= cut;
  }

  for (const { m, q } of work) {
    const name = m.name;
    const text = `${m.name} ${m.description}`;
    const waste = 1 + (m.wastePct || 0) / 100;
    const mmIn = (re: RegExp, dflt: number) => +(text.match(re)?.[1] ?? dflt);
    const lap = 1 + st.lapPct / 100;

    if (m.unit === 'Item') {
      if (!provisional.includes(name)) provisional.push(name);
    } else if (m.type === 'volume' && /concrete|footing|slab|ring beam|lintel|column/i.test(text) && !/excavat|hardcore|fill|dispos/i.test(name)) {
      concrete(q * waste, name);
    } else if (isWalling(m)) {
      const mm = mmIn(/(\d{2,3})\s*mm/i, 150);
      const size = blockFor(mm);
      const b = BLOCK[size];
      add('Blocks & walling', `Hollow concrete blocks 390 × ${size} × 190`, 'No.', q * b.perM2 * waste, name, `For ${mm}mm walls; 12.5 per m² + ${m.wastePct}% breakage`);
      mortar((q / 100) * b.mortar * st.siteFactor * (1 - b.hollowCut), 'II', name);
      if (/solid/i.test(m.description)) concrete(q * (size / 1000) * (st.corePct / 100) * waste, `${name} (core fill)`);
    } else if (/brickforce/i.test(name)) {
      add('Blocks & walling', `Brickforce${/foundation/i.test(name) ? ' (foundation walls)' : ''}`, 'm', q * lap, name, `Includes ${st.lapPct}% laps`);
    } else if (/damp proof course|\bdpc\b/i.test(name)) {
      add('Fill & membranes', 'DPC', 'm', q * lap, name, `Includes ${st.lapPct}% laps`);
    } else if (/membrane|\bdpm\b/i.test(name)) {
      add('Fill & membranes', 'DPM polythene 250 micron', 'm²', q * lap, name, `Includes ${st.lapPct}% laps`);
    } else if (/mesh/i.test(name)) {
      add('Steel', 'Mesh sheets 6.0 × 2.4 m', 'sheets', (q * lap) / 14.4, name, `14.4 m² a sheet, ${st.lapPct}% laps`);
    } else if (/\b[YR]\d{1,2}\b/i.test(name) && m.type === 'linear') {
      const bar = name.match(/\b([YR])(\d{1,2})\b/i)!;
      const kg = 0.00617 * Number(bar[2]) ** 2; // mass per metre = 0.00617 d²
      const label = `${bar[1].toUpperCase()}${bar[2]}`;
      add('Steel', `${label} bars, 12 m lengths`, 'bars', (q * waste) / 12, name, `${kg.toFixed(3)} kg/m, ${(q * waste * kg).toFixed(0)} kg in total`);
      add('Steel', 'Tying wire', 'kg', (q * waste * kg) / 100, name, 'About 1 kg per 100 kg of steel');
    } else if (/hardcore|laterite/i.test(name)) {
      add('Fill & membranes', 'Hardcore / laterite (loose)', 'm³', q * (1 + st.compactionPct / 100), name, `${st.compactionPct}% added for compaction`);
    } else if (/screed/i.test(name)) {
      mortar(((q * mmIn(/(\d{2,3})\s*mm/i, 30)) / 1000) * waste, 'I', name);
    } else if (/plaster|render/i.test(name) && m.type === 'area') {
      const side = /external/i.test(name) ? 'external' : 'internal';
      const cut = Math.min(q, openings[side]);
      openings[side] -= cut;
      mortar((((q - cut) * mmIn(/(\d{2})\s*mm/i, 12)) / 1000) * waste, 'II', name);
    } else if (/paint/i.test(name)) {
      const ext = /external/i.test(name);
      const coats = /undercoat/i.test(text) ? 3 : 2;
      add('Finishes', ext ? 'Exterior paint' : 'Interior PVA paint (all coats)', 'litres', (q * coats * waste) / st.paintCover, name, `${coats} coats at ${st.paintCover} m² per litre`);
    } else if (/ceiling/i.test(name)) {
      add('Finishes', 'Ceiling boards 2.4 × 1.2 m', 'sheets', (q * waste) / 2.88, name, '2.88 m² a board');
    } else if (/brandering/i.test(name) && m.type === 'area') {
      add('Timber', 'Brandering 50 × 50', 'm', (q * waste * 2) / 0.6, name, 'Both ways at 600 mm centres');
    } else if (/wall plate|truss|purlin|fascia|rafter|batten/i.test(name) && m.type === 'linear') {
      const size = text.match(/(\d{2,3})\s*[×x]\s*(\d{2,3})/);
      const what = /fascia/i.test(name) ? 'Fascia board' : /purlin/i.test(name) ? 'Purlins' : /plate/i.test(name) ? 'Wall plate' : 'Truss timber';
      add('Timber', `${what}${size ? ` ${size[1]} × ${size[2]}` : ''}`, 'm', q * waste, name);
    } else if (/sheeting|roof covering|\bibr\b/i.test(text)) {
      add('Roofing', 'IBR roof sheets (686 mm cover)', 'm', (q * waste) / 0.686, name, 'Running metres of sheet');
      add('Roofing', 'Roofing screws with washers', 'No.', q * waste * 6, name, 'About 6 per m²');
    } else if (m.type === 'count' && /door|window/i.test(name)) {
      const size = m.description.match(/(\d{3,4})\s*[×x]\s*(\d{3,4})/);
      add('Doors & windows', `${name}${size ? ` — ${size[1]} × ${size[2]}` : ''}`, 'No.', q, name);
    } else if (/glaz/i.test(name)) {
      add('Doors & windows', 'Glass', 'm²', q * waste, name);
    } else if (/excavat|dispos|compact|backfill|termite|topsoil|formwork/i.test(name)) {
      // Labour and plant, or reusable: nothing to buy by quantity.
    } else if (!missing.includes(name)) {
      missing.push(name);
    }
  }
  const out = [...lines.values()].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));
  return { lines: out, missing, provisional };
}
