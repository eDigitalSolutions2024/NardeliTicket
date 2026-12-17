import { isValidObjectId } from "mongoose";
import { Layout } from "../models/Layout";
import Order from "../models/Order";
import SeatHold from "../models/SeatHold";

/** ¿Alguno de estos eventos ya tiene asientos vendidos o apartados? */
export async function eventsHaveSales(eventIds: string[]): Promise<boolean> {
  if (!eventIds.length) return false;
  const [hold, order] = await Promise.all([
    SeatHold.exists({ eventId: { $in: eventIds }, status: { $in: ["sold", "active"] } }),
    Order.exists({ eventId: { $in: eventIds }, status: "paid" }),
  ]);
  return !!(hold || order);
}

/**
 * Etiquetas de mesa (tableId -> label) del layout personalizado de un evento.
 * Regresa null si el evento usa el salón original.
 */
export async function tableLabelsForEvent(eventDoc: any): Promise<Map<string, string> | null> {
  if (!eventDoc?.layoutId || !isValidObjectId(eventDoc.layoutId)) return null;
  const layout = await Layout.findById(eventDoc.layoutId).lean();
  if (!layout) return null;
  return new Map(layout.tables.map((t) => [t.id, t.label]));
}
