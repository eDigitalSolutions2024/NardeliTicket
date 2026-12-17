// Mapa de asientos para el comprador: zoom, arrastre y pellizco en celular.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import StageShape from "./StageShape";
import type { MapTable, SeatMap as SeatMapData } from "../layout/layoutModel";

export const ZONE_STYLE = {
  VIP: { color: "#a855f7", soft: "#2a1650", name: "VIP" },
  ORO: { color: "#e3b341", soft: "#3a2c0f", name: "Zona Oro" },
} as const;

type Box = { x: number; y: number; w: number; h: number };
/** Cámara: acercamiento (1 = todo el salón) y centro de lo que se ve. */
type Camera = { k: number; cx: number; cy: number };

const MAX_ZOOM = 6;
/** Con sillas más chicas que esto (px), tocar abre la mesa en grande. */
const EASY_SEAT_PX = 30;

const parse = (viewBox: string): Box => {
  const [x, y, w, h] = viewBox.split(" ").map(Number);
  return { x, y, w, h };
};

const between = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * Lo que se ve con cierta cámara, sin permitir que el plano se salga del recuadro.
 * `aspect` es ancho/alto del recuadro en pantalla.
 */
function frame(plan: Box, aspect: number, cam: Camera): Box {
  const fitW = Math.max(plan.w, plan.h * aspect);
  const w = fitW / cam.k;
  const h = w / aspect;
  // si el eje cabe completo se centra; si no, se detiene en la orilla del plano
  const axis = (center: number, size: number, start: number, length: number) =>
    size >= length ? start + (length - size) / 2 : between(center - size / 2, start, start + length - size);
  return { x: axis(cam.cx, w, plan.x, plan.w), y: axis(cam.cy, h, plan.y, plan.h), w, h };
}

type TableProps = {
  table: MapTable;
  selected: string[];
  blocked: Set<string>;
  hidden: Set<string>;
  onSeat: (tableId: string, seatId: string) => void;
};

// memo: al tocar un asiento solo se vuelve a dibujar su mesa
const Table = memo(function Table({ table, selected, blocked, hidden, onSeat }: TableProps) {
  const zone = ZONE_STYLE[table.zoneId];
  return (
    <g className="sm-table" data-table={table.id}>
      <rect
        x={table.cx - table.w / 2}
        y={table.cy - table.h / 2}
        width={table.w}
        height={table.h}
        rx={22}
        fill={zone.soft}
        stroke={zone.color}
        strokeWidth={4}
      />
      <text className="sm-table-label" x={table.cx} y={table.cy} fill={zone.color}>
        {table.label}
      </text>

      {table.seats.map((s) => {
        const key = `${table.id}:${s.id}`;
        if (hidden.has(key)) return null;
        const isSelected = selected.includes(s.id);
        const isBlocked = blocked.has(key);
        const state = isBlocked ? "taken" : isSelected ? "selected" : "free";
        return (
          <g
            key={s.id}
            data-seat={key}
            className={`sm-seat is-${state}`}
            style={{ color: zone.color }}
            role="button"
            tabIndex={isBlocked ? -1 : 0}
            aria-pressed={isSelected}
            aria-disabled={isBlocked}
            aria-label={`${zone.name}, mesa ${table.label}, asiento ${s.label}${isBlocked ? ", no disponible" : ""}`}
            onKeyDown={(e) => {
              if (!isBlocked && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault();
                onSeat(table.id, s.id);
              }
            }}
          >
            <circle cx={s.x} cy={s.y} r={19} />
            <text x={s.x} y={s.y}>
              {isBlocked ? "✕" : isSelected ? "✓" : s.label}
            </text>
          </g>
        );
      })}
    </g>
  );
});

const NONE: string[] = [];

