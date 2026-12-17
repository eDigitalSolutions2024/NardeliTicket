import { Router } from "express";
import {
  listLayouts,
  getLayout,
  createLayout,
  updateLayout,
  deleteLayout,
} from "../controllers/layouts.controller";
import { requireAuth, requireAdmin } from "../middlewares/requireAuth";

const router = Router();

// Público: el comprador necesita leer el plano
router.get("/", listLayouts);
router.get("/:id", getLayout);

// Solo ADMIN
router.post("/", requireAuth, requireAdmin, createLayout);
router.put("/:id", requireAuth, requireAdmin, updateLayout);
router.delete("/:id", requireAuth, requireAdmin, deleteLayout);

export default router;
