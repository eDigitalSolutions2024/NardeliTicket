// src/controllers/checkout.controller.ts
import { Request, Response } from "express";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { Types, isValidObjectId } from "mongoose";
import Order from "../models/Order";
import SeatHold from "../models/SeatHold";
import { stripe } from "../utils/stripe";
import { Event } from "../models/Event";
import {
  ensureTicketPdf,
  ticketFileName,
  ensureMergedTicketsPdf,
  mergedTicketFileName,
} from "../utils/tickets";
import { printNardeliTicket, NardeliTicketPayload } from "../utils/zebraPrinter";
import { tableLabelFromTableId } from "../utils/seatLabel";
import { fulfillPaidOrder } from "../utils/fulfillOrder";
import {
  resolveCart,
  releaseOwnPending,
  claimSeats,
  BookingError,
  HOLD_MIN,
  STRIPE_SESSION_MIN,
  type ResolvedCart,
} from "../utils/booking";
import { canAccessOrder } from "../utils/security";
import { nanoid } from "nanoid";



// ---------- Utilidades de pricing (centavos) ----------
const SERVICE_FEE_PCT = 5;

/** Cantidad de boletos de un item: por asientos (seated) o por cantidad (general). */
function itemQty(it: any): number {
  if (Array.isArray(it?.seatIds) && it.seatIds.length) return it.seatIds.length;
  const q = Number(it?.quantity);
  return Number.isFinite(q) && q > 0 ? Math.floor(q) : 0;
}

/** Precio del boleto (centavos) para eventos de admisión general. */
function generalPriceCents(eventDoc: any): number {
  const c = eventDoc?.generalAdmission?.priceCents;
  if (typeof c === "number" && c > 0) return c;
  const p = eventDoc?.generalAdmission?.price;
  if (typeof p === "number" && p > 0) return Math.round(p * 100);
  return 0;
}

/** Genera N boletos genéricos (sin asiento) para una orden de admisión general. */
function buildGeneralTickets(orderId: string, qty: number) {
  const tickets: any[] = [];
  for (let i = 0; i < qty; i++) {
    tickets.push({
      ticketId: `${orderId}-GEN-${i + 1}-${nanoid(6)}`,
      seatId: `GEN-${i + 1}`,
      tableId: "GENERAL",
      zoneId: "GENERAL",
      status: "issued",
      issuedAt: new Date(),
    });
  }
  return tickets;
}

/**
 * Cantidad de boletos ya comprometidos (vendidos o reservados) de un evento
 * de admisión general. Cuenta órdenes pagadas y pendientes de pago no expiradas.
 */
async function generalSoldQty(eventId: string): Promise<number> {
  const now = Date.now();
  const orders = await Order.find({
    eventId,
    status: { $in: ["paid", "pending_payment"] },
  })
    .select("status expiresAt items")
    // las órdenes viejas sin fecha de expiración no deben apartar cupo para siempre
    .where({ $or: [{ status: "paid" }, { createdAt: { $gt: new Date(now - 24 * 60 * 60 * 1000) } }] })
    .lean();

  let total = 0;
  for (const o of orders as any[]) {
    if (
      o.status === "pending_payment" &&
      o.expiresAt &&
      new Date(o.expiresAt).getTime() < now
    ) {
      continue; // reserva expirada, ya no cuenta
    }
    for (const it of o.items || []) total += itemQty(it);
  }
  return total;
}

function priceCentsForItem(eventDoc: any, it: any): number {
  // Admisión general: precio único del evento (con fallback al unitPrice del item)
  if (eventDoc?.admissionType === "general") {
    const g = generalPriceCents(eventDoc);
    if (g > 0) return g;
    const unit = Number(it?.unitPrice);
    return Number.isFinite(unit) && unit > 0 ? Math.round(unit * 100) : 0;
  }

  // 1) Intentar tomar del evento (pricingCents o pricing*100)
  const key = String(it?.zoneId || "").toLowerCase();
  const fromCents = eventDoc?.pricingCents?.[key];
  if (typeof fromCents === "number" && fromCents > 0) return fromCents;
  const fromPesos = eventDoc?.pricing?.[key];
  if (typeof fromPesos === "number" && fromPesos > 0) return Math.round(fromPesos * 100);

  // 2) Fallback: usar unitPrice del payload (pesos) * 100
  const unit = Number(it?.unitPrice);
  if (Number.isFinite(unit) && unit > 0) return Math.round(unit * 100);

  // 3) Si todo falla, 0
  return 0;
}

