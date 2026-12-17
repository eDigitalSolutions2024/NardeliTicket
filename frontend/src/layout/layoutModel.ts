// Planos configurables: datos guardados en BD -> geometría para dibujar.
import { buildTables, numToLetter, TABLE_W, TABLE_H, type TableGeom } from "./salonLayout";

export type ZoneId = "VIP" | "ORO";
export type SeatStyle = "sides" | "topbottom";

export type LayoutTableDef = {
  id: string;
  zone: ZoneId;
  label: string;
  x: number;
  y: number;
  seats: number;
};

export type Stage = { x: number; y: number; w: number; h: number };

export type LayoutDef = {
  id?: string;
  name: string;
  seatStyle: SeatStyle;
  stage: Stage;
  tables: LayoutTableDef[];
};

export type MapTable = TableGeom & { label: string; w: number; h: number };
export type SeatMap = { tables: MapTable[]; stage: Stage; viewBox: string };

export const ZONE_COLORS: Record<ZoneId, string> = { VIP: "#7c3aed", ORO: "#d4af37" };

const SEAT_GAP = 38; // separación entre centros de sillas
const SEAT_OUT = 28; // distancia del borde de la mesa al centro de la silla

/** Posiciones de `n` puntos centrados en 0 con separación SEAT_GAP. */
const spread = (n: number) => Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * SEAT_GAP);

/** Tamaño de la mesa y posición de cada silla (relativa al centro). */
export function tableShape(seats: number, style: SeatStyle) {
  // una silla en cada cabecera (si alcanzan) y el resto repartido en dos lados
  const ends = seats >= 4 ? 2 : 0;
  const first = Math.ceil((seats - ends) / 2);
  const second = seats - ends - first;
  const long = Math.max(130, first * SEAT_GAP);

  if (style === "sides") {
    // numeración en sentido del reloj: derecha, abajo, izquierda, arriba
    const w = 130;
    const h = long + 10;
    const points: [number, number][] = spread(first).map((d) => [w / 2 + SEAT_OUT, d]);
    if (ends) points.push([0, h / 2 + SEAT_OUT]);
    spread(second).reverse().forEach((d) => points.push([-w / 2 - SEAT_OUT, d]));
    if (ends) points.push([0, -h / 2 - SEAT_OUT]);
    return { w, h, points };
  }

  const w = Math.max(TABLE_W, long + 30);
  const h = TABLE_H;
  const points: [number, number][] = spread(first).map((d) => [d, -h / 2 - SEAT_OUT]);
  spread(second).forEach((d) => points.push([d, h / 2 + SEAT_OUT]));
  if (ends) points.push([-w / 2 - SEAT_OUT, 0], [w / 2 + SEAT_OUT, 0]);
  return { w, h, points };
}

function viewBoxFor(tables: MapTable[], stage: Stage) {
  const pad = 24;
  const margin = SEAT_OUT + 20 + pad; // la mesa + sus sillas + aire
  const minX = Math.min(stage.x - pad, ...tables.map((t) => t.cx - t.w / 2 - margin));
  const minY = Math.min(stage.y - pad, ...tables.map((t) => t.cy - t.h / 2 - margin));
  const maxX = Math.max(stage.x + stage.w + pad, ...tables.map((t) => t.cx + t.w / 2 + margin));
  const maxY = Math.max(stage.y + stage.h + pad, ...tables.map((t) => t.cy + t.h / 2 + margin));
  return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
}

/** Plano personalizado -> geometría. */
export function buildSeatMap(def: LayoutDef): SeatMap {
  const tables: MapTable[] = def.tables.map((t) => {
    const { w, h, points } = tableShape(t.seats, def.seatStyle);
    const seats = points.map(([dx, dy], i) => ({
      id: `${t.id}-${i + 1}`, // único en todo el plano (ventas y boletos lo usan como llave)
      label: String(i + 1),
      x: t.x + dx,
      y: t.y + dy,
      status: "available" as const,
      zoneId: t.zone,
      tableId: t.id,
    }));
    return { id: t.id, name: `Mesa ${t.label}`, label: t.label, zoneId: t.zone, seats, capacity: seats.length, cx: t.x, cy: t.y, w, h };
  });
  return { tables, stage: def.stage, viewBox: viewBoxFor(tables, def.stage) };
}

const HIDDEN_TABLES = ["ORO-24", "ORO-25", "VIP-15"];
const ORIGINAL_STAGE: Stage = { x: -180, y: 560, w: 250, h: 830 };

/** El salón original (plano fijo de salonLayout.ts). */
export function originalSeatMap(): SeatMap {
  const tables: MapTable[] = buildTables()
    .filter((t) => !HIDDEN_TABLES.includes(t.id))
    .map((t) => {
      const [zone, num] = t.id.split("-");
      return { ...t, label: `${zone}-${numToLetter(Number(num))}`, w: TABLE_W, h: TABLE_H };
    });
  return { tables, stage: ORIGINAL_STAGE, viewBox: viewBoxFor(tables, ORIGINAL_STAGE) };
}

/** Copia editable del salón original. */
export function originalAsLayout(): LayoutDef {
  const { tables, stage } = originalSeatMap();
  return {
    name: "Copia del salón original",
    seatStyle: "topbottom",
    stage,
    tables: tables.map((t) => ({
      id: t.id,
      zone: t.zoneId,
      label: t.label.split("-")[1], // A, B, C...
      x: t.cx,
      y: t.cy,
      seats: t.seats.length,
    })),
  };
}

// VIP y ORO comparten letras en el original (VIP-A y ORO-A): hay que distinguirlas
export function originalCopy(): LayoutDef {
  const def = originalAsLayout();
  return { ...def, tables: def.tables.map((t) => ({ ...t, label: `${t.zone[0]}${t.label}` })) };
}

export type RowSpec = { zone: ZoneId; tables: number };

/** Genera mesas numeradas en filas centradas, con el escenario arriba. */
export function generateRows(rows: RowSpec[], seats: number, style: SeatStyle) {
  const shape = tableShape(seats, style);
  const stepX = shape.w + 2 * SEAT_OUT + 90;
  const stepY = shape.h + 2 * SEAT_OUT + 70;
  const widest = Math.max(1, ...rows.map((r) => r.tables));

  const tables: LayoutTableDef[] = [];
  let n = 0;
  rows.forEach((row, r) => {
    const offset = ((widest - row.tables) * stepX) / 2;
    for (let c = 0; c < row.tables; c++) {
      const label = String(++n).padStart(2, "0");
      tables.push({
        id: `${row.zone}-${label}`,
        zone: row.zone,
        label,
        x: Math.round(offset + c * stepX + stepX / 2),
        y: Math.round(260 + r * stepY + stepY / 2),
        seats,
      });
    }
  });

  const width = widest * stepX;
  const stageW = Math.round(width * 0.4);
  const stage: Stage = { x: Math.round((width - stageW) / 2), y: 60, w: stageW, h: 130 };
  return { tables, stage };
}

/** 40 mesas: 24 VIP (3 filas de 8) y 16 ORO (6, 6 y 4). */
export const PRESET_40_ROWS: RowSpec[] = [
  { zone: "VIP", tables: 8 },
  { zone: "VIP", tables: 8 },
  { zone: "VIP", tables: 8 },
  { zone: "ORO", tables: 6 },
  { zone: "ORO", tables: 6 },
  { zone: "ORO", tables: 4 },
];
