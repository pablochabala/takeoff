import { useEffect, useState } from 'react';
import { track } from '../lib/telemetry';
import { FIELD_LABELS, type Field, type FieldKey, type Opening, type Piece, type QuickInputs, type Source } from './free/engine';
import { calculate, readDrawings } from './free/freeReader';
import type { AutoState, AutoView, Measurement, TakeoffDoc } from './types';

// Free Auto takeoff — no API key. Reads the drawings on this device (PDF text + OCR), lets the
// engineer confirm the key figures, then calculates the full takeoff in the taking-off order.

type Phase = { k: 'setup' } | { k: 'reading'; msg: string; started: number } | { k: 'form' } | { k: 'error'; msg: string };

const GROUPS: Array<{ title: string; fields: FieldKey[] }> = [
  { title: 'From the floor plan (overhead view)', fields: ['L', 'W', 't', 'ti', 'intLen', 'verandah'] },
  { title: 'From the foundation plan, section and foundation detail', fields: ['fw', 'ft', 'tf', 'topsoil', 'fdepth', 'fwallH', 'intFoundLen', 'hardcore', 'slab'] },
  { title: 'Walls and roof (section, elevations, roof plan)', fields: ['wallH', 'rbD', 'parapetH', 'parapetLen', 'roofL', 'roofW', 'pitch'] },
];

const SOURCE_LABEL: Record<Source, string> = {
  text: 'Read from drawing',
  ocr: 'Read by OCR',
  cad: 'Measured in CAD',
  assumed: 'Assumed — confirm',
  engineer: 'Entered by you',
};