const isStaffUser = (user: any) => user?.role === "admin";

async function assertCapacity(eventDoc: any, qty: number) {
  const capacity = eventDoc?.generalAdmission?.capacity;
  if (capacity === null || capacity === undefined) return;
  const left = Math.max(0, Number(capacity) - (await generalSoldQty(String(eventDoc._id))));
  if (qty > left) {
    throw new BookingError(
      409,
      left > 0 ? `Solo quedan ${left} boletos disponibles.` : "Boletos agotados para este evento."
    );
  }
}

/** Carga el evento y valida el carrito completo. */
async function loadCart(req: Request & { user?: any }) {
  const eventId = String(req.body?.eventId ?? "");
  const eventDoc: any = isValidObjectId(eventId) ? await Event.findById(eventId).lean() : null;
  if (!eventDoc) throw new BookingError(404, "El evento no existe.");
  const cart = await resolveCart(eventDoc, req.body, isStaffUser(req.user), SERVICE_FEE_PCT);
  return { eventId, eventDoc, cart };
}

function sendError(res: Response, err: any) {
  if (err instanceof BookingError) {
    return res.status(err.status).json({ error: "booking", message: err.message });
  }
  console.error("checkout error:", err);
  return res
    .status(500)
    .json({ error: "checkout_failed", message: "No se pudo procesar la compra. Inténtalo de nuevo." });
}

// ---------- Handler: PRE-FLIGHT ----------
export const preflightCheckout = async (req: Request & { user?: any }, res: Response) => {
  try {
    const { eventDoc, cart } = await loadCart(req);
    if (eventDoc.admissionType === "general") await assertCapacity(eventDoc, cart.qty);
    return res.json({ ok: true, pricing: cart.pricing });
  } catch (err) {
    return sendError(res, err);
  }
};

async function printCashTickets(eventDoc: any, cart: ResolvedCart, orderId: string, buyer: string) {
  try {
    const eventPlace = [eventDoc.venue, eventDoc.city].filter(Boolean).join(", ");
    const base = {
      eventName: eventDoc.title || "Evento Nardeli",
      dateLabel: cart.sessionDate.toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" }),
      eventPlace,
      orderFolio: orderId,
      buyerName: buyer,
      priceLabel: new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(
        cart.pricing.totalCents / 100
      ),
    };
    if (eventDoc.admissionType === "general") {
      for (let i = 0; i < cart.qty; i++) {
        await printNardeliTicket({
          ...base,
          zone: "GENERAL",
          tableLabel: "-",
          seatLabels: [`Boleto ${i + 1}/${cart.qty}`],
          ticketCode: `${orderId}-${i + 1}`,
        } as NardeliTicketPayload);
      }
    } else {
      await printNardeliTicket({
        ...base,
        zone: cart.lines[0].zoneId,
        tableLabel: cart.lines.map((l) => l.tableLabel).join(", "),
        seatLabels: cart.lines.flatMap((l) => l.seatLabels),
        ticketCode: orderId,
      } as NardeliTicketPayload);
    }
  } catch (printErr) {
    console.error("Error imprimiendo boletos en Zebra:", printErr);
  }
}

