import { Router, type RequestHandler } from "express";
import {
  listEvents,
  getEvent,
  createEvent,
  updateEvent,
  deleteEvent,
  getBlockedSeats,
} from "../controllers/events.controller";
import { requireAuth, requireAdmin } from "../middlewares/requireAuth";

const router = Router();

// Público. Si llega un token se valida (así el admin ve borradores)
const maybeAuth: RequestHandler = (req, res, next) =>
  req.headers.authorization ? requireAuth(req, res, next) : next();

router.get("/", maybeAuth, listEvents);

router.get("/:eventId/blocked", maybeAuth, getBlockedSeats);

router.get("/:id", maybeAuth, getEvent);

// Solo ADMIN
router.post("/", requireAuth, requireAdmin, createEvent);
router.put("/:id", requireAuth, requireAdmin, updateEvent);
router.delete("/:id", requireAuth, requireAdmin, deleteEvent);

export default router;
