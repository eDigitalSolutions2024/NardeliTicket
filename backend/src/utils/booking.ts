// Reglas de compra. Todo se calcula en el servidor: del navegador solo se
// aceptan los identificadores (evento, sesión, mesas, asientos, cantidad).
import { isValidObjectId } from "mongoose";
import Order from "../models/Order";
import SeatHold from "../models/SeatHold";
import { Layout } from "../models/Layout";
import { stripe } from "./stripe";
import { numToLetter } from "./seatLabel";

export const MAX_SEATS = 12; // por orden (público)
export const MAX_GENERAL = 20;
export const STRIPE_SESSION_MIN = 31; // Stripe exige al menos 30
// Mucho más que la sesión de Stripe: si el aviso de pago llega tarde, el asiento
// sigue apartado. Los abandonos se liberan antes con checkout.session.expired.
export const HOLD_MIN = 180;

export class BookingError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type SeatInfo = { zoneId: "VIP" | "ORO"; tableId: string; tableLabel: string; seatLabel: string };

/** Todos los asientos que existen en el plano del evento ("tableId:seatId"). */
async function seatCatalog(eventDoc: any): Promise<Map<string, SeatInfo>> {
  const map = new Map<string, SeatInfo>();

  if (eventDoc.layoutId) {
    const layout = isValidObjectId(eventDoc.layoutId)
      ? await Layout.findById(eventDoc.layoutId).lean()
      : null;
    if (!layout) throw new BookingError(409, "El plano del evento no está disponible.");
    for (const t of layout.tables) {
      for (let n = 1; n <= t.seats; n++) {
        const seatId = `${t.id}-${n}`;
        map.set(`${t.id}:${seatId}`, {
          zoneId: t.zone as "VIP" | "ORO",
          tableId: t.id,
          tableLabel: t.label,
          seatLabel: String(n),
        });
      }
    }
    return map;
  }

  // Salón original: misma numeración que frontend/src/layout/salonLayout.ts
  let global = 0;
  const hidden = ["VIP-15", "ORO-24", "ORO-25"];
  for (const [zoneId, count] of [["VIP", 15], ["ORO", 25]] as const) {
    for (let i = 1; i <= count; i++) {
      const tableId = `${zoneId}-${String(i).padStart(2, "0")}`;
      for (let n = 1; n <= 10; n++) {
        const seatId = `S${++global}`;
        if (hidden.includes(tableId)) continue;
        map.set(`${tableId}:${seatId}`, {
          zoneId,
          tableId,
          tableLabel: `${zoneId}-${numToLetter(i)}`,
          seatLabel: `${numToLetter(i)}${n}`,
        });
      }
    }
  }
  return map;
}

function priceCents(eventDoc: any, zoneId: string): number {
  const key = zoneId.toLowerCase();
  const cents = eventDoc?.pricingCents?.[key];
  if (typeof cents === "number" && cents > 0) return cents;
  const pesos = eventDoc?.pricing?.[key];
  return typeof pesos === "number" && pesos > 0 ? Math.round(pesos * 100) : 0;
}

export type CartLine = {
  zoneId: string;
  tableId: string;
  tableLabel?: string;
  seatIds: string[];
  seatLabels: string[];
  unitPrice: number;
  unitCents: number;
  quantity?: number;
};

export type ResolvedCart = {
  lines: CartLine[];
  qty: number;
  sessionDate: Date;
  pricing: {
    subtotalCents: number;
    feesCents: number;
    taxCents: number;
    discountCents: number;
    totalCents: number;
    currency: "MXN";
    servicePct: number;
  };
};

