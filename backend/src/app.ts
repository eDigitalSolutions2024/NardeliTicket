// src/app.ts
import fs from "fs";
import path from "path";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import morgan from "morgan";
import helmet from "helmet";

import eventsRouter from "./routes/events.routes";
import authRouter from "./routes/auth.routes";
import checkoutRoutes from "./routes/checkout.routes";
import webhookRoutes from "./routes/webhooks.routes";
import whatsappRoutes from "./routes/whatsapp.routes";
import adminSalesRoutes from "./routes/admin.sales.routes";
import accountRoutes from "./routes/account.routes";
import layoutsRouter from "./routes/layouts.routes";
const app = express();

// 👇 añade esta línea
app.set("trust proxy", 1);

/** 0) Cabeceras de seguridad */
app.use(
  helmet({
    contentSecurityPolicy: false, // la política del sitio va en nginx
    crossOriginResourcePolicy: { policy: "cross-origin" },
    frameguard: false,
  })
);

/** 1) CORS — origen del frontend (separado de PUBLIC_URL que es del backend) */
const FRONT =
  process.env.FRONTEND_URL ||
  "http://localhost:5173";

app.use(
  cors({
    origin: [FRONT, "http://localhost:5173", "http://localhost:4173"],
    credentials: true,
  })
);

/** 2) Cookies ANTES de rutas que leen req.cookies */
app.use(cookieParser());

/** 3) Stripe webhooks con RAW body ANTES de cualquier parser JSON */
app.use("/api/webhooks", webhookRoutes);

/** 4) Logs */
app.use(morgan("dev"));

/** 5) Parsers normales para el resto de rutas */
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

/** 6) Rutas API */
app.use("/api/auth", authRouter);
app.use("/api/checkout", checkoutRoutes);
app.use("/api/events", eventsRouter);
app.use("/api/layouts", layoutsRouter);
app.use("/api/admin", adminSalesRoutes);
app.use("/api/whatsapp", whatsappRoutes);
app.use("/api/account", accountRoutes);

/** 7) Estáticos (PDFs, etc.) */
app.use(
  "/files/tickets",
  express.static(path.join(__dirname, "tickets"), {
    setHeaders(res, filePath) {
      if (filePath.endsWith(".pdf")) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", 'inline; filename="boletos.pdf"');
      }
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    },
  })
);

// Carpeta estática para las imágenes subidas
app.use(
  "/uploads",
  express.static(path.join(__dirname, "..", "uploads"))
);

// Imágenes de eventos SIN extensión en la URL: algunos proxies (nginx) atienden
// cualquier `.jpg/.png` por su cuenta y nunca llegan aquí; sin extensión sí llegan.
const EVENT_IMG_DIR = path.join(__dirname, "..", "uploads", "events");
app.get("/api/media/events/:name", (req, res) => {
  const name = String(req.params.name);
  if (!/^[\w-]{1,80}$/.test(name)) return res.status(404).end();
  let file: string | undefined;
  try {
    file = fs.readdirSync(EVENT_IMG_DIR).find((f) => /\.(jpe?g|png|webp|gif)$/i.test(f) && f.replace(/\.[^.]+$/, "") === name);
  } catch {}
  if (!file) return res.status(404).end();
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.sendFile(path.join(EVENT_IMG_DIR, file));
});

/** 8) Healthcheck */
app.get("/api/health", (_req, res) => res.json({ ok: true }));

/** 9) Errores sin detalles internos */
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(err?.status || err?.statusCode || 500).json({ error: "request_failed" });
});

export default app;