/** Una sola mesa en grande, para elegir sin apuntar a círculos diminutos. */
function TablePicker({
  tables,
  index,
  selected,
  blocked,
  hidden,
  price,
  total,
  max,
  onSeat,
  onMove,
  onClose,
}: {
  tables: MapTable[];
  index: number;
  selected: Record<string, string[]>;
  blocked: Set<string>;
  hidden: Set<string>;
  price: number;
  total: number;
  max: number;
  onSeat: (tableId: string, seatId: string) => void;
  onMove: (index: number) => void;
  onClose: () => void;
}) {
  const table = tables[index];
  const zone = ZONE_STYLE[table.zoneId];
  const mine = selected[table.id] ?? NONE;
  const free = table.seats.filter((s) => {
    const key = `${table.id}:${s.id}`;
    return !hidden.has(key) && !blocked.has(key);
  });
  const missing = free.filter((s) => !mine.includes(s.id));
  const step = (d: number) => onMove((index + d + tables.length) % tables.length);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // encuadre justo alrededor de la mesa y sus sillas
  const xs = table.seats.map((s) => s.x);
  const ys = table.seats.map((s) => s.y);
  const left = Math.min(table.cx - table.w / 2, ...xs.map((x) => x - 24));
  const right = Math.max(table.cx + table.w / 2, ...xs.map((x) => x + 24));
  const top = Math.min(table.cy - table.h / 2, ...ys.map((y) => y - 24));
  const bottom = Math.max(table.cy + table.h / 2, ...ys.map((y) => y + 24));

  return (
    <div className="tp" onClick={onClose}>
      <div className="tp-card" role="dialog" aria-modal="true" aria-label={`Mesa ${table.label}`} onClick={(e) => e.stopPropagation()}>
        <div className="tp-head">
          <button type="button" onClick={() => step(-1)} aria-label="Mesa anterior">‹</button>
          <div>
            <strong>Mesa {table.label}</strong>
            <span style={{ color: zone.color }}>
              {zone.name}
              {price > 0 && ` · $${price.toLocaleString("es-MX")} por asiento`}
            </span>
          </div>
          <button type="button" onClick={() => step(1)} aria-label="Mesa siguiente">›</button>
        </div>

        <svg
          className="tp-svg"
          viewBox={`${left} ${top} ${right - left} ${bottom - top}`}
          onClick={(e) => {
            const key = (e.target as Element).closest("[data-seat]")?.getAttribute("data-seat");
            if (key && !blocked.has(key)) onSeat(table.id, key.slice(table.id.length + 1));
          }}
        >
          <Table table={table} selected={mine} blocked={blocked} hidden={hidden} onSeat={onSeat} />
        </svg>

        <p className="tp-status" role="status">
          {total >= max
            ? `Llegaste al máximo de ${max} asientos.`
            : `${free.length} libres en esta mesa · llevas ${total} de ${max}`}
        </p>

        <div className="tp-actions">
          {missing.length > 0 ? (
            <button type="button" disabled={total + missing.length > max} onClick={() => missing.forEach((s) => onSeat(table.id, s.id))}>
              Elegir toda la mesa
            </button>
          ) : (
            <button type="button" disabled={!mine.length} onClick={() => mine.forEach((id) => onSeat(table.id, id))}>
              Quitar esta mesa
            </button>
          )}
          <button type="button" className="is-primary" onClick={onClose}>Listo</button>
        </div>
      </div>
    </div>
  );
}

