import type { CadFacts } from '../cad/interpret';
import { categoryColor, uid, type AutoState, type AutoView, type MeasureType, type Measurement, type TakeoffDoc } from '../types';
import { computeTakeoff, defaultInputs, type Opening, type QuickInputs } from './engine';
import { ocrNumbers, pickOverall } from './ocr';
import { detectViews, readSchedule, readSpecs, readStatedArea } from './readText';

// Free auto takeoff, step 1: read everything we can from the drawings without AI.
//   • view titles + scales, schedule and construction notes from the PDF's own text
//   • overall dimensions by on-device OCR of the floor plan and roof plan
// Anything not found keeps a typical value and is marked "assumed" → it becomes an engineer query.

export type FreeReading = { views: AutoView[]; inputs: QuickInputs; facts: string[] };

const m = (mm: number) => Math.round(mm) / 1000;

export async function readDrawings(doc: TakeoffDoc, blobs: Map<string, Blob>, sheetIds: string[], onProgress: (msg: string) => void): Promise<FreeReading> {
  const sheets = sheetIds.map((id) => doc.sheets.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
  const inputs = defaultInputs();
  const facts: string[] = [];

  onProgress('Finding plans, elevations and sections…');
  const found = sheets.flatMap((s) => detectViews(s));
  const views: AutoView[] = found.map(({ titleX: _x, titleY: _y, ...v }) => v);
  if (found.length) facts.push(`Views found: ${found.map((v) => `${v.name}${v.scaleLabel ? ` (${v.scaleLabel})` : ''}`).join(', ')}`);

  Object.assign(inputs, readSpecs(sheets));
  inputs.ti = { value: inputs.t.value, source: inputs.t.source === 'text' ? 'text' : 'assumed', note: 'Taken as the external wall thickness' };
  if (inputs.tf.source === 'assumed') inputs.tf.note = 'Assumed 200mm solid-filled blockwork below DPC. Check the foundation detail.';
  inputs.openings = readSchedule(sheets);
  if (inputs.openings.length) facts.push(`Schedule: ${inputs.openings.map((o) => `${o.tag} (${o.count} No.${o.source === 'text' ? ` ${Math.round(o.w * 1000)}×${Math.round(o.h * 1000)}` : ''})`).join(', ')}`);
  const area = readStatedArea(sheets);
  if (area) facts.push(`Stated building area: ${area} m²`);
  inputs.statedArea = area;

  // ── AutoCAD file: the walls are measured, so nothing has to be guessed from a picture ──
  const cad = sheets.map((s) => s.cad).find((c) => c?.plan) ?? null;
  if (cad) applyCad(cad, inputs, facts);
  else for (const s of sheets) if (s.cad) facts.push(`${s.name}: no walls recognised. Put walls on a layer with “wall” in its name.`);

  // ── Floor plan: overall length and width by OCR ──
  const floor = found.find((v) => v.kind === 'plan' && /FLOOR/i.test(v.name)) ?? found.find((v) => v.kind === 'plan' && !/ROOF|FOUNDATION|SITE/i.test(v.name));
  const floorBlob = floor ? blobs.get(floor.sheetId) : sheets[0] && blobs.get(sheets[0].id);
  if (floorBlob && !cad) {
    const pad = 0.04;
    const box: [number, number, number, number] = floor
      ? [Math.max(0, floor.bbox[0] - pad), Math.max(0, floor.bbox[1] - pad), Math.min(1, floor.bbox[2] + pad), Math.min(1, floor.bbox[3] + pad)]
      : [0, 0, 1, 1];
    const nums = await ocrNumbers(floorBlob, (msg) => onProgress(`Floor plan: ${msg}`), box);
    const L = pickOverall(nums, 'h');
    const W = pickOverall(nums, 'v');
    const note = (v: { value: number; repeated: boolean }) => `Overall ${v.value} — the largest figure on the floor plan${v.repeated ? ', read twice' : ', read once'}`;
    if (L) inputs.L = { value: m(L.value), source: 'ocr', note: note(L) };
    if (W) inputs.W = { value: m(W.value), source: 'ocr', note: note(W) };
    facts.push(`Floor plan figures read: ${[...new Set(nums.map((n) => n.value))].sort((a, b) => b - a).slice(0, 12).join(', ')}`);
  }
  if (!inputs.L.value || !inputs.W.value) {
    inputs.L.note = 'Could not read the overall length — type it from the floor plan';
    inputs.W.note = 'Could not read the overall width — type it from the floor plan';
  }

  // ── Internal walls: rule of thumb until the engineer measures them ──
  const mgExt = 2 * (inputs.L.value + inputs.W.value) - 4 * inputs.t.value;
  if (!cad) inputs.intLen = {
    value: Math.round(mgExt * 0.5 * 100) / 100,
    source: 'assumed',
    note: 'Estimated as half the external centre line (typical small house). Add up the actual internal walls from the floor plan.',
  };
  inputs.intFoundLen = {
    value: inputs.intLen.value,
    source: 'assumed',
    note: 'Taken as the internal walls. Add the internal foundations from the foundation plan, measured to the external trench centre lines.',
  };

  // ── Roof plan: length by OCR; width taken from the building ──
  const roof = found.find((v) => v.kind === 'plan' && /ROOF/i.test(v.name));
  const roofBlob = roof && blobs.get(roof.sheetId);
  let roofRead = false;
  if (roofBlob && inputs.L.value && !cad) {
    const nums = await ocrNumbers(roofBlob, (msg) => onProgress(`Roof plan: ${msg}`), [0, 0, 1, 1], [0]);
    const Lmm = inputs.L.value * 1000;
    const cands = nums.filter((n) => n.dir === 'h' && n.value >= Lmm * 0.8 && n.value <= Lmm * 1.4).map((n) => n.value);
    if (cands.length) {
      const v = Math.max(...cands);
      inputs.roofL = { value: m(v), source: 'ocr', note: `Roof length ${v} read on the roof plan` };
      roofRead = true;
    }
  }
  if (!roofRead) inputs.roofL = { value: inputs.L.value, source: 'assumed', note: 'Roof length taken as the building length — check the roof plan for overhangs' };
  inputs.roofW = { value: inputs.W.value, source: 'assumed', note: 'Roof span taken as the building width — check the roof plan / section for overhangs' };

  // Notes for the assumed section figures.
  inputs.fdepth.note = 'Typical 0.70 to top of footing + 0.20 footing = 0.90 below ground; the trench depth deducts the topsoil. Check the section.';
  inputs.fwallH.note = 'Typical: top of footing to DPC. Check the section.';
  inputs.wallH.note = 'Typical 2.80 m from DPC to top of ring beam. Check the section / elevations.';
  inputs.parapetH.note = 'Assumed no parapet. Check the elevations.';
  inputs.parapetLen.note = 'Length of wall carrying a parapet (roof plan / elevations).';
  inputs.verandah.note = 'Verandah slabs outside the walls that also get hardcore (floor plan). 0 if none.';
  inputs.pitch.note = 'Assumed 10°. Check the section for the roof pitch.';
  return { views, inputs, facts };
}

/** Use the walls and openings measured from an AutoCAD file. */
function applyCad(cad: CadFacts, inputs: QuickInputs, facts: string[]) {
  const p = cad.plan!;
  const how = p.fromWallLayer ? 'Measured from the wall layers' : 'Measured from parallel lines — no wall layer was found, so please check';
  const f = (value: number, note: string) => ({ value: Math.round(value * 1000) / 1000, source: p.fromWallLayer ? ('cad' as const) : ('assumed' as const), note });
  inputs.L = f(p.L, how);
  inputs.W = f(p.W, how);
  inputs.t = f(p.t, 'Distance between the two faces of the external walls');
  inputs.ti = f(p.ti, 'Distance between the two faces of the internal walls');
  inputs.intLen = f(p.intLen, 'Internal wall centre lines added up, across door openings');
  if (p.closed) inputs.measured = { area: p.area, girth: p.extLen };
  else inputs.W.note += '. The external walls do not form a closed outline, so a plain rectangle was used';

  facts.push(`AutoCAD drawing in ${cad.units}${cad.unitsNote ? ` — ${cad.unitsNote}` : ''}`);
  facts.push(`Walls: external centre line ${p.extLen.toFixed(2)} m, internal ${p.intLen.toFixed(2)} m, area ${p.area.toFixed(2)} m²`);
  facts.push(`Layers: ${cad.layers.slice(0, 12).map((l) => `${l.name} (${l.role})`).join(', ')}`);
  if (cad.overridden.length) facts.push(`⚠ Dimensions typed over in AutoCAD that disagree with the drawing: ${cad.overridden.join('; ')}`);
  const skipped = Object.entries(cad.skipped);
  if (skipped.length) facts.push(`Not drawn or measured: ${skipped.map(([k, n]) => `${n} ${k}`).join(', ')}`);

  if (cad.openings.length) {
    // The plan gives the numbers; the schedule fills in sizes the blocks do not carry.
    const schedule = inputs.openings;
    inputs.openings = cad.openings.map((o): Opening => {
      const row = schedule.find((s) => s.source === 'text' && s.tag.split(/\s*,\s*/).includes(o.tag.toUpperCase()));
      const w = o.w ?? row?.w;
      const h = o.h ?? row?.h;
      return {
        tag: o.tag,
        kind: o.kind,
        count: o.count,
        w: w ?? (o.kind === 'door' ? 0.9 : 1.2),
        h: h ?? (o.kind === 'door' ? 2.1 : 1.2),
        source: w && h ? 'cad' : 'assumed',
        note: w && h ? undefined : w ? `Width ${Math.round(w * 1000)} measured on the plan; a plan does not show the height, so it was assumed.` : undefined,
      };
    });
  }
}

const TYPE_OF: Record<string, MeasureType> = { m: 'linear', m2: 'area', m3: 'volume', No: 'count', Item: 'count' };
const WASTE: Record<MeasureType, number> = { linear: 5, area: 5, volume: 5, count: 0 };

/** Free auto takeoff, step 2: calculate the takeoff and convert it for the document. */
export function calculate(inputs: QuickInputs, views: AutoView[], facts: string[], doc: TakeoffDoc, sheetIds: string[]) {
  const { items, keyFigures, queries } = computeTakeoff(inputs);
  const categories = [...doc.categories];
  const sheetFor = (element: string) => {
    const want = element === 'Roof' ? /ROOF/i : element === 'Substructure' ? /FOUNDATION|SECTION/i : /FLOOR/i;
    return views.find((v) => want.test(v.name))?.sheetId ?? sheetIds[0];
  };
  const measurements: Measurement[] = items.map((it) => {
    if (!categories.includes(it.section)) categories.push(it.section);
    const type = TYPE_OF[it.unit] ?? 'count';
    return {
      id: uid(),
      sheetId: sheetFor(it.element),
      type,
      name: it.name,
      description: it.description,
      category: it.section,
      color: categoryColor(it.section, categories),
      timesing: it.timesing,
      wastePct: it.unit === 'Item' ? 0 : WASTE[type],
      rateUsd: 0,
      depthM: null,
      points: [],
      holes: [],
      source: 'auto',
      dims: it.dims,
      deduct: it.deduct,
      unit: it.unit === 'Item' ? 'Item' : undefined,
      working: it.working,
      confidence: it.confidence,
      ref: '',
      element: it.element,
      step: it.step,
      queryIds: it.queryIds.length ? it.queryIds : undefined,
    };
  });
  const auto: AutoState = { mode: 'free', inputs, views, facts, keyFigures, queries, summary: '', sheetIds, runAt: new Date().toISOString() };
  return { measurements, categories, auto };
}