/** POST /api/checkout */
export const createCheckout = async (req: Request & { user?: any }, res: Response) => {
  try {
    const { paymentMethod = "card", cashPayment, cashCustomer, sessionId } = req.body ?? {};
    const userId = String(req.user.id);

    if (paymentMethod !== "card" && paymentMethod !== "cash") {
      throw new BookingError(400, "Método de pago inválido.");
    }
    // Pago en efectivo SOLO para cuentas internas
    if (paymentMethod === "cash" && !isStaffUser(req.user)) {
      throw new BookingError(403, "El pago en efectivo solo lo registra la taquilla.");
    }
    const buyerName = String(cashCustomer?.name ?? "").trim().slice(0, 120);
    if (paymentMethod === "cash" && !buyerName) {
      throw new BookingError(400, "Para pago en efectivo es obligatorio el nombre del cliente.");
    }

    const { eventId, eventDoc, cart } = await loadCart(req);
    const general = eventDoc.admissionType === "general";
    await releaseOwnPending(userId, eventId);
    if (general) await assertCapacity(eventDoc, cart.qty);

    const now = new Date();
    const _id = new Types.ObjectId();
    const orderId = String(_id);

    // Se apartan los asientos ANTES de cobrar para que nadie los compre dos veces
    await claimSeats({
      eventId,
      sessionId: String(sessionId),
      userId,
      orderId,
      lines: cart.lines,
      status: paymentMethod === "cash" ? "sold" : "active",
    });

    const { pricing } = cart;
    const baseOrderData: any = {
      _id,
      userId,
      eventId,
      sessionId,
      sessionDate: cart.sessionDate,
      items: cart.lines,
      totals: {
        subtotal: pricing.subtotalCents / 100,
        fees: pricing.feesCents / 100,
        total: pricing.totalCents / 100,
        seatCount: cart.qty,
      },
      currency: "MXN",
      totalsCents: {
        subtotal: pricing.subtotalCents,
        fees: pricing.feesCents,
        tax: 0,
        discount: 0,
        total: pricing.totalCents,
      },
      paymentMethod,
      admissionType: general ? "general" : "seated",
    };

    try {
      if (paymentMethod === "card") {
        const order = await Order.create({
          ...baseOrderData,
          status: "pending_payment",
          expiresAt: new Date(Date.now() + HOLD_MIN * 60 * 1000),
          statusTimeline: [{ status: "pending_payment", at: now }],
        });

        const line_items: any[] = cart.lines.map((l) => ({
          quantity: l.seatIds.length || l.quantity,
          price_data: {
            currency: "mxn",
            unit_amount: l.unitCents,
            product_data: {
              name: general
                ? `Boletos • ${eventDoc.title}`
                : `Entradas • ${l.zoneId} mesa ${l.tableLabel} (${l.seatLabels.join(", ")})`,
            },
          },
        }));
        if (pricing.feesCents > 0) {
          line_items.push({
            quantity: 1,
            price_data: {
              currency: "mxn",
              unit_amount: pricing.feesCents,
              product_data: { name: `Tarifa de servicio (${pricing.servicePct}%)` },
            },
          });
        }

        const session = await stripe.checkout.sessions.create({
          mode: "payment",
          payment_method_types: ["card"],
          line_items,
          metadata: { orderId, eventId },
          expires_at: Math.floor(Date.now() / 1000) + STRIPE_SESSION_MIN * 60,
          success_url: `${process.env.PUBLIC_URL}/checkout/success?orderId=${orderId}&pm=card&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${process.env.PUBLIC_URL}/checkout/cancel?order=${orderId}`,
        });

        order.stripe = { checkoutSessionId: session.id };
        await order.save();
        return res.json({ checkoutUrl: session.url, orderId });
      }

      // Efectivo en taquilla
      const amountGiven = Number(cashPayment?.amountGiven ?? 0);
      if (!(amountGiven * 100 >= pricing.totalCents)) {
        throw new BookingError(400, "El efectivo recibido no cubre el total.");
      }
      const order = await Order.create({
        ...baseOrderData,
        status: "paid",
        paidAt: now,
        buyer: {
          name: buyerName,
          phone: String(cashCustomer.phone ?? "").trim() || undefined,
          email: String(cashCustomer.email ?? "").trim() || undefined,
        },
        statusTimeline: [
          { status: "pending_payment", at: now, note: "Orden creada para pago en efectivo" },
          { status: "paid", at: now, note: "Pago en efectivo registrado en taquilla" },
        ],
        cashPayment: {
          amountGiven,
          change: (Math.round(amountGiven * 100) - pricing.totalCents) / 100,
          registeredAt: now,
          cashierUserId: userId,
        },
      });

      if (general) {
        order.tickets = buildGeneralTickets(orderId, cart.qty) as any;
        await order.save();
      }
      await printCashTickets(eventDoc, cart, orderId, buyerName);

      return res.json({
        ok: true,
        orderId,
        successUrl: `${process.env.PUBLIC_URL}/checkout/success?orderId=${orderId}`,
      });
    } catch (e) {
      // no dejar asientos apartados si la orden no se pudo completar
      await Promise.all([SeatHold.deleteMany({ orderId }), Order.deleteOne({ _id })]);
      throw e;
    }
  } catch (err) {
    return sendError(res, err);
  }
};

