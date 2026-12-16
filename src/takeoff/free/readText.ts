import type { AutoView, SheetMeta, TextItem } from '../types';
import type { Field, Opening, QuickInputs } from './engine';

// Free reading of the text a CAD PDF already contains: view titles and scales,
// the door & window schedule and the foundation/section notes. No AI involved.

const VIEW_PATTERNS: Array<{ re: RegExp; kind: AutoView['kind'] }> = [
  { re: /\b((GROUND|FIRST|SECOND|UPPER|LOWER)\s+)?FLOOR\s+PLAN\b/i, kind: 'plan' },
  { re: /\bFOUNDATION\s+PLAN\b/i, kind: 'plan' },
  { re: /\bROOF\s+PLAN\b/i, kind: 'plan' },
  { re: /\bSITE\s+PLAN\b|\bLAYOUT\s+PLAN\b/i, kind: 'plan' },
  { re: /\b(FRONT|REAR|BACK|SIDE|LEFT|RIGHT|NORTH|SOUTH|EAST|WEST)(\s+SIDE)?\s+ELEVATION\b/i, kind: 'elevation' },
  { re: /\bELEVATION\b/i, kind: 'elevation' },
  { re: /\bSECTION\b/i, kind: 'section' },
  { re: /\bSCHEDULE\b/i, kind: 'schedule' },
  { re: /\bDETAIL\b/i, kind: 'detail' },
];

export type FoundView = AutoView & { titleX: number; titleY: number };

/** Find view titles ("FLOOR PLAN", "SECTION X-X", …) and the scale written next to each. */
export function detectViews(sheet: SheetMeta): FoundView[] {
  const text = sheet.text ?? [];
  const W = sheet.width;
  const H = sheet.height;
  const titles: Array<{ it: TextItem; kind: AutoView['kind'] }> = [];
  for (const it of text) {
    if (it.s.length > 40) continue; // notes, not titles
    const p = VIEW_PATTERNS.find((p) => p.re.test(it.s));
    if (p && !/SCALE/i.test(it.s)) titles.push({ it, kind: p.kind });
  }
  const scales = text.filter((t) => /SCALE\s*1\s*:\s*\d+/i.test(t.s));
  const views: FoundView[] = titles.map(({ it, kind }) => {
    const near = scales
      .map((s) => ({ s, d: Math.hypot(s.x - it.x, s.y - it.y) }))
      .filter((o) => o.d < Math.max(W, H) * 0.06)
      .sort((a, b) => a.d - b.d)[0];
    return {
      sheetId: sheet.id,
      kind,
      name: it.s.replace(/\s+/g, ' ').trim(),
      scaleLabel: near ? near.s.s.replace(/\s+/g, ' ').toUpperCase() : '',
      bbox: [0, 0, 1, 1],
      provides: '',
      titleX: it.x / W,
      titleY: it.y / H,
    };
  });
  // Approximate each view's extent: titles sit under the bottom-left of their view.
  for (const v of views) {
    const right = Math.min(0.97, ...views.filter((o) => o !== v && o.titleX > v.titleX + 0.05 && Math.abs(o.titleY - v.titleY) < 0.3).map((o) => o.titleX - 0.02));
    const top = Math.max(0.04, ...views.filter((o) => o !== v && o.titleY < v.titleY - 0.05 && Math.abs(o.titleX - v.titleX) < 0.25).map((o) => o.titleY + 0.03));
    v.bbox = [Math.max(0.03, v.titleX - 0.04), top, right, Math.min(0.97, v.titleY + 0.04)];
  }
  return views;
}

const field = (value: number, source: Field['source'], note?: string): Field => ({ value, source, note });

