import { uid, type SheetMeta, type TextItem } from '../types';
import { parseDxf, type CadDrawing } from './dxf';
import { interpret, layerRole, metresPerUnit, type CadRole } from './interpret';

const LONG_EDGE = 4000; // px
const ROLE_COLOR: Partial<Record<CadRole, string>> = { wall: '#0f172a', foundation: '#334155', door: '#2563EB', window: '#0891B2', roof: '#9333EA', dimension: '#64748B', text: '#334155', services: '#16A34A', furniture: '#94A3B8' };

/** Drawing extents ignoring the odd stray object left far away from the building. */
function extents(d: CadDrawing): [number, number, number, number] {
  const xs = d.segs.flatMap((s) => [s.x1, s.x2]).sort((a, b) => a - b);
  const ys = d.segs.flatMap((s) => [s.y1, s.y2]).sort((a, b) => a - b);
  const span = (v: number[]): [number, number] => {
    const lo = v[Math.floor(v.length * 0.01)];
    const hi = v[Math.floor(v.length * 0.99)];
    const room = (hi - lo) * 0.25 || 1;
    return [Math.max(v[0], lo - room), Math.min(v[v.length - 1], hi + room)];
  };
  const [x0, x1] = span(xs);
  const [y0, y1] = span(ys);
  // Keep titles and notes written around the building, but not ones lost far away.
  const near = d.texts.filter((t) => t.x > x0 - (x1 - x0) / 2 && t.x < x1 + (x1 - x0) / 2 && t.y > y0 - (y1 - y0) / 2 && t.y < y1 + (y1 - y0) / 2);
  return near.reduce<[number, number, number, number]>(
    (b, t) => [Math.min(b[0], t.x), Math.min(b[1], t.y - t.h), Math.max(b[2], t.x + t.s.length * t.h * 0.6), Math.max(b[3], t.y + t.h * 1.5)],
    [x0, y0, x1, y1],
  );
}

/** Read a DXF, draw its model space to an image at an exact scale, and measure the walls. */
export async function loadDxf(file: File, onProgress?: (msg: string) => void): Promise<{ meta: SheetMeta; blob: Blob }> {
  onProgress?.('Reading the AutoCAD drawing…');
  const d = parseDxf(await file.text());
  if (!d.segs.length) throw new Error(`${file.name}: nothing to show in model space. In AutoCAD, check that the drawing is in the Model tab and its layers are on.`);
  const k = metresPerUnit(d).k;
  const [x0, y0, x1, y1] = extents(d);
  const px = LONG_EDGE / Math.max(x1 - x0, y1 - y0); // pixels per drawing unit
  const pad = 60;
  const width = Math.max(1, Math.round((x1 - x0) * px)) + 2 * pad;
  const height = Math.max(1, Math.round((y1 - y0) * px)) + 2 * pad;
  const X = (x: number) => (x - x0) * px + pad;
  const Y = (y: number) => (y1 - y) * px + pad;

  onProgress?.('Drawing model space…');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  const byLayer = new Map<string, typeof d.segs>();
  for (const s of d.segs) {
    const key = s.dim ? '\u0000dim' : s.layer;
    const l = byLayer.get(key);
    if (l) l.push(s);
    else byLayer.set(key, [s]);
  }
  for (const [name, list] of byLayer) {
    const role = name === '\u0000dim' ? 'dimension' : layerRole(name);
    ctx.strokeStyle = ROLE_COLOR[role] ?? '#475569';
    ctx.lineWidth = role === 'wall' ? 3 : 1.4;
    ctx.beginPath();
    for (const s of list) {
      ctx.moveTo(X(s.x1), Y(s.y1));
      ctx.lineTo(X(s.x2), Y(s.y2));
    }
    ctx.stroke();
  }
  const text: TextItem[] = [];
  for (const t of d.texts) {
    const h = t.h * px;
    const rad = (t.a * Math.PI) / 180;
    if (h >= 4 && h < height) {
      ctx.save();
      ctx.translate(X(t.x), Y(t.y));
      ctx.rotate(-rad);
      ctx.fillStyle = ROLE_COLOR[t.dim ? 'dimension' : 'text']!;
      ctx.font = `${h * 1.2}px sans-serif`;
      ctx.fillText(t.s, 0, 0);
      ctx.restore();
    }
    const w = t.s.length * h * 0.6;
    text.push({ s: t.s, x: X(t.x) + (Math.cos(rad) * w) / 2, y: Y(t.y) - (Math.sin(rad) * w) / 2, w, h, a: Math.round(t.a) });
  }
  onProgress?.('Measuring walls and openings…');
  const cad = interpret(d);
  const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
  return {
    blob,
    meta: {
      id: uid(),
      name: file.name.replace(/\.dxf$/i, ''),
      source: 'dxf',
      width,
      height,
      pxPerPaperMm: null,
      scale: { mPerPx: k / px, label: 'True size (AutoCAD)' },
      scaleSource: 'auto',
      regions: [],
      text,
      cad,
    },
  };
}