/**
 * GET /api/tickets/:ticketId.pdf
 * Genera un PDF de UN boleto (ticketId) buscando dentro de la colección Order.
 */
export async function streamSingleTicketPdf(req: Request, res: Response) {
  try {
    const ticketId = String(req.params.ticketId);

    // 1) Busca la orden que contiene ese ticket
    const order = await Order.findOne({ "tickets.ticketId": ticketId }).lean();
    if (!order || !canAccessOrder(order, (req as any).user)) {
      return res.status(404).json({ message: "Boleto no encontrado" });
    }

    const ticket = (order.tickets || []).find(
      (t: any) => String(t.ticketId) === String(ticketId)
    );
    if (!ticket) return res.status(404).json({ message: "Boleto no encontrado" });

    // 2) Carga (opcional) del evento para encabezado
    let event: any = null;
    if (order.eventId) {
      event = await Event.findById(order.eventId).lean();
    }

    // 3) Headers
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="ticket-${ticketId}.pdf"`);

    // 4) PDF streaming
    const doc = new PDFDocument({ size: "A4", margin: 36 });
    doc.pipe(res);

    // Base pública para QR/links
    const PUBLIC_BASE = process.env.PUBLIC_BASE_URL || "http://localhost:5173";

    // URL de verificación (ajusta al endpoint real si ya lo tienes)
    const verifyUrl = `${PUBLIC_BASE}/tickets/verify?oid=${order._id}&tid=${ticketId}`;

    // Utilidad: QR -> Buffer PNG
    async function toQrBuf(text: string): Promise<Buffer> {
      const dataUrl = await QRCode.toDataURL(text, {
        errorCorrectionLevel: "M",
        margin: 1,
        scale: 6,
      });
      const base64 = dataUrl.split(",")[1];
      return Buffer.from(base64, "base64");
    }

    // ------- Render del boleto -------
    // Encabezado
    const eventTitle = event?.title || "Evento";
    const eventDate = order.sessionDate || event?.sessions?.[0]?.date || null;
    const eventLoc = [event?.venue, event?.city].filter(Boolean).join(", ");

    doc.fontSize(22).fillColor("#111").text("NardeliTicket");
    doc
      .moveDown(0.3)
      .fontSize(14)
      .fillColor("#444")
      .text(`${eventTitle}  |  Folio: #${order._id}`);

    if (eventDate) {
      const f = new Date(eventDate).toLocaleString("es-MX");
      doc.fontSize(12).fillColor("#444").text(`Fecha: ${f}`);
    }
    if (eventLoc) {
      doc.fontSize(12).fillColor("#444").text(`Lugar: ${eventLoc}`);
    }
    doc.moveDown();

    // Tarjeta
    const cardX = 36,
      cardY = 140,
      cardW = doc.page.width - 72,
      cardH = 170;
    doc
      .roundedRect(cardX, cardY, cardW, cardH, 10)
      .strokeColor("#e5e7eb")
      .lineWidth(1.5)
      .stroke();
    doc.fontSize(18).fillColor("#111").text("Boleto", cardX + 12, cardY + 12);

    doc.fontSize(12).fillColor("#333");
    doc.text(`Ticket ID: ${ticket.ticketId}`, cardX + 12, cardY + 40);
    const isGeneralTicket =
      String((ticket as any).zoneId ?? "").toUpperCase() === "GENERAL" ||
      (order as any).admissionType === "general";
    if (isGeneralTicket) {
      doc.text(`Tipo de acceso: Admisión general`, cardX + 12, cardY + 58);
      doc.text(`Presenta este boleto en el acceso.`, cardX + 12, cardY + 76);
    } else {
      doc.text(`Zona: ${ticket.zoneId}`, cardX + 12, cardY + 58);
      doc.text(`Mesa: ${ticket.tableId}`, cardX + 12, cardY + 76);
      doc.text(`Asiento: ${ticket.seatId}`, cardX + 12, cardY + 94);
    }

    const qrBuf = await toQrBuf(verifyUrl);
    const qrSize = 170;
    doc.image(qrBuf, cardX + cardW - qrSize - 12, cardY + 12, {
      width: qrSize,
      height: qrSize,
    });

    doc
      .fillColor("#6b7280")
      .fontSize(10)
      .text(`Escanea el QR para validar tu boleto.`, cardX + 12, cardY + cardH + 12, {
        width: cardW - 24,
      });

    doc.end();
  } catch (err) {
    console.error("PDF ticket error:", err);
    res.status(500).json({ message: "No se pudo generar el PDF del boleto" });
  }
}

