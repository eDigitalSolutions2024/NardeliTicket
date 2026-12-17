// Pestaña "Layouts" del panel de administrador.
import { useEffect, useRef, useState } from "react";
import { deleteLayout, saveLayout } from "../api/layouts";
import {
  buildSeatMap,
  generateRows,
  originalCopy,
  PRESET_40_ROWS,
  ZONE_COLORS,
  type LayoutDef,
  type LayoutTableDef,
  type RowSpec,
  type ZoneId,
} from "../layout/layoutModel";

const errorText = (e: any, fallback: string) => e?.response?.data?.error ?? fallback;

function newFromPreset(): LayoutDef {
  return { name: "Nuevo layout", seatStyle: "sides", ...generateRows(PRESET_40_ROWS, 10, "sides") };
}

export default function LayoutsTab({
  layouts,
  onChanged,
}: {
  layouts: LayoutDef[];
  onChanged: () => Promise<void> | void;
}) {
  const [draft, setDraft] = useState<LayoutDef | null>(null);

  async function onDelete(l: LayoutDef) {
    if (!l.id || !confirm(`¿Eliminar el layout "${l.name}"?`)) return;
    try {
      await deleteLayout(l.id);
      await onChanged();
    } catch (e) {
      alert(errorText(e, "No se pudo eliminar."));
    }
  }

  if (draft) {
    return (
      <LayoutDesigner
        initial={draft}
        onCancel={() => setDraft(null)}
        onSaved={async () => {
          await onChanged();
          setDraft(null);
        }}
      />
    );
  }

  return (
    <div>
      <h2 style={{ margin: "8px 0 16px" }}>Layouts del salón</h2>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn" onClick={() => setDraft(newFromPreset())}>
          Nuevo layout
        </button>
        <button type="button" className="btn-secondary" onClick={() => setDraft(originalCopy())}>
          Copiar salón original
        </button>
      </div>

      <div className="overflow-x" style={{ marginTop: 16 }}>
        <table className="admin-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Mesas</th>
              <th>Lugares VIP</th>
              <th>Lugares Oro</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {layouts.map((l) => {
              const count = (z: ZoneId) =>
                l.tables.filter((t) => t.zone === z).reduce((a, t) => a + t.seats, 0);
              return (
                <tr key={l.id}>
                  <td>{l.name}</td>
                  <td>{l.tables.length}</td>
                  <td>{count("VIP")}</td>
                  <td>{count("ORO")}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <button type="button" className="btn-edit" onClick={() => setDraft(l)}>
                      Editar
                    </button>{" "}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setDraft({ ...l, id: undefined, name: `${l.name} (copia)` })}
                    >
                      Duplicar
                    </button>{" "}
                    <button type="button" className="btn-danger" onClick={() => onDelete(l)}>
                      Eliminar
                    </button>
                  </td>
                </tr>
              );
            })}
            {!layouts.length && (
              <tr>
                <td colSpan={5} style={{ textAlign: "center" }}>
                  Aún no hay layouts guardados. Los eventos usan el salón original.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ============================ Editor ============================ */

type DragTarget = { kind: "stage" } | { kind: "table"; index: number };

function LayoutDesigner({
  initial,
  onCancel,
  onSaved,
}: {
  initial: LayoutDef;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const [layout, setLayout] = useState<LayoutDef>(initial);
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<RowSpec[]>(PRESET_40_ROWS);
  const [seatsPerTable, setSeatsPerTable] = useState(10);
  const [viewBox, setViewBox] = useState(() => buildSeatMap(initial).viewBox);

  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<null | { target: DragTarget; dx: number; dy: number }>(null);

  const map = buildSeatMap(layout);
  const table = selected === null ? undefined : layout.tables[selected];
  const totalSeats = layout.tables.reduce((a, t) => a + t.seats, 0);

  // El encuadre solo se recalcula al terminar un cambio, no mientras se arrastra
  useEffect(() => {
    if (!drag.current) setViewBox(buildSeatMap(layout).viewBox);
  }, [layout]);

  /** Coordenadas del mouse dentro del SVG. */
  function toSvg(e: React.PointerEvent) {
    const m = svgRef.current!.getScreenCTM()!.inverse();
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
  }

  function startDrag(e: React.PointerEvent, target: DragTarget) {
    const p = toSvg(e);
    const origin = target.kind === "stage" ? layout.stage : layout.tables[target.index];
    drag.current = { target, dx: p.x - origin.x, dy: p.y - origin.y };
    svgRef.current!.setPointerCapture(e.pointerId);
    setSelected(target.kind === "table" ? target.index : null);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    const { target, dx, dy } = drag.current;
    const p = toSvg(e);
    const x = Math.round((p.x - dx) / 10) * 10; // imán a cuadrícula de 10
    const y = Math.round((p.y - dy) / 10) * 10;
    setLayout((l) =>
      target.kind === "stage"
        ? { ...l, stage: { ...l.stage, x, y } }
        : { ...l, tables: l.tables.map((t, i) => (i === target.index ? { ...t, x, y } : t)) }
    );
  }

  function endDrag() {
    if (!drag.current) return;
    drag.current = null;
    setViewBox(buildSeatMap(layout).viewBox);
  }

  function patchTable(patch: Partial<LayoutTableDef>) {
    setLayout((l) => ({
      ...l,
      tables: l.tables.map((t, i) => (i === selected ? { ...t, ...patch } : t)),
    }));
  }

  function addTable() {
    const used = new Set(layout.tables.map((t) => t.label));
    let n = 1;
    while (used.has(String(n).padStart(2, "0"))) n++;
    const label = String(n).padStart(2, "0");
    const [vx, vy, vw, vh] = viewBox.split(" ").map(Number);
    const zone: ZoneId = table?.zone ?? "VIP";
    setLayout((l) => ({
      ...l,
      tables: [
        ...l.tables,
        {
          id: `nueva-${label}`,
          zone,
          label,
          x: Math.round((vx + vw / 2) / 10) * 10,
          y: Math.round((vy + vh / 2) / 10) * 10,
          seats: table?.seats ?? seatsPerTable,
        },
      ],
    }));
    setSelected(layout.tables.length);
  }

  function removeTable() {
    setLayout((l) => ({ ...l, tables: l.tables.filter((_, i) => i !== selected) }));
    setSelected(null);
  }

  function regenerate() {
    if (!confirm("Esto reemplaza todas las mesas del layout. ¿Continuar?")) return;
    setLayout((l) => ({ ...l, ...generateRows(rows, seatsPerTable, l.seatStyle) }));
    setSelected(null);
  }

  async function onSave() {
    setSaving(true);
    try {
      await saveLayout(layout);
      await onSaved();
    } catch (e) {
      alert(errorText(e, "No se pudo guardar el layout."));
      setSaving(false);
    }
  }

  const panel: React.CSSProperties = {
    marginTop: 12,
    padding: 14,
    borderRadius: 12,
    border: "1px solid rgba(168, 85, 247, 0.3)",
    background: "rgba(124, 58, 237, 0.12)",
    display: "flex",
    gap: 12,
    flexWrap: "wrap",
    alignItems: "flex-end",
  };
  const field: React.CSSProperties = { display: "flex", flexDirection: "column", gap: 4, fontSize: 13 };

  return (
    <div className="admin-form">
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label style={{ ...field, flex: 1, minWidth: 220 }}>
          Nombre del layout
          <input value={layout.name} onChange={(e) => setLayout({ ...layout, name: e.target.value })} />
        </label>
        <label style={field}>
          Posición de las sillas
          <select
            value={layout.seatStyle}
            onChange={(e) => setLayout({ ...layout, seatStyle: e.target.value as LayoutDef["seatStyle"] })}
          >
            <option value="sides">A los lados</option>
            <option value="topbottom">Arriba y abajo</option>
          </select>
        </label>
        <button type="button" className="btn" onClick={onSave} disabled={saving}>
          {saving ? "Guardando..." : "Guardar layout"}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancelar
        </button>
      </div>

      {/* Generador por filas */}
      <details style={{ marginTop: 12 }}>
        <summary style={{ cursor: "pointer" }}>Generar mesas por filas (de la más cercana al escenario hacia atrás)</summary>
        <div style={panel}>
          {rows.map((r, i) => (
            <div key={i} style={{ ...field, flexDirection: "row", alignItems: "center" }}>
              <span>Fila {i + 1}</span>
              <select
                value={r.zone}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, zone: e.target.value as ZoneId } : x)))}
              >
                <option value="VIP">VIP</option>
                <option value="ORO">Oro</option>
              </select>
              <input
                type="number"
                min={1}
                max={20}
                value={r.tables}
                aria-label={`Mesas en la fila ${i + 1}`}
                style={{ width: 70 }}
                onChange={(e) =>
                  setRows(rows.map((x, j) => (j === i ? { ...x, tables: Math.min(20, Math.max(1, Number(e.target.value))) } : x)))
                }
              />
              <button type="button" className="btn-danger" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setRows([...rows, { zone: rows.at(-1)?.zone ?? "VIP", tables: 6 }])}
          >
            + Fila
          </button>
          <label style={field}>
            Sillas por mesa
            <input
              type="number"
              min={1}
              max={14}
              value={seatsPerTable}
              style={{ width: 90 }}
              onChange={(e) => setSeatsPerTable(Math.min(14, Math.max(1, Math.floor(Number(e.target.value)))))}
            />
          </label>
          <button type="button" className="btn" onClick={regenerate} disabled={!rows.length}>
            Generar
          </button>
        </div>
      </details>

      {/* Mesa seleccionada */}
      <div style={panel}>
        {table ? (
          <>
            <label style={field}>
              Número de mesa
              <input value={table.label} style={{ width: 110 }} onChange={(e) => patchTable({ label: e.target.value })} />
            </label>
            <label style={field}>
              Zona
              <select value={table.zone} onChange={(e) => patchTable({ zone: e.target.value as ZoneId })}>
                <option value="VIP">VIP</option>
                <option value="ORO">Oro</option>
              </select>
            </label>
            <label style={field}>
              Sillas
              <input
                type="number"
                min={1}
                max={14}
                value={table.seats}
                style={{ width: 90 }}
                onChange={(e) => patchTable({ seats: Math.min(14, Math.max(1, Math.floor(Number(e.target.value)))) })}
              />
            </label>
            <button type="button" className="btn-danger" onClick={removeTable}>
              Eliminar mesa
            </button>
          </>
        ) : (
          <span style={{ fontSize: 13, color: "#c4b5fd" }}>
            Arrastra las mesas o el escenario para moverlos. Haz clic en una mesa para editarla.
          </span>
        )}
        <button type="button" className="btn-secondary" onClick={addTable} style={{ marginLeft: "auto" }}>
          + Agregar mesa
        </button>
        <label style={field}>
          Escenario: ancho
          <input
            type="number"
            min={50}
            step={10}
            value={layout.stage.w}
            style={{ width: 100 }}
            onChange={(e) => setLayout({ ...layout, stage: { ...layout.stage, w: Number(e.target.value) } })}
          />
        </label>
        <label style={field}>
          alto
          <input
            type="number"
            min={50}
            step={10}
            value={layout.stage.h}
            style={{ width: 100 }}
            onChange={(e) => setLayout({ ...layout, stage: { ...layout.stage, h: Number(e.target.value) } })}
          />
        </label>
      </div>

      <p style={{ fontSize: 13, color: "#c4b5fd" }}>
        {layout.tables.length} mesas · {totalSeats} lugares
      </p>

      <svg
        ref={svgRef}
        viewBox={viewBox}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        style={{ width: "100%", maxHeight: "75vh", background: "#0b1220", borderRadius: 12, touchAction: "none", userSelect: "none" }}
      >
        <StageShape stage={layout.stage} onPointerDown={(e) => startDrag(e, { kind: "stage" })} />
        {map.tables.map((t, i) => (
          <g key={i} onPointerDown={(e) => startDrag(e, { kind: "table", index: i })} style={{ cursor: "move" }}>
            <rect
              x={t.cx - t.w / 2}
              y={t.cy - t.h / 2}
              width={t.w}
              height={t.h}
              rx={18}
              fill={ZONE_COLORS[t.zoneId]}
              stroke={selected === i ? "#22c55e" : "transparent"}
              strokeWidth={10}
            />
            <text x={t.cx} y={t.cy + 14} fontSize={40} fontWeight={800} textAnchor="middle" fill="#ffffff">
              {t.label}
            </text>
            {t.seats.map((s) => (
              <g key={s.id}>
                <circle cx={s.x} cy={s.y} r={18} fill="#e5e7eb" />
                <text x={s.x} y={s.y + 5} fontSize={14} fontWeight={700} textAnchor="middle" fill="#0b1220">
                  {s.label}
                </text>
              </g>
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}

export function StageShape({
  stage,
  onPointerDown,
}: {
  stage: LayoutDef["stage"];
  onPointerDown?: (e: React.PointerEvent) => void;
}) {
  const cx = stage.x + stage.w / 2;
  const cy = stage.y + stage.h / 2;
  return (
    <g onPointerDown={onPointerDown} style={onPointerDown ? { cursor: "move" } : undefined}>
      <rect x={stage.x} y={stage.y} width={stage.w} height={stage.h} rx={10} fill="#ffffff" />
      <text
        x={cx}
        y={cy}
        fontSize={Math.min(90, Math.min(stage.w, stage.h) * 0.6, Math.max(stage.w, stage.h) / 7)}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#000000"
        transform={stage.h > stage.w ? `rotate(-90 ${cx} ${cy})` : undefined}
      >
        ESCENARIO
      </text>
    </g>
  );
}
