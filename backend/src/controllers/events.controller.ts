import { Request, Response } from "express";
import { Event } from "../models/Event";
import SeatHold from "../models/SeatHold";
import { eventsHaveSales } from "../utils/layouts";
import { escapeRegex } from "../utils/security";
import { isValidObjectId } from "mongoose";

/**
 * Normaliza la config de admisión general.
 * - price: pesos (>= 0)
 * - priceCents: se deriva de price
 * - capacity: null => cupo ilimitado; número >= 0 => cupo máximo
 */
function normalizeGeneralAdmission(input: any) {
  const price = Math.max(0, Number(input?.price ?? 0)) || 0;

  // capacity: acepta null / "" / undefined como ilimitado
  let capacity: number | null = null;
  const rawCap = input?.capacity;
  if (rawCap !== null && rawCap !== undefined && rawCap !== "") {
    const n = Number(rawCap);
    if (Number.isFinite(n) && n >= 0) capacity = Math.floor(n);
  }

  return {
    price,
    priceCents: Math.round(price * 100),
    capacity,
  };
}


const isAdmin = (req: Request) => (req as any).user?.role === "admin";

/** GET /api/events */
/** `.../uploads/events/x.jpg` → `.../api/media/events/x` (ver app.ts) */
export function publicImageUrl<T>(url: T): T {
  if (typeof url !== "string") return url;
  return url.replace(/\/uploads\/events\/([\w-]+)\.(?:jpe?g|png|webp|gif)$/i, "/api/media/events/$1") as unknown as T;
}

export async function listEvents(req: Request, res: Response) {
  const q = String(req.query.q ?? "").slice(0, 80);
  const city = String(req.query.city ?? "Todos");
  const when = String(req.query.when ?? "all");

  // los borradores solo los ve el admin
  const filter: any = isAdmin(req) ? {} : { status: "published" };
  if (city && city !== "Todos") filter.city = city;
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ title: rx }, { venue: rx }, { city: rx }];
  }
  if (when !== "all") {
    const now = new Date();
    const limit = new Date(now);
    limit.setDate(now.getDate() + (when === "week" ? 7 : 30));
    filter["sessions.date"] = { $lte: limit };
  }

  const events = await Event.find(filter).sort({ "sessions.date": 1 }).lean();
  res.json(events.map((e: any) => ({ ...e, imageUrl: publicImageUrl(e.imageUrl) })));
}

/** GET /api/events/:id */
export async function getEvent(req: Request, res: Response) {
  const id = String(req.params.id);
  const ev = isValidObjectId(id) ? await Event.findById(id).lean() : null;
  if (!ev || (ev.status !== "published" && !isAdmin(req))) {
    return res.status(404).json({ error: "Event not found" });
  }
  res.json({ ...ev, imageUrl: publicImageUrl((ev as any).imageUrl) });
}

/** POST /api/events */
export async function createEvent(req: Request, res: Response) {
  try {
    const {
      title, venue, city, imageUrl,
      category,
      sessions = [],
      status,           // ⬅️ NUEVO
      featured,         // ⬅️ NUEVO
      pricing,
      disabledTables,
      disabledSeats,
      admissionType,        // ⬅️ NUEVO: "seated" | "general"
      generalAdmission,     // ⬅️ NUEVO: { price, capacity }
      layoutId,
    } = req.body || {};

    if (!title || !venue || !city || !imageUrl) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const normalizedSessions = Array.isArray(sessions)
      ? sessions.map((s: any) => ({ date: new Date(s.date ?? s) }))
      : [];

    // ⬅️ NUEVO: normalizar precios (si no vienen, por defecto 0)
    const normalizedPricing = {
      vip: Number(pricing?.vip ?? 0),
      oro: Number(pricing?.oro ?? 0),
    };

    const normalizedDisabledTables: string[] = Array.isArray(disabledTables)
    ? disabledTables.map((t: any) => String(t)) : [];

    const normalizedDisabledSeats: string[] = Array.isArray(disabledSeats)
      ? disabledSeats.map((s: any) => String(s)).filter(Boolean)
      : [];

    // ⬅️ NUEVO: tipo de admisión + config de admisión general
    const normalizedAdmissionType =
      admissionType === "general" ? "general" : "seated";

    const normalizedGeneral = normalizeGeneralAdmission(generalAdmission);

    const ev = await Event.create({
      title,
      venue,
      city,
      imageUrl,
      category,
      sessions: normalizedSessions,
      status,                 // ⬅️ guarda status
      featured: !!featured,   // ⬅️ guarda featured
      pricing: normalizedPricing, // ⬅️ NUEVO
      disabledTables: normalizedDisabledTables,
      disabledSeats: normalizedDisabledSeats,
      admissionType: normalizedAdmissionType,
      generalAdmission: normalizedGeneral,
      layoutId: layoutId ? String(layoutId) : null,
    });

    res.status(201).json(ev);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to create event" });
  }
}