/** Valida el carrito contra el evento y calcula los importes. */
export async function resolveCart(
  eventDoc: any,
  body: any,
  isStaff: boolean,
  servicePct: number
): Promise<ResolvedCart> {
  if (eventDoc.status !== "published" && !isStaff) {
    throw new BookingError(404, "El evento no está disponible.");
  }

  const session = (eventDoc.sessions ?? []).find(
    (s: any) => String(s._id) === String(body?.sessionId)
  );
  if (!session) throw new BookingError(400, "Selecciona de nuevo la fecha del evento.");
  if (!isStaff && new Date(session.date).getTime() < Date.now()) {
    throw new BookingError(409, "La función de esta fecha ya pasó.");
  }

  const items = Array.isArray(body?.items) ? body.items : [];
  if (!items.length || items.length > 100) throw new BookingError(400, "El carrito no es válido.");

  const lines: CartLine[] = [];

  if (eventDoc.admissionType === "general") {
    const qty = items.reduce((a: number, it: any) => a + Math.floor(Number(it?.quantity) || 0), 0);
    if (qty < 1) throw new BookingError(400, "Debes elegir al menos un boleto.");
    if (!isStaff && qty > MAX_GENERAL) {
      throw new BookingError(400, `Máximo ${MAX_GENERAL} boletos por compra.`);
    }
    const ga = eventDoc.generalAdmission;
    const unitCents = ga?.priceCents > 0 ? ga.priceCents : Math.round((ga?.price || 0) * 100);
    if (!(unitCents > 0)) throw new BookingError(409, "Este evento aún no tiene precio.");
    lines.push({
      zoneId: "GENERAL",
      tableId: "GENERAL",
      seatIds: [],
      seatLabels: [],
      quantity: qty,
      unitCents,
      unitPrice: unitCents / 100,
    });
  } else {
    const catalog = await seatCatalog(eventDoc);
    const offTables = new Set<string>(eventDoc.disabledTables ?? []);
    const offSeats = new Set<string>(eventDoc.disabledSeats ?? []);
    const seen = new Set<string>();
    const byTable = new Map<string, CartLine>();

    for (const it of items) {
      const tableId = String(it?.tableId ?? "");
      for (const raw of Array.isArray(it?.seatIds) ? it.seatIds : []) {
        const seatId = String(raw);
        const key = `${tableId}:${seatId}`;
        const seat = catalog.get(key);
        if (!seat || offTables.has(tableId) || offSeats.has(key)) {
          throw new BookingError(409, "Uno de los asientos ya no está a la venta. Elige de nuevo.");
        }
        if (seen.has(key)) continue;
        seen.add(key);

        let line = byTable.get(tableId);
        if (!line) {
          const unitCents = priceCents(eventDoc, seat.zoneId);
          if (!(unitCents > 0)) throw new BookingError(409, "Esta zona aún no tiene precio.");
          line = {
            zoneId: seat.zoneId,
            tableId,
            tableLabel: seat.tableLabel,
            seatIds: [],
            seatLabels: [],
            unitCents,
            unitPrice: unitCents / 100,
          };
          byTable.set(tableId, line);
        }
        line.seatIds.push(seatId);
        line.seatLabels.push(seat.seatLabel);
      }
    }
    if (!seen.size) throw new BookingError(400, "Selecciona al menos un asiento.");
    if (!isStaff && seen.size > MAX_SEATS) {
      throw new BookingError(400, `Máximo ${MAX_SEATS} asientos por compra.`);
    }
    lines.push(...byTable.values());
  }

  const count = (l: CartLine) => l.seatIds.length || l.quantity || 0;
  const qty = lines.reduce((a, l) => a + count(l), 0);
  const subtotalCents = lines.reduce((a, l) => a + l.unitCents * count(l), 0);
  const feesCents = Math.round((subtotalCents * servicePct) / 100);

  return {
    lines,
    qty,
    sessionDate: new Date(session.date),
    pricing: {
      subtotalCents,
      feesCents,
      taxCents: 0,
      discountCents: 0,
      totalCents: subtotalCents + feesCents,
      currency: "MXN",
      servicePct,
    },
  };
}

/**
 * Si el usuario dejó un pago a medias y vuelve a intentar, se cierra su sesión
 * anterior de Stripe y se liberan sus asientos.
 */
export async function releaseOwnPending(userId: string, eventId: string) {
  const pending = await Order.find({ userId, eventId, status: "pending_payment" });
  for (const order of pending) {
    // sin sesión y recién creada = otra petición la está armando (doble clic)
    const sessionId = order.stripe?.checkoutSessionId;
    if (!sessionId && Date.now() - new Date((order as any).createdAt).getTime() < 2 * 60 * 1000) {
      continue;
    }
    await releaseOrder(order);
  }
}

/** Cierra el cobro de una orden sin pagar y libera sus asientos. */
export async function releaseOrder(order: any) {
  const sessionId = order.stripe?.checkoutSessionId;
  if (sessionId) {
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch {
      return; // ya se pagó o ya estaba cerrada: no tocar
    }
  }
  order.status = "expired";
  await order.save();
  await SeatHold.deleteMany({ orderId: String(order._id), status: "active" });
}

/** Aparta (o vende) los asientos. Si alguno está ocupado, no se queda ninguno. */
export async function claimSeats(opts: {
  eventId: string;
  sessionId: string;
  userId: string;
  orderId: string;
  lines: CartLine[];
  status: "active" | "sold";
}) {
  const { eventId, sessionId, userId, orderId, lines, status } = opts;
  const docs = lines.flatMap((l) =>
    l.seatIds.map((seatId, i) => ({
      eventId,
      sessionId,
      userId,
      orderId,
      tableId: l.tableId,
      seatId,
      zoneId: l.zoneId,
      tableLabel: l.tableLabel,
      seatLabel: l.seatLabels[i],
      status,
      expiresAt: status === "sold" ? null : new Date(Date.now() + HOLD_MIN * 60 * 1000),
    }))
  );
  if (!docs.length) return;

  const taken = () =>
    SeatHold.exists({
      eventId,
      sessionId,
      orderId: { $ne: orderId },
      $and: [
        { $or: docs.map((d) => ({ tableId: d.tableId, seatId: d.seatId })) },
        { $or: [{ status: "sold" }, { status: "active", expiresAt: { $gt: new Date() } }] },
      ],
    });
  const fail = () =>
    new BookingError(409, "Alguien más acaba de tomar uno de esos asientos. Elige otros.");

  if (await taken()) throw fail();
  try {
    await SeatHold.insertMany(docs, { ordered: false });
    // segunda revisión por si dos compras entraron al mismo tiempo
    if (await taken()) throw fail();
  } catch (e: any) {
    await SeatHold.deleteMany({ orderId });
    if (e instanceof BookingError) throw e;
    if (e?.code === 11000 || e?.writeErrors) throw fail();
    throw e;
  }
}