export default function FreeDialog({
  doc,
  urls,
  activeId,
  edit,
  onViews,
  onApply,
  onUseAI,
  onClose,
}: {
  doc: TakeoffDoc;
  urls: Map<string, string>;
  activeId: string | null;
  /** Open straight on the key-figures form with the figures used last time. */
  edit?: boolean;
  onViews: (views: AutoView[], facts: string[], sheetIds: string[]) => void;
  onApply: (measurements: Measurement[], categories: string[], auto: AutoState) => void;
  onUseAI: () => void;
  onClose: () => void;
}) {
  const startEditing = !!(edit && doc.auto?.inputs);
  const [picked, setPicked] = useState<string[]>(() => (startEditing ? doc.auto!.sheetIds : doc.sheets.slice(0, 8).map((s) => s.id)));
  const [phase, setPhase] = useState<Phase>(startEditing ? { k: 'form' } : { k: 'setup' });
  const [inputs, setInputs] = useState<QuickInputs | null>(startEditing ? structuredClone(doc.auto!.inputs!) : null);
  const [views, setViews] = useState<AutoView[]>(startEditing ? doc.auto!.views : []);
  const [facts, setFacts] = useState<string[]>(startEditing ? doc.auto!.facts : []);

  async function read() {
    const started = Date.now();
    setPhase({ k: 'reading', msg: 'Starting…', started });
    track('free_takeoff_started', { sheets: picked.length });
    try {
      const blobs = new Map<string, Blob>();
      for (const id of picked) {
        const u = urls.get(id);
        if (u) blobs.set(id, await (await fetch(u)).blob());
      }
      const r = await readDrawings(doc, blobs, picked, (msg) => setPhase({ k: 'reading', msg, started }));
      setInputs(r.inputs);
      setViews(r.views);
      setFacts(r.facts);
      onViews(r.views, r.facts, picked);
      track('free_takeoff_read', { seconds: Math.round((Date.now() - started) / 1000), inputs: r.inputs, views: r.views.length, facts: r.facts });
      setPhase({ k: 'form' });
    } catch (e) {
      setPhase({ k: 'error', msg: e instanceof Error ? e.message : 'Could not read the drawings.' });
    }
  }

  // Changing the outline by hand replaces the one measured from CAD.
  const setField = (k: FieldKey, value: number) =>
    setInputs((p) => (p ? { ...p, ...(k === 'L' || k === 'W' ? { measured: undefined } : {}), [k]: { ...p[k], value, source: 'engineer' } as Field } : p));
  const setOpening = (i: number, patch: Partial<Opening>) =>
    setInputs((p) => (p ? { ...p, openings: p.openings.map((o, j) => (j === i ? { ...o, ...patch, source: 'engineer', note: undefined } : o)) } : p));
  const setPiece = (i: number, patch: Partial<Piece>) =>
    setInputs((p) => (p ? { ...p, pieces: p.pieces.map((o, j) => (j === i ? { ...o, ...patch, source: 'engineer' } : o)) } : p));

  const assumed = inputs
    ? (Object.keys(FIELD_LABELS) as Array<keyof typeof FIELD_LABELS>).filter((k) => inputs[k].source === 'assumed').length +
      inputs.openings.filter((o) => o.source === 'assumed' || o.note).length
    : 0;
  const ready = !!inputs && inputs.L.value > 0 && inputs.W.value > 0;
  const close = phase.k === 'reading' ? undefined : onClose;

  return (
    <div className="modal-bg" onClick={close}>
      <div className={`modal ${phase.k === 'form' ? 'modal-xwide' : 'modal-wide'}`} role="dialog" aria-modal="true" aria-label="Auto takeoff" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{startEditing ? 'Key figures' : 'Auto takeoff'} <span className="free-pill">Free · on this device</span></h3>
          {close && <button className="modal-x" onClick={close} aria-label="Close">×</button>}
        </div>

        {phase.k === 'setup' && (
          <>
            <p>
              TakeoffPro reads your drawings <strong>on this device</strong> — no account or API key needed: it finds the plan, elevation and section views, reads the
              door &amp; window schedule and construction notes, and reads the overall dimensions from the floor plan. You then confirm the key figures and it calculates
              the takeoff in the standard order.
            </p>
            <div className="sheet-picks">
              {doc.sheets.map((s) => (
                <label key={s.id} className="check-row">
                  <input type="checkbox" checked={picked.includes(s.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, s.id].slice(0, 8) : picked.filter((x) => x !== s.id))} />
                  <span>{s.name}{s.id === activeId ? ' (showing)' : ''}</span>
                </label>
              ))}
            </div>
            <p className="muted small">An AutoCAD DXF is measured in seconds from the walls themselves. A PDF takes about 1–2 minutes; photos are read less reliably.</p>
            <div className="modal-actions">
              <button className="btn btn-accent" disabled={!picked.length} onClick={read}>Read drawings</button>
              <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
              <button className="linklike small" onClick={onUseAI}>Use AI takeoff instead (needs setup)</button>
            </div>
          </>
        )}

        {phase.k === 'reading' && (
          <div className="auto-running">
            <div className="spinner" />
            <p><strong>{phase.msg}</strong></p>
            <p className="muted small">Views → schedule → notes → floor plan dimensions → roof plan. Keep this page open. <Elapsed since={phase.started} /></p>
          </div>
        )}

        {phase.k === 'error' && (
          <>
            <p className="form-error">{phase.msg}</p>
            <div className="modal-actions">
              <button className="btn btn-primary" onClick={read}>Try again</button>
              <button className="btn btn-secondary" onClick={onClose}>Close</button>
            </div>
          </>
        )}

        {phase.k === 'form' && inputs && (
          <>
            {!startEditing && (
              <p className="small">
                Found <strong>{views.length} view{views.length === 1 ? '' : 's'}</strong> (outlined on the drawing).{' '}
                {assumed > 0 ? (
                  <>Check the <span className="src-badge assumed">Assumed</span> figures — they become queries until you confirm them.</>
                ) : (
                  'Everything was read from the drawings.'
                )}
              </p>
            )}
            {facts.length > 0 && (
              <details>
                <summary>What was read ({facts.length})</summary>
                <ul className="small">{facts.map((f, i) => <li key={i}>{f}</li>)}</ul>
              </details>
            )}
            <div className="kf-form">
              {GROUPS.map((g) => (
                <fieldset key={g.title}>
                  <legend>{g.title}</legend>
                  {g.fields.map((k) => {
                    const meta = FIELD_LABELS[k];
                    const fld = inputs[k];
                    return (
                      <label key={k} className={`kf-field src-${fld.source}`}>
                        <span className="kf-label">
                          {meta.label} <span className={`src-badge ${fld.source}`}>{SOURCE_LABEL[fld.source]}</span>
                        </span>
                        <span className="kf-input">
                          <input type="number" step="0.01" min="0" value={Number.isFinite(fld.value) ? fld.value : ''} onChange={(e) => setField(k, Number(e.target.value))} />
                          <em>{meta.unit}</em>
                        </span>
                        {(fld.note || meta.hint) && <span className="kf-note">{fld.note ?? meta.hint}</span>}
                      </label>
                    );
                  })}
                </fieldset>
              ))}
              <fieldset className="table-fieldset">
                <legend>Building outline — extra pieces</legend>
                <p className="kf-note">
                  For L-shaped or stepped buildings: enter the main rectangle above, then each projecting piece here (length along the wall × how far it sticks out).
                  {inputs.statedArea ? ` The drawing states a building area of ${inputs.statedArea} m²; the outline now gives ${(inputs.measured?.area ?? inputs.L.value * inputs.W.value + inputs.pieces.reduce((t, p) => t + p.l * p.d, 0)).toFixed(2)} m².` : ''}
                </p>
                {inputs.pieces.length > 0 && (
                  <table className="open-table">
                    <thead>
                      <tr><th>Piece</th><th>Length m</th><th>Projects m</th><th /></tr>
                    </thead>
                    <tbody>
                      {inputs.pieces.map((p, i) => (
                        <tr key={i}>
                          <td><input value={p.name} onChange={(e) => setPiece(i, { name: e.target.value })} /></td>
                          <td><input type="number" min="0" step="0.01" value={p.l} onChange={(e) => setPiece(i, { l: Number(e.target.value) })} /></td>
                          <td><input type="number" min="0" step="0.01" value={p.d} onChange={(e) => setPiece(i, { d: Number(e.target.value) })} /></td>
                          <td><button className="linklike danger small" onClick={() => setInputs({ ...inputs, pieces: inputs.pieces.filter((_, j) => j !== i) })} aria-label="Remove">✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <button className="btn btn-secondary small-btn" onClick={() => setInputs({ ...inputs, measured: undefined, pieces: [...inputs.pieces, { name: `Piece ${inputs.pieces.length + 1}`, l: 0, d: 0, source: 'engineer' }] })}>
                  + Add projecting piece
                </button>
              </fieldset>
              <fieldset className="table-fieldset">
                <legend>Doors &amp; windows (schedule)</legend>
                <table className="open-table">
                  <thead>
                    <tr><th>Tag</th><th>Type</th><th>No.</th><th>Width m</th><th>Height m</th><th /></tr>
                  </thead>
                  <tbody>
                    {inputs.openings.map((o, i) => (
                      <tr key={i} className={`src-${o.source}`}>
                        <td><input value={o.tag} onChange={(e) => setOpening(i, { tag: e.target.value })} /></td>
                        <td>
                          <select value={o.kind} onChange={(e) => setOpening(i, { kind: e.target.value as Opening['kind'] })}>
                            <option value="door">Door</option>
                            <option value="window">Window</option>
                          </select>
                        </td>
                        <td><input type="number" min="0" step="1" value={o.count} onChange={(e) => setOpening(i, { count: Number(e.target.value) })} /></td>
                        <td><input type="number" min="0" step="0.01" value={o.w} onChange={(e) => setOpening(i, { w: Number(e.target.value) })} /></td>
                        <td><input type="number" min="0" step="0.01" value={o.h} onChange={(e) => setOpening(i, { h: Number(e.target.value) })} /></td>
                        <td>
                          <span className={`src-badge ${o.note ? 'assumed' : o.source}`} title={o.note}>{o.note ? 'Check tag' : SOURCE_LABEL[o.source]}</span>
                          <button className="linklike danger small" onClick={() => setInputs({ ...inputs, openings: inputs.openings.filter((_, j) => j !== i) })} aria-label="Remove">✕</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button
                  className="btn btn-secondary small-btn"
                  onClick={() => setInputs({ ...inputs, openings: [...inputs.openings, { tag: `D${inputs.openings.length + 1}`, kind: 'door', w: 0.9, h: 2.1, count: 1, source: 'engineer' }] })}
                >
                  + Add door or window
                </button>
              </fieldset>
            </div>
            <div className="modal-actions sticky-actions">
              <button
                className="btn btn-accent"
                disabled={!ready}
                onClick={() => {
                  const r = calculate(inputs, views, facts, doc, picked);
                  track('free_takeoff_calculated', { inputs, items: r.measurements.length, queries: r.auto.queries.length });
                  onApply(r.measurements, r.categories, r.auto);
                }}
              >
                Calculate takeoff
              </button>
              <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
              {!ready && <span className="form-error small">Enter the overall length and width first.</span>}
              {ready && assumed > 0 && <span className="muted small">{assumed} assumed figure{assumed === 1 ? '' : 's'} will be listed as queries.</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.round((Date.now() - since) / 1000);
  return <span>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>;
}
