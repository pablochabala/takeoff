import type { AutoQuery, KeyFigure } from '../types';

// Free, rule-based takeoff (no AI). Given the key figures of a building, it measures the takeoff in
// the elemental order taught in DEC 230 (Willis / Seeley method):
//   excavation area from the plan → centre line (mean girth) → substructure → walls → floors →
//   windows & doors → finishes → roof → services.
// Every input remembers where it came from; anything assumed becomes an engineer query.
//
// Outline: a main rectangle L × W plus any number of projecting pieces (l along the wall × d out).
// Each projection adds l × d to the areas and 2 × d to the girth (Willis, "Applied Mensuration").

export type Source = 'text' | 'ocr' | 'cad' | 'assumed' | 'engineer';

export type Field<T = number> = { value: T; source: Source; note?: string };

export type Opening = { tag: string; kind: 'door' | 'window'; w: number; h: number; count: number; source: Source; note?: string };

/** A projection from the main rectangle (e.g. a bedroom wing): l along the main wall, d sticking out. */
export type Piece = { name: string; l: number; d: number; source: Source };

export type QuickInputs = {
  L: Field; // overall external length of the main rectangle (m)
  W: Field; // overall external width of the main rectangle (m)
  t: Field; // superstructure external wall thickness (m)
  tf: Field; // foundation wall thickness (m)
  ti: Field; // internal wall thickness (m)
  intLen: Field; // internal walls: total length on centre line (m)
  intFoundLen: Field; // internal foundations: total length on centre line (m)
  fw: Field; // strip footing width (m)
  ft: Field; // strip footing thickness (m)
  topsoil: Field; // topsoil strip depth (m)
  fdepth: Field; // depth from ground level to underside of footing (m)
  fwallH: Field; // foundation walling height, top of footing to DPC (m)
  hardcore: Field; // hardcore thickness (m)
  slab: Field; // floor slab thickness (m)
  verandah: Field; // verandah / external slab area receiving hardcore (m²)
  wallH: Field; // superstructure wall height, DPC to top of ring beam (m)
  rbD: Field; // ring beam depth (m)
  parapetH: Field; // parapet height above ring beam (m), 0 if none
  parapetLen: Field; // length of parapet wall (m)
  roofL: Field; // roof length on plan (m)
  roofW: Field; // roof span on plan (m)
  pitch: Field; // roof pitch (degrees)
  openings: Opening[];
  pieces: Piece[];
  /** "TOTAL BUILDING AREA" written on the drawing, used to check the outline. */
  statedArea?: number | null;
  /** Outline measured from CAD walls: used instead of L × W + pieces until the engineer edits the outline. */
  measured?: { area: number; girth: number };
};

export type FieldKey = Exclude<keyof QuickInputs, 'openings' | 'pieces' | 'statedArea' | 'measured'>;

export type FreeItem = {
  step: number;
  element: string;
  section: string;
  name: string;
  description: string;
  unit: 'm' | 'm2' | 'm3' | 'No' | 'Item';
  timesing: number;
  dims: number[];
  deduct: boolean;
  working: string;
  confidence: 'high' | 'medium' | 'low';
  queryIds: string[];
};

