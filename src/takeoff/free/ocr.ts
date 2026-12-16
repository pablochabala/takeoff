// Free on-device OCR of dimension figures (tesseract.js — no API key, nothing sent to an AI service).
// CAD PDFs often draw dimension text as lines, so the only way to read "11950" is to recognise it
// from the image. Horizontal figures are read as-is; vertical ones by rotating the page 90°.

export type OcrNum = { value: number; conf: number; x: number; y: number; dir: 'h' | 'v' };

type Rect = [number, number, number, number]; // fractions of the image

export async function ocrNumbers(blob: Blob, onProgress: (msg: string) => void, area: Rect = [0, 0, 1, 1], rotations: Array<0 | 90> = [0, 90]): Promise<OcrNum[]> {
  const { createWorker, PSM } = await import('tesseract.js');
  onProgress('Loading the text reader (first time only)…');
  const worker = await createWorker('eng');
  await worker.setParameters({ tessedit_char_whitelist: '0123456789', tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const img = await createImageBitmap(blob);
  const [x0, y0, x1, y1] = area;
  const sx = Math.round(x0 * img.width);
  const sy = Math.round(y0 * img.height);
  const sw = Math.round((x1 - x0) * img.width);
  const sh = Math.round((y1 - y0) * img.height);
  const out: OcrNum[] = [];
  try {
    for (const rot of rotations) {
      onProgress(rot ? 'Reading vertical dimensions…' : 'Reading horizontal dimensions…');
      const c = document.createElement('canvas');
      c.width = rot ? sh : sw;
      c.height = rot ? sw : sh;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      if (rot) {
        ctx.translate(c.width, 0);
        ctx.rotate(Math.PI / 2);
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const { data } = await worker.recognize(c, {}, { blocks: true });
      const words = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
      for (const w of words) {
        if (!/^\d{3,5}$/.test(w.text) || w.confidence < 60) continue;
        const cx = (w.bbox.x0 + w.bbox.x1) / 2;
        const cy = (w.bbox.y0 + w.bbox.y1) / 2;
        // Map back to un-rotated page fractions.
        const px = rot ? sx + cy : sx + cx;
        const py = rot ? sy + (c.width - cx) : sy + cy;
        out.push({ value: +w.text, conf: w.confidence, x: px / img.width, y: py / img.height, dir: rot ? 'v' : 'h' });
      }
    }
  } finally {
    img.close();
    await worker.terminate();
  }
  return out;
}

/**
 * The overall dimension of a plan is the largest figure on it (written top and bottom, or on both
 * sides). Take the largest confidently read figure; "repeated" tells whether it was read twice.
 * (Choosing a repeated figure first is wrong: room chains such as 7000 also repeat top and bottom.)
 */
export function pickOverall(nums: OcrNum[], dir: 'h' | 'v', min = 2000): { value: number; repeated: boolean } | null {
  const xs = nums.filter((n) => n.dir === dir && n.value >= min && n.value <= 60000);
  const confident = xs.filter((n) => n.conf >= 85);
  const pool = confident.length ? confident : xs.filter((n) => xs.filter((m) => m.value === n.value).length >= 2);
  if (!pool.length) return null;
  const value = Math.max(...pool.map((n) => n.value));
  return { value, repeated: xs.filter((n) => n.value === value).length >= 2 };
}
