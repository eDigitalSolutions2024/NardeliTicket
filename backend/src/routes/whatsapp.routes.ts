// src/routes/whatsapp.routes.ts
import { Router } from "express";
import { sendTicketsController } from "../controllers/whatsapp.controller";
import { requireAuth } from "../middlewares/requireAuth";
import { rateLimit, byUser } from "../utils/security";

const router = Router();

// POST /api/whatsapp/send-tickets
router.post(
  "/send-tickets",
  requireAuth,
  rateLimit({ windowMs: 10 * 60 * 1000, max: 6, key: byUser }),
  sendTicketsController
);

export default router;
