import { useMemo } from 'react';
import { fmt } from './geometry';
import { CONCRETE, DEFAULT_MATERIALS, materialSchedule, orderQty, type MaterialSettings } from './materials';
import type { TakeoffDoc } from './types';

/** Material schedule tab: what to buy for the measured work, with the assumptions on show. */
export default function MaterialsTab({ doc, setSettings }: { doc: TakeoffDoc; setSettings: (s: MaterialSettings) => void }) {
  const st = { ...DEFAULT_MATERIALS, ...doc.materials };
  const { lines, missing, provisional } = useMemo(() => materialSchedule(doc, { ...DEFAULT_MATERIALS, ...doc.materials }), [doc]);
  const groups = [...new Set(lines.map((l) => l.group))];
  const pct = (key: 'corePct' | 'compactionPct' | 'lapPct' | 'paintCover', label: string, unit: string) => (
    <label className="field">
      <span>{label}</span>
      <span className="kf-input">
        <input type="number" min={key === 'paintCover' ? 1 : 0} step="1" defaultValue={st[key]} key={`${key}-${st[key]}`} onBlur={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v >= (key === 'paintCover' ? 1 : 0) && v !== st[key]) setSettings({ ...st, [key]: v });
        }} />
        <em>{unit}</em>
      </span>
    </label>
  );
  if (!doc.measurements.length) return <p className="muted small">Measure the drawing or run Auto takeoff, and the materials to buy are listed here: cement, sand, stone, blocks, steel, timber, roofing and finishes.</p>;
  return (
    <div className="materials">
      <details>
        <summary>Mixes and allowances</summary>
        <div className="grid-2">
          <label className="field">
            <span>Concrete</span>
            <select value={st.mix} onChange={(e) => setSettings({ ...st, mix: e.target.value as MaterialSettings['mix'] })}>
              {(Object.keys(CONCRETE) as Array<MaterialSettings['mix']>).map((k) => <option key={k} value={k}>{CONCRETE[k].label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Mortar control on site</span>
            <select value={st.siteFactor} onChange={(e) => setSettings({ ...st, siteFactor: Number(e.target.value) as 2 | 3 })}>
              <option value={2}>Excellent (× 2)</option>
              <option value={3}>Average (× 3)</option>
            </select>
          </label>
          {pct('corePct', 'Hollow core, filled walls', '%')}
          {pct('compactionPct', 'Hardcore compaction', '%')}
          {pct('lapPct', 'Laps (mesh, DPM, DPC)', '%')}
          {pct('paintCover', 'Paint coverage', 'm²/l')}
        </div>
        <p className="small muted">
          Blocks and mortar follow the South African Concrete Masonry Manual (Tables 7.1 and 7.2). Concrete mixes follow Sephaku’s 42.5N table. The other allowances are
          typical values, so check them with your supplier.
        </p>
      </details>
      <div className="table-wrap">
        <table className="boq">
          <thead><tr><th>Material</th><th>Order</th><th>Unit</th></tr></thead>
          <tbody>
            {groups.map((g) => (
              <Group key={g} title={g}>
                {lines.filter((l) => l.group === g).map((l) => (
                  <tr key={l.key}>
                    <td>
                      {l.name}
                      {l.note && <div className="muted small">{l.note}</div>}
                      <div className="muted small">For: {l.from.join(', ')}</div>
                    </td>
                    <td className="c-num"><strong>{fmt(orderQty(l), ['bags', 'No.', 'sheets', 'bars'].includes(l.unit) ? 0 : 1)}</strong></td>
                    <td>{l.unit}</td>
                  </tr>
                ))}
              </Group>
            ))}
          </tbody>
        </table>
      </div>
      {provisional.length > 0 && <p className="small muted">Provisional items, not scheduled: {provisional.join(', ')}.</p>}
      {missing.length > 0 && <p className="small q-ref">⚠ No material rule for: {missing.join(', ')}. Add these by hand.</p>}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <tr className="cat-row"><td colSpan={3}>{title.toUpperCase()}</td></tr>
      {children}
    </>
  );
}