export async function generateOrderTicketsPdfs(req: Request, res: Response) {
  try {
    const { orderId } = req.params;
    const order = isValidObjectId(orderId) ? await Order.findById(orderId).lean() : null;
    if (!order || !canAccessOrder(order, (req as any).user)) {
      return res.status(404).json({ message: "Orden no encontrada" });
    }
    if (order.status !== "paid") {
      return res.status(400).json({ message: "La orden no está pagada" });
    }

    const event = order.eventId ? await Event.findById(order.eventId).lean() : null;

    // ================================================================
    // ADMISIÓN GENERAL: los boletos no tienen asiento; se generan desde
    // order.tickets (emitidos por webhook en tarjeta o al cobrar en efectivo).
    // ================================================================
    if ((order as any).admissionType === "general" || (event as any)?.admissionType === "general") {
      const genTickets = (order.tickets || []).filter((t: any) => t.status !== "void");
      if (!genTickets.length) {
        return res.status(400).json({ message: "No hay boletos emitidos para esta orden" });
      }

      const eventName = event?.title ?? "Evento";
      const eventDate = (order as any).sessionDate ?? event?.sessions?.[0]?.date ?? undefined;
      const eventPlace = [event?.venue, event?.city].filter(Boolean).join(", ");
      const orderForPdf = { ...order, eventName, eventDate, eventPlace };
      const pricePesos = event ? generalPriceCents(event) / 100 : undefined;

      const genTotal = (genTickets as any[]).length;
      for (let i = 0; i < (genTickets as any[]).length; i++) {
        const t = (genTickets as any[])[i];
        await ensureTicketPdf({
          ticketId: t.ticketId,
          order: orderForPdf,
          seat: {
            general: true,
            ticketNumber: i + 1,
            ticketTotal: genTotal,
            price: pricePesos,
          },
        });
      }

      const origin = process.env.BACKEND_URL || process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`;
      const base = `${origin}/files/tickets`;
      const files = (genTickets as any[]).map((t) => ({
        ticketId: t.ticketId,
        fileName: ticketFileName(t.ticketId),
        url: `${base}/${ticketFileName(t.ticketId)}`,
      }));

      const ticketIds = (genTickets as any[]).map((t) => t.ticketId);
      await ensureMergedTicketsPdf(String(order._id), ticketIds);
      const merged = {
        fileName: mergedTicketFileName(String(order._id)),
        url: `${base}/${mergedTicketFileName(String(order._id))}`,
      };

      return res.json({ orderId, count: files.length, files, merged });
    }

    const seats = await SeatHold.find({
  orderId,
  status: { $in: ["sold", "active"] }, // card -> active, cash -> sold
}).lean();

    const tickets = seats.map((s: any) => ({
  ticketId: String(s._id),       // 👈 ticket pdf id = SeatHold _id (consistente)
  seatId: String(s.seatId),
  tableId: s.tableId,
  zoneId: s.zoneId,
  seatLabel: s.seatLabel,
  tableLabel: s.tableLabel,
}));





    if (!tickets.length) {
      return res
        .status(400)
        .json({ message: "No hay tickets/asientos vendidos para esta orden" });
    }

    const itemBySeat = new Map<string, any>();
    for (const it of (order as any).items || []) {
      for (const sid of it.seatIds || []) {
        itemBySeat.set(String(sid), it);
      }
    }

    // generar PDFs individuales
    for (const t of tickets) {
      const s =
  seats.find((x: any) => String(x._id) === String(t.ticketId)) ||
  seats.find((x: any) => String(x.seatId) === String(t.seatId)) || // ✅
  ({} as any);


      const it =
        itemBySeat.get(String(s.seatId)) ||
        itemBySeat.get(String(s._id)) ||
        itemBySeat.get(String(t.seatId)) ||
        null;

      const zoneId = t.zoneId ?? it?.zoneId ?? s.zoneId ?? s.zone ?? undefined;

      let pricePesos: number | undefined = undefined;
      if (event && it) {
        const cents = priceCentsForItem(event, it);
        if (Number.isFinite(cents)) pricePesos = Math.round(cents) / 100;
      } else if (typeof it?.unitPrice === "number") {
        pricePesos = it.unitPrice;
      }

      const rawSeatId = String((s as any)?.seatId ?? (t as any)?.seatId ?? (s as any)?.seat ?? "");
      const idxInItem = Array.isArray(it?.seatIds) ? it.seatIds.findIndex((x: any) => String(x) === rawSeatId) : -1;

      const seatForPdf = {
  zoneId,

  tableLabel:
    (s as any)?.tableLabel ??
    tableLabelFromTableId((t as any)?.tableId ?? (s as any)?.tableId) ??
    undefined,

  seatLabel:
    (s as any)?.seatLabel ??   // ✅ PRIORIDAD ABSOLUTA
    undefined,

  tableId: (t as any)?.tableId ?? (s as any)?.tableId ?? undefined,
  seatId: rawSeatId || undefined,
  price: pricePesos,
};



      const eventName = event?.title ?? "Evento";
      const eventDate =
        (order as any).sessionDate ?? event?.sessions?.[0]?.date ?? undefined;
      const eventPlace = [event?.venue, event?.city].filter(Boolean).join(", ");

      const orderForPdf = {
        ...order,
        eventName,
        eventDate,
        eventPlace,
      };
      await ensureTicketPdf({
        ticketId: t.ticketId,
        order: orderForPdf,
        seat: seatForPdf,
      });
    }

    // URLs — usar BACKEND_URL para que los PDFs apunten al servidor Express, no al frontend
    const origin =
      process.env.BACKEND_URL || process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`;
    const base = `${origin}/files/tickets`;

    const files = tickets.map((t: any) => ({
      ticketId: t.ticketId,
      fileName: ticketFileName(t.ticketId),
      url: `${base}/${ticketFileName(t.ticketId)}`,
    }));

    // PDF combinado (1 archivo por orden)
    const ticketIds = tickets.map((t: any) => t.ticketId);
    await ensureMergedTicketsPdf(String(order._id), ticketIds);

    const merged = {
      fileName: mergedTicketFileName(String(order._id)),
      url: `${base}/${mergedTicketFileName(String(order._id))}`,
    };

    return res.json({ orderId, count: files.length, files, merged, file: merged });
  } catch (e: any) {
    console.error("generateOrderTicketsPdfs error:", e);
    return res
      .status(500)
      .json({ message: "No se pudieron generar los PDFs" });
  }
  
}

/**
 * GET /api/checkout/orders/:orderId/status
 * Confirma el pago directamente con Stripe (red de seguridad si el webhook
 * no llegó, p. ej. en local sin Stripe CLI) y finaliza la orden si está pagada.
 */
export async function getOrderStatus(req: Request, res: Response) {
  try {
    const { orderId } = req.params;
    const order = isValidObjectId(orderId) ? await Order.findById(orderId).lean() : null;
    if (!order || !canAccessOrder(order, (req as any).user)) {
      return res.status(404).json({ message: "Orden no encontrada" });
    }

    if (order.status !== "paid" && (order as any)?.stripe?.checkoutSessionId) {
      try {
        const session = await stripe.checkout.sessions.retrieve(
          (order as any).stripe.checkoutSessionId
        );
        if (session.payment_status === "paid") {
          await fulfillPaidOrder(String(orderId), {
            paymentIntentId: (session.payment_intent as string) || undefined,
          });
        }
      } catch (e) {
        console.error("getOrderStatus retrieve error:", e);
      }
    }

    const fresh = await Order.findById(orderId).lean();
    const ticketCount = (fresh?.tickets || []).filter(
      (t: any) => t.status !== "void"
    ).length;
    return res.json({
      status: fresh?.status,
      paid: fresh?.status === "paid",
      ticketCount,
    });
  } catch (e: any) {
    console.error("getOrderStatus error:", e);
    return res.status(500).json({ message: "Error consultando estado" });
  }
}