export const FIELD_LABELS: Record<FieldKey, { label: string; unit: string; hint: string; view: string }> = {
  L: { label: 'Overall length of building', unit: 'm', hint: 'External face to external face (main rectangle)', view: 'Floor plan' },
  W: { label: 'Overall width of building', unit: 'm', hint: 'External face to external face (main rectangle)', view: 'Floor plan' },
  t: { label: 'External wall thickness (superstructure)', unit: 'm', hint: 'e.g. 0.15', view: 'Floor plan / section' },
  tf: { label: 'Foundation wall thickness', unit: 'm', hint: 'Walls below DPC, e.g. 0.20', view: 'Foundation detail / section' },
  ti: { label: 'Internal wall thickness', unit: 'm', hint: '', view: 'Floor plan' },
  intLen: { label: 'Internal walls — total length', unit: 'm', hint: 'Sum of internal walls on centre lines', view: 'Floor plan' },
  intFoundLen: { label: 'Internal foundations — total length', unit: 'm', hint: 'Usually internal walls plus the extra to reach the external trench centre lines', view: 'Foundation plan' },
  fw: { label: 'Strip footing width', unit: 'm', hint: '', view: 'Foundation detail / section' },
  ft: { label: 'Strip footing thickness', unit: 'm', hint: '', view: 'Foundation detail / section' },
  topsoil: { label: 'Topsoil strip depth', unit: 'm', hint: 'Usually 0.15', view: 'Specification' },
  fdepth: { label: 'Depth to underside of footing (below ground)', unit: 'm', hint: 'e.g. 0.70 + 0.20 footing = 0.90', view: 'Section' },
  fwallH: { label: 'Foundation wall height', unit: 'm', hint: 'Top of footing to DPC', view: 'Section' },
  hardcore: { label: 'Hardcore thickness', unit: 'm', hint: '', view: 'Section / foundation detail' },
  slab: { label: 'Floor slab thickness', unit: 'm', hint: '', view: 'Section / foundation detail' },
  verandah: { label: 'Verandah / external slab area', unit: 'm²', hint: 'Only slabs outside the length × width entered above', view: 'Floor plan' },
  wallH: { label: 'Wall height (DPC to top of ring beam)', unit: 'm', hint: '', view: 'Section / elevation' },
  rbD: { label: 'Ring beam depth', unit: 'm', hint: '', view: 'Section' },
  parapetH: { label: 'Parapet height above ring beam', unit: 'm', hint: '0 if no parapet', view: 'Elevation / section' },
  parapetLen: { label: 'Parapet length', unit: 'm', hint: 'Length of walls carrying a parapet', view: 'Roof plan / elevations' },
  roofL: { label: 'Roof length (on plan)', unit: 'm', hint: 'Along the ridge / purlins', view: 'Roof plan' },
  roofW: { label: 'Roof span (on plan)', unit: 'm', hint: 'Across the trusses, including overhangs', view: 'Roof plan / section' },
  pitch: { label: 'Roof pitch', unit: '°', hint: '', view: 'Section' },
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const f = (n: number) => r2(n).toFixed(2);

/** Typical values for a small single-storey house — always raised as queries. */
export function defaultInputs(): QuickInputs {
  const a = (value: number, note?: string): Field => ({ value, source: 'assumed', note });
  return {
    L: a(0, 'Not read'),
    W: a(0, 'Not read'),
    t: a(0.15),
    tf: a(0.2),
    ti: a(0.15),
    intLen: a(0),
    intFoundLen: a(0),
    fw: a(0.6),
    ft: a(0.2),
    topsoil: a(0.15),
    fdepth: a(0.9),
    fwallH: a(0.8),
    hardcore: a(0.25),
    slab: a(0.1),
    verandah: a(0),
    wallH: a(2.8),
    rbD: a(0.2),
    parapetH: a(0),
    parapetLen: a(0),
    roofL: a(0),
    roofW: a(0),
    pitch: a(10),
    openings: [],
    pieces: [],
    statedArea: null,
  };
}

export function computeTakeoff(inp: QuickInputs): { items: FreeItem[]; keyFigures: KeyFigure[]; queries: AutoQuery[] } {
  const v = (k: FieldKey) => inp[k].value;
  const L = v('L'), W = v('W'), t = v('t'), tf = v('tf'), ti = v('ti'), intLen = v('intLen'), intF = v('intFoundLen');
  const fw = v('fw'), ft = v('ft'), topsoil = v('topsoil'), fdepth = v('fdepth'), fwallH = v('fwallH');
  const hc = v('hardcore'), slab = v('slab'), ver = v('verandah'), wallH = v('wallH'), rbD = v('rbD');
  const parH = v('parapetH'), parLen = v('parapetLen'), roofL = v('roofL'), roofW = v('roofW'), pitch = v('pitch');
  const pieces = inp.pieces.filter((p) => p.l > 0 && p.d > 0);

  // ── Queries for every assumed figure ──
  const queries: AutoQuery[] = [];
  const qid = new Map<string, string>();
  const ask = (key: string, q: Omit<AutoQuery, 'id' | 'affects'>) => {
    const id = `Q${queries.length + 1}`;
    qid.set(key, id);
    queries.push({ ...q, id, affects: '' });
  };
  // Outline check first: it affects nearly everything.
  const measured = inp.measured;
  const footprint = measured?.area ?? L * W + pieces.reduce((s, p) => s + p.l * p.d, 0);
  if (inp.statedArea && L > 0 && W > 0 && Math.abs(inp.statedArea - footprint) / footprint > 0.05) {
    ask('outline', {
      question: 'Check the building outline — is it a plain rectangle?',
      why: `The drawing states a building area of ${inp.statedArea} m², but the outline used gives ${f(footprint)} m². The building may have recesses or projections (verandahs, wings).`,
      ref: 'Floor plan',
      assumed: measured ? 'Outline measured from the CAD walls' : pieces.length ? `${f(L)} × ${f(W)} plus ${pieces.length} piece(s)` : `Rectangle ${f(L)} × ${f(W)}`,
    });
  }
  (Object.keys(FIELD_LABELS) as FieldKey[]).forEach((k) => {
    if (inp[k].source !== 'assumed') return;
    const meta = FIELD_LABELS[k];
    ask(k, {
      question: `Confirm the ${meta.label.toLowerCase()}.`,
      why: inp[k].note ?? 'Not found on the drawings — a typical value was assumed.',
      ref: meta.view,
      assumed: `${inp[k].value} ${meta.unit}`,
    });
  });
  inp.openings.forEach((o, i) => {
    if (o.source !== 'assumed' && !o.note) return;
    ask(`open:${i}`, {
      question: `Confirm ${o.kind} ${o.tag}: size and number.`,
      why: o.note ?? 'Size or number not readable on the schedule — assumed.',
      ref: 'Door & window schedule',
      assumed: `${o.count} No. × ${o.w} × ${o.h} m`,
    });
  });
  const q = (...keys: string[]) => [...new Set(['outline', ...keys].map((k) => qid.get(k)).filter((x): x is string => !!x))];
  const qOutline = (...keys: string[]) => q('L', 'W', ...keys);

  // ── Key figures (waste calculations) ──
  const Lf = L + (fw - t);
  const Wf = W + (fw - t);
  const pieceGirth = pieces.reduce((s, p) => s + 2 * p.d, 0);
  const pieceArea = pieces.reduce((s, p) => s + p.l * p.d, 0);
  const cl = measured?.girth ?? 2 * (L + W) - 4 * t + pieceGirth; // external wall centre line = external foundation centre line
  const clWalls = cl + intLen;
  const clFound = cl + intF;
  // Area of the outline moved out by `by` all round (exact for a rectangle: (L + 2·by)(W + 2·by)).
  const grown = (by: number) => footprint + (cl + 4 * t) * by + 4 * by * by;
  const topsoilArea = measured ? grown((fw - t) / 2) : Lf * Wf + pieceArea;
  const exc = Math.max(0, fdepth - topsoil);
  const floorArea = Math.max(0, footprint - cl * t - intLen * ti);
  // Slab, DPM and mesh run to the outer face of the (thicker) foundation wall; hardcore sits between those walls.
  const over = tf - t;
  const slabArea = grown(over / 2);
  const slabDims = measured || pieces.length ? [r2(slabArea)] : [r2(L + over), r2(W + over)];
  const slabWork = `To outer face of ${Math.round(tf * 1000)}mm foundation walls = ${f(slabArea)} m²`;
  const hardcoreArea = Math.max(0, slabArea - clFound * tf);
  const doors = inp.openings.filter((o) => o.kind === 'door');
  const windows = inp.openings.filter((o) => o.kind === 'window');
  const doorWidths = doors.reduce((s, o) => s + o.count * o.w, 0);
  const openArea = inp.openings.reduce((s, o) => s + o.count * o.w * o.h, 0);
  const winArea = windows.reduce((s, o) => s + o.count * o.w * o.h, 0);
  const openQ = inp.openings.flatMap((_, i) => q(`open:${i}`)).filter((x) => x !== qid.get('outline'));
  const pieceText = pieces.map((p) => ` + ${p.name} ${f(p.l)} × ${f(p.d)}`).join('');

  const keyFigures: KeyFigure[] = [
    {
      label: 'Topsoil / site clearance area',
      value: r2(topsoilArea),
      unit: 'm2',
      working: measured ? `Outline measured from CAD, ${f(footprint)} m², plus foundation spread ${f((fw - t) / 2)} all round` : `Main piece: (${f(L)} + ${f(fw)} − ${f(t)}) × (${f(W)} + ${f(fw)} − ${f(t)}) = ${f(Lf)} × ${f(Wf)}${pieceText}`,
      ref: 'Floor / foundation plan',
      queryIds: qOutline('fw', 't'),
    },
    {
      label: 'External walls centre line (mean girth)',
      value: r2(cl),
      unit: 'm',
      working: measured ? `Measured along the external wall centre lines in the CAD drawing = ${f(cl)}` : `2/(${f(L)} + ${f(W)}) = ${f(2 * (L + W))}; less 4/2/½/${f(t)} = ${f(4 * t)}${pieceGirth ? `; add projections 2/${pieces.map((p) => f(p.d)).join(' + 2/')}` : ''} = ${f(cl)}`,
      ref: 'Floor plan',
      queryIds: qOutline('t'),
    },
    { label: 'Internal foundations centre line', value: r2(intF), unit: 'm', working: inp.intFoundLen.note ?? 'Sum of internal foundations', ref: 'Foundation plan', queryIds: q('intFoundLen') },
    { label: 'Total foundation centre line', value: r2(clFound), unit: 'm', working: `${f(cl)} + ${f(intF)} = ${f(clFound)}`, ref: 'Foundation plan', queryIds: qOutline('t', 'intFoundLen') },
    { label: 'Internal walls centre line', value: r2(intLen), unit: 'm', working: inp.intLen.note ?? 'Sum of internal walls', ref: 'Floor plan', queryIds: q('intLen') },
    { label: 'Total walls centre line', value: r2(clWalls), unit: 'm', working: `${f(cl)} + ${f(intLen)} = ${f(clWalls)}`, ref: 'Floor plan', queryIds: qOutline('t', 'intLen') },
    { label: 'Trench depth from stripped level', value: r2(exc), unit: 'm', working: `${f(fdepth)} below ground − ${f(topsoil)} topsoil = ${f(exc)}`, ref: 'Section', queryIds: q('fdepth', 'topsoil') },
    { label: 'Floor area inside walls', value: r2(floorArea), unit: 'm2', working: `Footprint ${f(footprint)} less walls ${f(cl)} × ${f(t)} and ${f(intLen)} × ${f(ti)}`, ref: 'Floor plan', queryIds: qOutline('t', 'intLen', 'ti') },
  ];

  const items: FreeItem[] = [];
  let step = 0;
  const add = (it: Omit<FreeItem, 'step' | 'deduct' | 'timesing' | 'confidence'> & { deduct?: boolean; timesing?: number }) => {
    const queryIds = [...new Set(it.queryIds)];
    items.push({ deduct: false, timesing: 1, ...it, queryIds, step: ++step, confidence: queryIds.length ? 'low' : 'high' });
  };
  const mm = (m: number) => Math.round(m * 1000);
  const qF = (...k: string[]) => qOutline('t', 'intFoundLen', ...k);
  const qW = (...k: string[]) => qOutline('t', 'intLen', ...k);

  // ── SUBSTRUCTURE ──
  const S = 'Substructure';
  add({ element: S, section: 'Substructure', name: `Excavate topsoil ${mm(topsoil)}mm`, description: `Excavate to remove topsoil average ${mm(topsoil)}mm deep including foundation spread`, unit: 'm2', dims: measured ? [r2(topsoilArea)] : [r2(Lf), r2(Wf)], working: measured ? 'Measured outline plus foundation spread' : 'Main piece of the foundation outline', queryIds: qOutline('fw', 't', 'topsoil') });
  for (const p of pieces) add({ element: S, section: 'Substructure', name: `Excavate topsoil — ${p.name}`, description: 'Topsoil to projecting piece', unit: 'm2', dims: [r2(p.l), r2(p.d)], working: 'Projecting piece', queryIds: qOutline('topsoil') });
  add({ element: S, section: 'Substructure', name: 'Disposal of topsoil', description: 'Load and deposit excavated topsoil in spoil heaps on site', unit: 'm3', dims: [r2(topsoilArea), topsoil], working: 'Topsoil area × depth', queryIds: qOutline('fw', 't', 'topsoil') });
  add({ element: S, section: 'Substructure', name: 'Excavate foundation trenches', description: 'Excavate foundation trenches commencing at stripped level, not exceeding 1.5m deep', unit: 'm3', dims: [r2(clFound), fw, r2(exc)], working: `Centre line ${f(clFound)} × width ${f(fw)} × depth ${f(exc)}`, queryIds: qF('fw', 'fdepth', 'topsoil') });
  add({ element: S, section: 'Substructure', name: 'Compact bottom of excavation', description: 'Level and compact bottoms of trench excavations', unit: 'm2', dims: [r2(clFound), fw], working: 'Centre line × trench width', queryIds: qF('fw') });
  add({ element: S, section: 'Substructure', name: 'Planking and strutting', description: 'Allow for planking and strutting to sides of trench excavations', unit: 'Item', dims: [1], working: 'Provisional item', queryIds: [] });
  add({ element: S, section: 'Substructure', name: 'Dewatering', description: 'Allow for keeping excavations free from water', unit: 'Item', dims: [1], working: 'Provisional item', queryIds: [] });
  add({ element: S, section: 'Substructure', name: 'Anti-termite treatment', description: 'Soil poisoning to bottom and sides of trench excavations', unit: 'm2', dims: [r2(clFound), r2(fw + 2 * exc)], working: `Girth = ${f(exc)} + ${f(exc)} + ${f(fw)} = ${f(fw + 2 * exc)}`, queryIds: qF('fw', 'fdepth', 'topsoil') });
  add({ element: S, section: 'Concrete', name: `Concrete in strip footings ${mm(fw)}×${mm(ft)}`, description: 'Concrete class 25MPa in strip footings', unit: 'm3', dims: [r2(clFound), fw, ft], working: 'Centre line × footing width × thickness', queryIds: qF('fw', 'ft') });
  add({ element: S, section: 'Masonry', name: `Foundation blockwork ${mm(tf)}mm`, description: `${mm(tf)}mm hollow concrete blockwork filled solid with concrete, in cement-sand (1:3) mortar`, unit: 'm2', dims: [r2(clFound), r2(fwallH)], working: 'Centre line × height from top of footing to DPC', queryIds: qF('fwallH', 'tf') });
  const bfFound = Math.max(1, Math.floor(fwallH / 0.4));
  add({ element: S, section: 'Masonry', name: 'Brickforce to foundation walls', description: `${mm(tf) - 10}mm brickforce in every second course of foundation blockwork`, unit: 'm', timesing: bfFound, dims: [r2(clFound)], working: `${f(fwallH)} ÷ 0.20 = ${Math.round(fwallH / 0.2)} courses, every 2nd = ${bfFound} rows`, queryIds: qF('fwallH') });
  // Backfill fills beside the foundation wall from the top of the footing up to the underside of the hardcore.
  const bfW = r2(Math.max(0, fw - tf)), bfH = r2(Math.max(0, fwallH - hc));
  add({ element: S, section: 'Substructure', name: 'Backfill to trenches', description: 'Return, fill and ram selected excavated material around foundation walls', unit: 'm3', dims: [r2(clFound), bfW, bfH], working: `Width ${f(fw)} − ${f(tf)} = ${f(bfW)}; height: wall ${f(fwallH)} − hardcore ${f(hc)} = ${f(bfH)}`, queryIds: qF('fw', 'tf', 'fwallH', 'hardcore') });
  add({ element: S, section: 'Substructure', name: 'Disposal of surplus excavated material', description: 'Load and cart away surplus excavated material', unit: 'm3', dims: [r2(clFound * fw * exc - clFound * bfW * bfH)], working: 'Trench excavation less backfill', queryIds: qF('fw', 'tf', 'fdepth', 'topsoil', 'fwallH', 'hardcore') });
  add({ element: S, section: 'Substructure', name: `Hardcore filling ${mm(hc)}mm`, description: `${mm(hc)}mm well-compacted hardcore filling under floors${ver > 0 ? ' and verandahs' : ''}`, unit: 'm3', dims: [r2(hardcoreArea + ver), hc], working: `Slab ${f(slabArea)} less foundation walls ${f(clFound)} × ${f(tf)} = ${f(hardcoreArea)}${ver > 0 ? ` + verandahs ${f(ver)}` : ''}`, queryIds: qF('tf', 'hardcore', 'verandah') });
  add({ element: S, section: 'Substructure', name: 'Damp proof membrane', description: '250 micron polythene DPM under floor slab, laps not less than 150mm', unit: 'm2', dims: slabDims, working: slabWork, queryIds: qOutline('t', 'tf') });
  add({ element: S, section: 'Concrete', name: 'Mesh reinforcement to slab', description: 'Fabric reinforcement (Conforce ref. 193) in floor slab', unit: 'm2', dims: slabDims, working: slabWork, queryIds: qOutline('t', 'tf') });
  add({ element: S, section: 'Concrete', name: 'Formwork to slab edges', description: 'Formwork to edges of floor slab not exceeding 250mm high', unit: 'm', dims: [r2(cl)], working: 'External centre line', queryIds: qOutline('t') });
  add({ element: S, section: 'Concrete', name: `Concrete floor slab ${mm(slab)}mm`, description: `${mm(slab)}mm concrete class 25MPa surface bed`, unit: 'm3', dims: [...slabDims, slab], working: slabWork, queryIds: qOutline('t', 'tf', 'slab') });

  // ── WALLS ──
  const Wl = 'Walls';
  add({ element: Wl, section: 'Masonry', name: 'Damp proof course', description: `${mm(t)}mm wide DPC to base of walls`, unit: 'm', dims: [r2(clWalls - doorWidths)], working: `Centre line ${f(clWalls)} less door openings ${f(doorWidths)}`, queryIds: [...qW(), ...openQ] });
  add({ element: Wl, section: 'Masonry', name: `Blockwork ${mm(t)}mm`, description: `${mm(t)}mm hollow concrete blockwork in superstructure walls, cement-sand (1:4) mortar`, unit: 'm2', dims: [r2(clWalls), r2(wallH)], working: 'Centre line × wall height', queryIds: qW('wallH') });
  if (parH > 0 && parLen > 0) add({ element: Wl, section: 'Masonry', name: 'Blockwork to parapet', description: 'Blockwork in parapet walls', unit: 'm2', dims: [r2(parLen), r2(parH)], working: 'Parapet length × height', queryIds: q('parapetH', 'parapetLen') });
  inp.openings.forEach((o, i) =>
    add({ element: Wl, section: 'Masonry', name: `Ddt ${o.kind} ${o.tag}`, description: `Opening ${mm(o.w)} × ${mm(o.h)}`, unit: 'm2', timesing: o.count, dims: [o.w, o.h], deduct: true, working: `${o.count} No. from schedule`, queryIds: q(`open:${i}`).filter((x) => x !== qid.get('outline')) }),
  );
  const bfS = Math.max(1, Math.round(wallH / 0.6));
  add({ element: Wl, section: 'Masonry', name: 'Brickforce to walls', description: 'Brickforce in every third course of blockwork', unit: 'm', timesing: bfS, dims: [r2(clWalls)], working: `${f(wallH)} ÷ 0.60 = ${bfS} rows`, queryIds: qW('wallH') });
  add({ element: Wl, section: 'Concrete', name: 'Concrete in ring beam', description: 'Concrete class 25MPa in ring beam (reinforcement measured separately)', unit: 'm3', dims: [r2(clWalls), t, rbD], working: 'Centre line × wall thickness × beam depth', queryIds: qW('rbD') });
  add({ element: Wl, section: 'Concrete', name: 'Y12 bars to ring beam', description: 'High yield deformed bars 12mm diameter in ring beam (4 bars)', unit: 'm', timesing: 4, dims: [r2(clWalls)], working: '4 bars along the centre line', queryIds: qW() });
  const links = Math.ceil(clWalls / 0.2);
  add({ element: Wl, section: 'Concrete', name: 'R8 links to ring beam', description: 'Mild steel 8mm links at 200mm centres', unit: 'm', timesing: links, dims: [0.8], working: `${f(clWalls)} ÷ 0.20 = ${links} links × 0.80 girth`, queryIds: qW() });
  add({ element: Wl, section: 'Concrete', name: 'Formwork to ring beam sides', description: 'Formwork to sides of ring beam', unit: 'm2', timesing: 2, dims: [r2(clWalls), rbD], working: 'Both sides × beam depth', queryIds: qW('rbD') });

  // ── FLOORS ──
  add({ element: 'Floors', section: 'Finishes', name: 'Floor screed 30mm', description: '30mm cement-sand (1:3) screed to floors', unit: 'm2', dims: [r2(floorArea + ver)], working: `Floor area${ver > 0 ? ' + verandahs' : ''}`, queryIds: qW('ti', 'verandah') });

  // ── WINDOWS & DOORS ──
  const oq = (i: number) => q(`open:${i}`).filter((x) => x !== qid.get('outline'));
  inp.openings.forEach((o, i) => {
    if (o.kind === 'door') add({ element: 'Windows & Doors', section: 'Metalwork / Doors & Windows', name: `Door ${o.tag}`, description: `Door frame ${mm(o.w)} × ${mm(o.h)} complete with door and ironmongery`, unit: 'No', dims: [o.count], working: 'From door & window schedule', queryIds: oq(i) });
  });
  inp.openings.forEach((o, i) => {
    if (o.kind === 'window') add({ element: 'Windows & Doors', section: 'Metalwork / Doors & Windows', name: `Window ${o.tag}`, description: `Extruded aluminium window frame ${mm(o.w)} × ${mm(o.h)}`, unit: 'No', dims: [o.count], working: 'From door & window schedule', queryIds: oq(i) });
  });
  if (winArea > 0) add({ element: 'Windows & Doors', section: 'Metalwork / Doors & Windows', name: 'Glazing', description: '4mm clear glass to window frames', unit: 'm2', dims: [r2(winArea)], working: windows.map((o) => `${o.count}/${f(o.w)}×${f(o.h)}`).join(' + '), queryIds: inp.openings.flatMap((o, i) => (o.kind === 'window' ? oq(i) : [])) });

  // ── INTERNAL FINISHES ──
  const innerGirth = cl - 4 * t + 2 * intLen;
  const IF = 'Internal Finishes';
  add({ element: IF, section: 'Finishes', name: 'Internal plaster', description: '12mm cement-sand plaster to internal walls', unit: 'm2', dims: [r2(innerGirth), r2(wallH)], working: `Inside face of external walls ${f(cl - 4 * t)} + both faces of internal walls 2/${f(intLen)}`, queryIds: qW('wallH') });
  if (openArea > 0) add({ element: IF, section: 'Finishes', name: 'Ddt openings (internal plaster)', description: 'Deduct door and window openings', unit: 'm2', dims: [r2(openArea)], deduct: true, working: 'Total opening area from schedule', queryIds: openQ });
  add({ element: IF, section: 'Finishes', name: 'Paint internal walls', description: 'One undercoat and two coats PVA to internal plaster', unit: 'm2', dims: [r2(innerGirth * wallH - openArea)], working: 'Internal plaster area less openings', queryIds: [...qW('wallH'), ...openQ] });
  add({ element: IF, section: 'Carpentry', name: 'Ceiling boards', description: '12mm ceiling boards nailed to brandering', unit: 'm2', dims: [r2(floorArea)], working: 'Floor area inside walls', queryIds: qW('ti') });
  add({ element: IF, section: 'Carpentry', name: 'Brandering', description: '50 × 50mm SA pine brandering at 600mm centres', unit: 'm2', dims: [r2(floorArea)], working: 'Measured over the ceiling area', queryIds: qW('ti') });

  // ── EXTERNAL FINISHES ──
  const extGirth = cl + 4 * t;
  const extH = wallH + 0.15 + parH;
  const extOpen = winArea + doors.reduce((s, o) => s + o.w * o.h, 0); // windows + one door of each type assumed external
  add({ element: 'External Finishes', section: 'Finishes', name: 'External plaster', description: '15mm cement-sand plaster to external walls', unit: 'm2', dims: [r2(extGirth), r2(extH)], working: `External perimeter ${f(extGirth)} × height ${f(wallH)} + 0.15 + parapet ${f(parH)}`, queryIds: qOutline('t', 'wallH', 'parapetH') });
  if (extOpen > 0) add({ element: 'External Finishes', section: 'Finishes', name: 'Ddt openings (external plaster)', description: 'Deduct windows and external doors', unit: 'm2', dims: [r2(extOpen)], deduct: true, working: 'Windows + one door of each type assumed external', queryIds: openQ });
  add({ element: 'External Finishes', section: 'Finishes', name: 'Paint external walls', description: 'Exterior acrylic paint, two coats', unit: 'm2', dims: [r2(extGirth * extH - extOpen)], working: 'External plaster less openings', queryIds: [...qOutline('t', 'wallH', 'parapetH'), ...openQ] });

  // ── ROOF ──
  const R = 'Roof';
  if (roofL > 0 && roofW > 0) {
    const rad = (pitch * Math.PI) / 180;
    const slope = roofW / Math.cos(rad);
    const rise = roofW * Math.tan(rad);
    const trusses = Math.ceil(roofL / 1.2);
    const trussLen = r3(slope + roofW + rise);
    const purlinRows = Math.ceil(slope / 1.2) + 1;
    const rq = (...k: string[]) => q('roofL', 'roofW', 'pitch', ...k);
    add({ element: R, section: 'Carpentry', name: 'Wall plate 50 × 100', description: '50 × 100mm SA pine wall plate', unit: 'm', timesing: 2, dims: [r2(roofL)], working: 'Along both bearing walls', queryIds: q('roofL') });
    add({ element: R, section: 'Carpentry', name: 'Roof trusses 75 × 150 (provisional)', description: '75 × 150mm SA pine trusses at 1.2m centres (rafter + tie + post)', unit: 'm', timesing: trusses, dims: [trussLen], working: `${f(roofL)} ÷ 1.20 = ${trusses} trusses; rafter ${f(slope)} + tie ${f(roofW)} + post ${f(rise)} = ${trussLen.toFixed(3)}`, queryIds: rq() });
    add({ element: R, section: 'Carpentry', name: 'Purlins 50 × 75', description: '50 × 75mm SA pine purlins at 1.2m centres', unit: 'm', timesing: purlinRows, dims: [r2(roofL)], working: `Rafter ${f(slope)} ÷ 1.20 + 1 = ${purlinRows} rows`, queryIds: rq() });
    add({ element: R, section: 'Roofing', name: 'Roof sheeting', description: '0.5mm IBR pre-painted roof sheeting fixed to purlins', unit: 'm2', dims: [r2(roofL), r2(slope)], working: `Span ${f(roofW)} ÷ cos ${pitch}° = ${f(slope)} on slope`, queryIds: rq() });
    add({ element: R, section: 'Carpentry', name: 'Fascia board', description: '25 × 225mm fascia board', unit: 'm', dims: [r2(roofL)], working: 'Along the eaves', queryIds: q('roofL') });
  } else {
    add({ element: R, section: 'Roofing', name: 'Roof structure and covering (provisional)', description: 'Roof plan dimensions not read — provisional item', unit: 'Item', dims: [1], working: 'Enter the roof length and span to measure the roof', queryIds: q('roofL', 'roofW') });
  }

  // ── SERVICES ──
  add({ element: 'Services', section: 'Plumbing', name: 'Plumbing and drainage', description: 'Provisional sum for plumbing, sanitary fittings and drainage', unit: 'Item', dims: [1], working: 'Provisional', queryIds: [] });
  add({ element: 'Services', section: 'Electrical', name: 'Electrical installation', description: 'Provisional sum for electrical installation', unit: 'Item', dims: [1], working: 'Provisional', queryIds: [] });

  for (const qq of queries) qq.affects = items.filter((i) => i.queryIds.includes(qq.id)).map((i) => i.name).join(', ');
  return { items, keyFigures, queries };
}