/** PUT /api/events/:id */
export async function updateEvent(req: Request, res: Response) {
  try {
    const { id } = req.params;
    const {
      title, venue, city, imageUrl,
      category, sessions,
      status,           // ⬅️ NUEVO
      featured,         // ⬅️ NUEVO
      pricing,
      disabledTables,           // ⬅️ NUEVO { vip, oro }
      disabledSeats,
      admissionType,            // ⬅️ NUEVO
      generalAdmission,         // ⬅️ NUEVO
      layoutId,
    } = req.body || {};

    const update: any = {};
    if (title !== undefined) update.title = title;
    if (venue !== undefined) update.venue = venue;
    if (city !== undefined) update.city = city;
    if (imageUrl !== undefined) update.imageUrl = imageUrl;
    if (category !== undefined) update.category = category;

    if (Array.isArray(sessions)) {
      const before: any = await Event.findById(id).select("sessions").lean();
      const ids = new Map<number, any>(
        (before?.sessions ?? []).map((s: any) => [new Date(s.date).getTime(), s._id])
      );
      update.sessions = sessions.map((s: any) => {
        const date = new Date(s.date ?? s);
        const _id = ids.get(date.getTime());
        return _id ? { _id, date } : { date };
      });

      // una fecha con ventas no se puede quitar ni cambiar: sus asientos quedarían libres
      const kept = new Set(update.sessions.map((s: any) => String(s._id)));
      const removed = (before?.sessions ?? []).map((s: any) => String(s._id)).filter((x: string) => !kept.has(x));
      if (
        removed.length &&
        (await SeatHold.exists({ eventId: String(id), sessionId: { $in: removed }, status: { $in: ["sold", "active"] } }))
      ) {
        return res.status(409).json({ error: "No puedes quitar o cambiar una fecha que ya tiene ventas." });
      }
    }

    if (status !== undefined) update.status = status;        // ⬅️ aplica status
    if (featured !== undefined) update.featured = !!featured;// ⬅️ aplica featured

    // ⬅️ NUEVO: actualización parcial de precios
    if (pricing && (pricing.vip !== undefined || pricing.oro !== undefined)) {
      if (pricing.vip !== undefined) update["pricing.vip"] = Number(pricing.vip);
      if (pricing.oro !== undefined) update["pricing.oro"] = Number(pricing.oro);
    }

    if (disabledTables !== undefined){
      update.disabledTables = Array.isArray(disabledTables) ? disabledTables.map((t: any) => String(t)) : [];
    }

    if (disabledSeats !== undefined) {
      update.disabledSeats = Array.isArray(disabledSeats)
        ? disabledSeats.map((s: any) => String(s)).filter(Boolean)
        : [];
    }

    // ⬅️ NUEVO: tipo de admisión
    if (admissionType !== undefined) {
      update.admissionType = admissionType === "general" ? "general" : "seated";
    }

    // ⬅️ NUEVO: config de admisión general (reemplaza el subdocumento completo)
    if (generalAdmission !== undefined) {
      update.generalAdmission = normalizeGeneralAdmission(generalAdmission);
    }

    // Cambiar de plano dejaría huérfanos los asientos ya vendidos
    if (layoutId !== undefined) {
      const current = await Event.findById(id).select("layoutId").lean();
      const next = layoutId ? String(layoutId) : null;
      if (current && (current.layoutId ?? null) !== next) {
        if (await eventsHaveSales([String(id)])) {
          return res.status(409).json({ error: "No se puede cambiar el layout: el evento ya tiene ventas." });
        }
        update.layoutId = next;
      }
    }

    const ev = await Event.findByIdAndUpdate(id, update, { new: true, runValidators: true, upsert: false });
    if (!ev) return res.status(404).json({ error: "Event not found" });
    res.json(ev);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to update event" });
  }
}

/** DELETE /api/events/:id */
export async function deleteEvent(req: Request, res: Response) {
  try {
    const { id } = req.params;
    if (await eventsHaveSales([String(id)])) {
      return res.status(409).json({ error: "No se puede eliminar un evento con ventas. Pásalo a borrador." });
    }
    const ev = await Event.findByIdAndDelete(id);
    if (!ev) return res.status(404).json({ error: "Event not found" });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Failed to delete event" });
  }
}

/** GET /api/events/:eventId/blocked
 *  Devuelve los asientos bloqueados para el evento.
 *  Por defecto bloquea vendidos ("sold") y holds activos ("active").
 *  Si solo quieres vendidos, cambia el $in a ["sold"].
 */
export async function getBlockedSeats(req: Request, res: Response) {
  try {
    const { eventId } = req.params;
    const sessionId = String(req.query.sessionId ?? "");
    const userId = (req as any).user?.id;

    if (!sessionId) {
      return res.status(400).json({ error: "missing_sessionId" });
    }

    // Los apartados propios sin pagar no se le muestran como ocupados a su dueño
    const holds = await SeatHold.find(
      {
        eventId,
        sessionId,
        $or: [
          { status: "sold" },
          { status: "active", expiresAt: { $gt: new Date() }, ...(userId && { userId: { $ne: userId } }) },
        ],
      },
      { tableId: 1, seatId: 1, _id: 0 }
    ).lean();

    const blocked = holds.map((h) => `${h.tableId}:${h.seatId}`);
    res.json({ blocked });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "failed_to_get_blocked" });
  }
}


