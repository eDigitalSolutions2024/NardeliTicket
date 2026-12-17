// src/routes/auth.routes.ts
import { Router } from "express";
import { login, register, me, refresh, logout } from "../controllers/auth.controller";
import { requireAuth } from "../middlewares/requireAuth";
import { rateLimit, clientIp } from "../utils/security";

const router = Router();

// Contra fuerza bruta: por correo, y un tope amplio por IP (muchos comparten red)
const loginByEmail = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  key: (req) => `${clientIp(req)}|${String(req.body?.email ?? "").toLowerCase()}`,
});
const loginByIp = rateLimit({ windowMs: 10 * 60 * 1000, max: 100 });
const signups = rateLimit({ windowMs: 60 * 60 * 1000, max: 30 });

router.post("/register", signups, register);
router.post("/login", loginByIp, loginByEmail, login);

// Confirmar sesión y retornar perfil
router.get("/me", requireAuth, me); 

router.post("/refresh", refresh);
router.post("/logout", logout);

export default router;
