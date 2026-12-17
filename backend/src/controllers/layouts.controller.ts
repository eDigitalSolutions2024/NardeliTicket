import { Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import { Layout } from "../models/Layout";
import { Event } from "../models/Event";
import { eventsHaveSales } from "../utils/layouts";

/** Valida y normaliza el body. Regresa un string si hay error. */
function parseLayout(body: any) {
  const name = String(body?.name ?? "").trim();
  if (!name) return "El layout necesita un nombre.";

  const raw = Array.isArray(body?.tables) ? body.tables : [];
  if (!raw.length) return "Agrega al menos una mesa.";
  if (raw.length > 300) return "Máximo 300 mesas por layout.";

  const labels = new Set<string>();
  const tables = [];
  for (const t of raw) {
    const label = String(t?.label ?? "").trim();
    const zone = String(t?.zone ?? "");
    const x = Number(t?.x);
    const y = Number(t?.y);
    const seats = Number(t?.seats);

    if (!label) return "Todas las mesas necesitan un número o nombre.";
    if (label.includes(":")) return `La mesa "${label}" no puede llevar ":".`;
    if (labels.has(label.toUpperCase())) return `La mesa "${label}" está repetida.`;
    if (zone !== "VIP" && zone !== "ORO") return `Zona inválida en la mesa "${label}".`;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return `Posición inválida en la mesa "${label}".`;
    if (!Number.isInteger(seats) || seats < 1 || seats > 14) {
      return `La mesa "${label}" debe tener entre 1 y 14 sillas.`;
    }

    labels.add(label.toUpperCase());
    tables.push({ id: `${zone}-${label}`, zone, label, x, y, seats });
  }

  const num = (v: any, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  return {
    name,
    seatStyle: body?.seatStyle === "topbottom" ? "topbottom" : "sides",
    stage: {
      x: num(body?.stage?.x, 0),
      y: num(body?.stage?.y, 0),
      w: Math.max(50, num(body?.stage?.w, 800)),
      h: Math.max(50, num(body?.stage?.h, 120)),
    },
    tables,
  };
}

async function eventIdsUsing(layoutId: string): Promise<string[]> {
  const events = await Event.find({ layoutId }).select("_id").lean();
  return events.map((e) => String(e._id));
}

/** GET /api/layouts */
export async function listLayouts(_req: Request, res: Response) {
  res.json(await Layout.find().sort({ name: 1 }).lean());
}

/** GET /api/layouts/:id */
export async function getLayout(req: Request, res: Response) {
  const id = String(req.params.id);
  const layout = isValidObjectId(id) ? await Layout.findById(id).lean() : null;
  if (!layout) return res.status(404).json({ error: "Layout no encontrado" });
  res.json(layout);
}

/** POST /api/layouts */
export async function createLayout(req: Request, res: Response) {
  try {
    const data = parseLayout(req.body);
    if (typeof data === "string") return res.status(400).json({ error: data });
    res.status(201).json(await Layout.create(data));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "No se pudo crear el layout" });
  }
}

/** PUT /api/layouts/:id */
export async function updateLayout(req: Request, res: Response) {
  try {
    const id = String(req.params.id);
    if (!isValidObjectId(id)) return res.status(404).json({ error: "Layout no encontrado" });

    const data = parseLayout(req.body);
    if (typeof data === "string") return res.status(400).json({ error: data });

    if (await eventsHaveSales(await eventIdsUsing(id))) {
      return res.status(409).json({
        error: "Un evento con ventas usa este layout. Duplícalo y edita la copia.",
      });
    }

    const layout = await Layout.findByIdAndUpdate(id, data, { new: true, runValidators: true });
    if (!layout) return res.status(404).json({ error: "Layout no encontrado" });
    res.json(layout);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "No se pudo guardar el layout" });
  }
}

/** DELETE /api/layouts/:id */
export async function deleteLayout(req: Request, res: Response) {
  try {
    const id = String(req.params.id);
    if (!isValidObjectId(id)) return res.status(404).json({ error: "Layout no encontrado" });

    const used = await eventIdsUsing(id);
    if (used.length) {
      return res.status(409).json({
        error: `No se puede eliminar: ${used.length} evento(s) usan este layout.`,
      });
    }

    await Layout.findByIdAndDelete(id);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "No se pudo eliminar el layout" });
  }
}