export default function SeatMap({
  map,
  selected,
  blocked,
  hiddenTables,
  hiddenSeats,
  onSeat,
  prices,
  max,
}: {
  map: SeatMapData;
  selected: Record<string, string[]>;
  blocked: Set<string>;
  hiddenTables: Set<string>;
  hiddenSeats: Set<string>;
  onSeat: (tableId: string, seatId: string) => void;
  prices: Record<"VIP" | "ORO", number>;
  max: number;
}) {
  const [openTable, setOpenTable] = useState<string | null>(null);
  const plan = parse(map.viewBox);
  const home: Camera = { k: 1, cx: plan.x + plan.w / 2, cy: plan.y + plan.h / 2 };
  const [camera, setCamera] = useState<Camera>(home);
  const [aspect, setAspect] = useState(plan.w / plan.h);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const view = frame(plan, aspect, camera);

  useEffect(() => setCamera(home), [map.viewBox]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setAspect(width / height);
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  /** Cambia la cámara partiendo siempre de una posición válida. */
  const move = useCallback(
    (change: (c: Camera, v: Box) => Camera) => {
      setCamera((c) => {
        const p = parse(map.viewBox);
        const v = frame(p, aspect, c);
        const next = change({ k: c.k, cx: v.x + v.w / 2, cy: v.y + v.h / 2 }, v);
        const fixed = frame(p, aspect, next);
        return { k: next.k, cx: fixed.x + fixed.w / 2, cy: fixed.y + fixed.h / 2 };
      });
    },
    [map.viewBox, aspect]
  );

  /** factor > 1 acerca, < 1 aleja, alrededor de un punto de la pantalla. */
  const zoom = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const svg = svgRef.current;
      const matrix = svg?.getScreenCTM();
      if (!svg || !matrix) return;
      const box = svg.getBoundingClientRect();
      const p = new DOMPoint(
        clientX ?? box.left + box.width / 2,
        clientY ?? box.top + box.height / 2
      ).matrixTransform(matrix.inverse());
      move((c) => {
        const k = between(c.k * factor, 1, MAX_ZOOM);
        const r = c.k / k;
        return { k, cx: p.x - (p.x - c.cx) * r, cy: p.y - (p.y - c.cy) * r };
      });
    },
    [move]
  );

  // la rueda necesita un listener no pasivo para no mover la página
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      // con todo el salón a la vista, la rueda hacia abajo mueve la página
      if (e.deltaY > 0 && camera.k <= 1) return;
      e.preventDefault();
      zoom(e.deltaY > 0 ? 1 / 1.12 : 1.12, e.clientX, e.clientY);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoom, camera.k]);

  function onPointerDown(e: React.PointerEvent) {
    if (!pointers.current.size) moved.current = 0;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  function onPointerMove(e: React.PointerEvent) {
    const prev = pointers.current.get(e.pointerId);
    const matrix = svgRef.current?.getScreenCTM();
    if (!prev || !matrix) return;
    const next = { x: e.clientX, y: e.clientY };

    if (pointers.current.size === 1) {
      moved.current += Math.hypot(next.x - prev.x, next.y - prev.y);
      // margen para que un toque tembloroso siga contando como clic
      if (moved.current > 6) {
        svgRef.current!.setPointerCapture(e.pointerId);
        move((c) => ({ ...c, cx: c.cx - (next.x - prev.x) / matrix.a, cy: c.cy - (next.y - prev.y) / matrix.d }));
      }
    } else {
      const other = [...pointers.current].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(next.x - other.x, next.y - other.y);
      if (after > 0) zoom(after / before, (next.x + other.x) / 2, (next.y + other.y) / 2);
      moved.current = 99;
    }
    pointers.current.set(e.pointerId, next);
  }

  const release = (e: React.PointerEvent) => pointers.current.delete(e.pointerId);

  // un solo manejador de clic para los cientos de asientos
  function onClick(e: React.MouseEvent) {
    if (moved.current > 6) return;
    const target = e.target as Element;
    const tableId = target.closest("[data-table]")?.getAttribute("data-table");
    if (!tableId) return;
    const key = target.closest("[data-seat]")?.getAttribute("data-seat");
    const seatPx = 38 * (svgRef.current?.getScreenCTM()?.a ?? 0);
    if (!key || seatPx < EASY_SEAT_PX) {
      setOpenTable(tableId);
      return;
    }
    if (blocked.has(key)) return;
    const cut = key.indexOf(":");
    onSeat(key.slice(0, cut), key.slice(cut + 1));
  }

  const visible = map.tables.filter((t) => !hiddenTables.has(t.id));
  const openIndex = visible.findIndex((t) => t.id === openTable);

  return (
    <div className="sm">
      <svg
        ref={svgRef}
        className={`sm-svg${camera.k > 1 ? " is-zoomed" : ""}`}
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={release}
        onClick={onClick}
      >
        <StageShape stage={map.stage} fill="#e9e3fb" textColor="#2a1650" />
        {map.tables.map((t) =>
          hiddenTables.has(t.id) ? null : (
            <Table
              key={t.id}
              table={t}
              selected={selected[t.id] ?? NONE}
              blocked={blocked}
              hidden={hiddenSeats}
              onSeat={onSeat}
            />
          )
        )}
      </svg>

      {openIndex >= 0 && (
        <TablePicker
          tables={visible}
          index={openIndex}
          selected={selected}
          blocked={blocked}
          hidden={hiddenSeats}
          price={prices[visible[openIndex].zoneId]}
          total={Object.values(selected).flat().length}
          max={max}
          onSeat={onSeat}
          onMove={(i) => setOpenTable(visible[i].id)}
          onClose={() => setOpenTable(null)}
        />
      )}

      <div className="sm-controls">
        <button type="button" onClick={() => zoom(1.35)} aria-label="Acercar">+</button>
        <button type="button" onClick={() => zoom(1 / 1.35)} aria-label="Alejar">−</button>
        <button type="button" onClick={() => setCamera(home)} aria-label="Ver todo el salón">⤢</button>
      </div>
    </div>
  );
}
