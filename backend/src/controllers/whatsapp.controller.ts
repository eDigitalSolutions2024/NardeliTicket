// src/controllers/sendTickets.controller.ts
import { Request, Response } from "express";
import Order from "../models/Order";
import SeatHold from "../models/SeatHold";
import { isValidObjectId } from "mongoose";
import { canAccessOrder } from "../utils/security";
import {
  ensureTicketPdf,
  ticketFilePath,
  ticketFileName,
} from "../utils/tickets";
import {
  sendWhatsAppText,
  sendWhatsAppDocumentFromFile,
  sendWhatsAppDocument, // fallback por link
} from "../services/whatsapp";

/** Normaliza una base pública para construir URLs de fallback (enlace). */
// BACKEND_URL: URL del servidor Express (donde están los archivos estáticos)
const RAW_BACKEND = (process.env.BACKEND_URL || process.env.PUBLIC_API_BASE_URL || "").trim();

function buildTicketPdfUrl(req: Request, ticketId: string) {
  const base = RAW_BACKEND || `${(req.headers["x-forwarded-proto"] as string) || "http"}://${(req.headers.host || "").replace(/\/+$/, "")}`;
  return `${base}/files/tickets/${ticketId}.pdf`;
}

/** Resuelve {order, seat} para un ticketId dado. Sirve si aún no existe el PDF. */
async function resolveOrderAndSeatForTicket(ticketId: string) {
  // 1) Intento vía Order.tickets
  const order =
    (await Order.findOne({ "tickets.ticketId": ticketId }).lean()) ||
    // 2) Intento vía SeatHold (sold) -> orderId
    (async () => {
      const sh = isValidObjectId(ticketId) ? await SeatHold.findById(ticketId).lean() : null;
      if (!sh?.orderId) return null;
      return Order.findById(sh.orderId).lean();
    })();

  const resolvedOrder = await order;
  if (!resolvedOrder) return { order: null as any, seat: null as any };

  // Seat básico (para el PDF)
  // Busca primero en tickets; si no, en SeatHold.
  const fromTickets =
    (resolvedOrder.tickets || []).find(
      (t: any) => String(t.ticketId) === String(ticketId)
    ) || null;

  let seat: any = null;
  if (fromTickets) {
    seat = {
      zoneId: fromTickets.zoneId,
      tableId: fromTickets.tableId,
      seatId: fromTickets.seatId,
    };
  } else {
    const sh = isValidObjectId(ticketId) ? await SeatHold.findById(ticketId).lean() : null;
    if (sh) {
      seat = {
        zoneId: sh.zoneId,      // puede venir undefined y está bien si no usas zonas
        tableId: sh.tableId,    // ✅ existe en tu modelo
        seatId: sh.seatId,
      };
    }
  }

  return { order: resolvedOrder, seat };
}

/** POST /api/whatsapp/send-tickets
 * body: { phone: string, ticketIds: string[], introMessage?: string }
 */
export const sendTicketsController = async (req: Request, res: Response) => {
  try {
    const phone = String(req.body?.phone ?? "").replace(/[^\d+]/g, "");
    const ids: string[] = Array.isArray(req.body?.ticketIds) ? req.body.ticketIds.map(String) : [];

    if (!/^\+?\d{10,15}$/.test(phone)) {
      return res.status(400).json({ ok: false, error: "Número de teléfono inválido" });
    }
    if (!ids.length || ids.length > 30 || !ids.every((t) => /^[\w-]{6,80}$/.test(t))) {
      return res.status(400).json({ ok: false, error: "Boletos inválidos" });
    }
    for (const tid of ids) {
      const { order } = await resolveOrderAndSeatForTicket(tid);
      if (!canAccessOrder(order, (req as any).user) || order.status !== "paid") {
        return res.status(404).json({ ok: false, error: "Boleto no encontrado" });
      }
    }

    // El texto es fijo: el navegador no puede escribir mensajes desde nuestro número
    try {
      await sendWhatsAppText(phone, "¡Gracias por tu compra en NardeliTicket! Te enviamos tus boletos en PDF.");
    } catch (e) {
      console.warn("⚠️ No se pudo enviar introMessage:", (e as any)?.message);
    }

    const results: any[] = [];

    for (const tid of ids) {
      try {
        // 1) Garantiza que el PDF exista (si ya existe, ensureTicketPdf no regenera).
        //    Para generarlo necesitamos {order, seat}. Si no existen, igual hacemos fallback por link.
        let orderForPdf: any = null;
        let seatForPdf: any = null;

        try {
          const { order, seat } = await resolveOrderAndSeatForTicket(tid);
          orderForPdf = order;
          seatForPdf = seat;

          if (orderForPdf && seatForPdf) {
            await ensureTicketPdf({ ticketId: tid, order: orderForPdf, seat: seatForPdf });
          }
        } catch (e) {
          console.warn(`⚠️ No se pudo garantizar PDF para ${tid}:`, (e as any)?.message);
        }

        // 2) Intento preferido: ENVIAR ARCHIVO local por media_id
        const filePath = ticketFilePath(tid);
        const filename = ticketFileName(tid);
        const caption  = `Aquí está tu boleto (${tid}). ¡Gracias por tu compra!`;

        try {
          // Envía el archivo adjunto real (sube a /media y manda document.id)
          await sendWhatsAppDocumentFromFile(
            phone,
            filePath,
            filename,
            caption,
            "application/pdf"
          );
          results.push({ tid, mode: "file", ok: true });
          continue; // siguiente ticket
        } catch (fileErr: any) {
          console.warn(`⚠️ Falló envío por archivo (${tid}). Fallback a link. Motivo:`, fileErr?.message);
        }

        // 3) Fallback: Enviar LINK
        const pdfUrl = buildTicketPdfUrl(req, tid);
        await sendWhatsAppDocument(phone, pdfUrl, filename, caption);
        results.push({ tid, mode: "link", ok: true });
      } catch (err: any) {
        console.error("❌ Error con ticket:", tid, err?.message || err);
        results.push({ tid, ok: false });
      }
    }

    return res.json({ ok: true, sent: results.length, results });
  } catch (err: any) {
    console.error("Error enviando boletos por WhatsApp:", err?.response?.data || err);
    return res.status(500).json({
      ok: false,
      error: "No se pudieron enviar los boletos",
    });
  }
};
