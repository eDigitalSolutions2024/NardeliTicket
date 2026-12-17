import { Event } from "../models/Event";
import SeatHold from "../models/SeatHold";
import { numToLetter } from "./seatLabel";

/** Sesión a la que pertenece una orden (las órdenes viejas solo guardaron la fecha). */
async function sessionOf(order: any): Promise<string | null> {
  if (order.sessionId) return String(order.sessionId);
  const event: any = await Event.findById(order.eventId).lean();
  const time = new Date(order.sessionDate).getTime();
  const match = event?.sessions?.find((s: any) => new Date(s.date).getTime() === time);
  return match ? String(match._id) : null;
}

export type SeatCheck = { missing: string[]; conflicts: string[] };

/**
 * Comprueba que cada asiento de una orden pagada siga marcado como vendido.
 * Con `repair` vuelve a marcar los que se hayan perdido.
 * `conflicts` = asientos que ya tiene otra orden (hay que reembolsar una).
 */
export async function checkSoldSeats(order: any, repair: boolean): Promise<SeatCheck> {
  const result: SeatCheck = { missing: [], conflicts: [] };
  const items = (order.items || []).filter((i: any) => i.seatIds?.length);
  if (!items.length) return result;

  const sessionId = await sessionOf(order);
  if (!sessionId) {
    result.conflicts.push("no se encontró la función de la orden");
    return result;
  }

  const orderId = String(order._id);
  for (const item of items) {
    for (const seatId of item.seatIds) {
      const where = { eventId: order.eventId, sessionId, tableId: item.tableId, seatId };
      const name = `${item.tableId} ${seatId}`;
      const sold: any = await SeatHold.findOne({ ...where, status: "sold" }).lean();
      if (sold) {
        if (String(sold.orderId) !== orderId) result.conflicts.push(name);
        continue;
      }
      result.missing.push(name);
      if (!repair) continue;

      const number = Number(String(item.tableId).split("-")[1]);
      try {
        await SeatHold.create({
          ...where,
          orderId,
          userId: order.userId,
          zoneId: item.zoneId,
          tableLabel: Number.isFinite(number) ? `${item.zoneId}-${numToLetter(number)}` : item.tableId,
          status: "sold",
          expiresAt: null,
        });
      } catch (e: any) {
        if (e?.code !== 11000) throw e;
        result.conflicts.push(name);
      }
    }
  }
  return result;
}
