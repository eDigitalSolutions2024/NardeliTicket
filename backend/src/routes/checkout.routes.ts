import { Router } from "express";
import { isValidObjectId } from "mongoose";
import { createCheckout, preflightCheckout, streamSingleTicketPdf, generateOrderTicketsPdfs, getOrderStatus } from "../controllers/checkout.controller";
import { requireAuth } from "../middlewares/requireAuth";
import { rateLimit, byUser, canAccessOrder } from "../utils/security";
import Order from "../models/Order";
import { releaseOrder } from "../utils/booking";

const router = Router();
const buying = rateLimit({ windowMs: 10 * 60 * 1000, max: 30, key: byUser });

// Todo lo de compras y boletos exige sesión; las órdenes solo las ve su dueño o un admin
router.use(requireAuth);

router.post("/preflight", buying, preflightCheckout);
router.post("/", buying, createCheckout);
router.get("/tickets/:ticketId.pdf", streamSingleTicketPdf);
router.get("/orders/:orderId/tickets", async (req, res) => {
  try {
    const orderId = String(req.params.orderId);
    const order = isValidObjectId(orderId) ? await Order.findById(orderId).lean() : null;
    if (!order || !canAccessOrder(order, (req as any).user)) {
      return res.status(404).json({ message: "Orden no encontrada" });
    }
    return res.json((order.tickets || []).filter((t) => t.status !== "void").map((t) => t.ticketId));
  } catch (e) {
    console.error(e);
    return res.status(500).json({ message: "Error obteniendo tickets" });
  }
});
router.get("/orders/:orderId/status", getOrderStatus);
router.post("/orders/:orderId/cancel", async (req, res) => {
  try {
    const orderId = String(req.params.orderId);
    const order = isValidObjectId(orderId) ? await Order.findById(orderId) : null;
    if (!order || !canAccessOrder(order, (req as any).user)) {
      return res.status(404).json({ message: "Orden no encontrada" });
    }
    if (order.status === "pending_payment") await releaseOrder(order);
    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ message: "No se pudo cancelar" });
  }
});
router.post("/orders/:orderId/tickets/generate", generateOrderTicketsPdfs);
export default router;