/** Wall, slab, hardcore and footing sizes from section / foundation-detail notes. */
export function readSpecs(sheets: SheetMeta[]): Partial<QuickInputs> {
  const all = sheets.flatMap((s) => s.text ?? []);
  const joined = all.map((t) => t.s).join(' | ');
  const out: Partial<QuickInputs> = {};
  // Wall notes; a note followed by "solid filled …" (or mentioning foundation) is the wall below DPC.
  const wallRe = /(\d{3})\s*mm\s*(thick\s*)?(hollow\s*)?(concrete\s*)?(block|brick)/i;
  const walls = all
    .map((t, i) => ({ s: t.s, next: all[i + 1]?.s ?? '' }))
    .filter((w) => wallRe.test(w.s))
    .map((w) => ({ mm: +w.s.match(wallRe)![1], text: w.s, foundation: /solid\s*filled|foundation|below\s*dpc/i.test(`${w.s} ${w.next}`) }));
  const superW = walls.find((w) => !w.foundation) ?? walls[0];
  const foundW = walls.find((w) => w.foundation && w !== superW);
  if (superW) out.t = field(superW.mm / 1000, 'text', `Read from note “${superW.text}”`);
  if (foundW) out.tf = field(foundW.mm / 1000, 'text', `Read from foundation detail “${foundW.text} … solid filled”`);
  const slab = joined.match(/(\d{2,3})\s*mm\s*thick[^|]{0,30}slab/i) ?? joined.match(/slab[^|]{0,20}?(\d{2,3})\s*mm/i);
  if (slab) out.slab = field(+slab[1] / 1000, 'text', `Read from note “${slab[0]}”`);
  const hc = joined.match(/(\d{3})\s*mm[^|]{0,30}hardcore/i);
  if (hc) out.hardcore = field(+hc[1] / 1000, 'text', `Read from note “${hc[0]}”`);
  // Strip footing: the foundation detail usually labels footing width and thickness with plain figures.
  const nums = all.filter((t) => /^\d{3}$/.test(t.s)).map((t) => +t.s);
  if (nums.includes(600) && (nums.includes(200) || nums.includes(230) || nums.includes(250))) {
    const ft = nums.includes(200) ? 200 : nums.includes(230) ? 230 : 250;
    out.fw = field(0.6, 'text', 'Footing width 600 read from the foundation detail');
    out.ft = field(ft / 1000, 'text', `Footing thickness ${ft} read from the foundation detail`);
  }
  return out;
}

/** Door & window schedule: tags (“D3, D4, D6”) and sizes (“2400 / 1800 mm”, “900X2000MM”) by column. */
export function readSchedule(sheets: SheetMeta[]): Opening[] {
  const out: Opening[] = [];
  for (const sh of sheets) {
    const text = sh.text ?? [];
    const tagItems = text.filter((t) => /^([DW]\d{1,2})(\s*,\s*[DW]\d{1,2})*$/i.test(t.s.replace(/\s+/g, ' ').trim()));
    const sizeItems = text
      .map((t) => ({ t, m: t.s.match(/(\d{3,4})\s*(?:\/|x|×)\s*(\d{3,4})\s*mm/i) }))
      .filter((o): o is { t: TextItem; m: RegExpMatchArray } => !!o.m);
    for (const tag of tagItems) {
      const tags = tag.s.toUpperCase().split(/\s*,\s*/);
      const kind: Opening['kind'] = tags[0].startsWith('W') ? 'window' : 'door';
      // A schedule column: the size label sits below the tag in the same column (as seen on the page).
      const size = sizeItems
        .map((o) => ({ ...o, d: Math.abs(o.t.x - tag.x), below: o.t.y > tag.y }))
        .filter((o) => o.below && o.d < sh.width * 0.045)
        .sort((a, b) => a.d - b.d)[0];
      const label = tags.join(', ');
      if (size) {
        out.push({ tag: label, kind, w: +size.m[1] / 1000, h: +size.m[2] / 1000, count: tags.length, source: 'text' });
      } else {
        out.push({ tag: label, kind, w: kind === 'door' ? 0.9 : 1.2, h: kind === 'door' ? 2.1 : 1.2, count: tags.length, source: 'assumed' });
      }
    }
  }
  // A tag used for different sizes is a drawing error the engineer must resolve.
  for (const o of out) {
    const same = out.filter((x) => x.tag === o.tag && (x.w !== o.w || x.h !== o.h));
    if (same.length) o.note = `The schedule uses tag ${o.tag} for ${same.length + 1} different sizes — confirm which tags and how many of each.`;
  }
  return out;
}

/** "TOTAL BUILDING AREA = 86.0M²" style notes, useful as a cross-check. */
export function readStatedArea(sheets: SheetMeta[]): number | null {
  for (const t of sheets.flatMap((s) => s.text ?? [])) {
    const m = t.s.match(/(?:TOTAL\s*)?BUILDING\s*AREA\s*=?\s*([\d.]+)\s*M/i);
    if (m) return +m[1];
  }
  return null;
}
