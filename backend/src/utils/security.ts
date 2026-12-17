import type { Request, Response, NextFunction, RequestHandler } from "express";

/** IP real del visitante (detrás de Cloudflare). */
export function clientIp(req: Request): string {
  return String(req.headers["cf-connecting-ip"] || req.ip || "desconocida");
}

/**
 * Límite de peticiones en memoria (ventana fija).
 * Sirve para un solo proceso; con varias instancias usar Redis o Cloudflare.
 */
export function rateLimit(opts: {
  windowMs: number;
  max: number;
  key?: (req: Request) => string;
}): RequestHandler {
  const hits = new Map<string, { n: number; until: number }>();

  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  }, opts.windowMs).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = opts.key ? opts.key(req) : clientIp(req);
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.until < now) {
      h = { n: 0, until: now + opts.windowMs };
      hits.set(key, h);
    }
    if (++h.n > opts.max) {
      res.setHeader("Retry-After", String(Math.ceil((h.until - now) / 1000)));
      const message = "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.";
      return res.status(429).json({ error: message, message });
    }
    next();
  };
}

/** Para limitar por usuario autenticado (usar después de requireAuth). */
export const byUser = (req: Request) => String((req as any).user?.id || clientIp(req));

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** ¿El usuario puede ver esta orden? (dueño o admin) */
export function canAccessOrder(order: any, user: any): boolean {
  return !!order && !!user && (user.role === "admin" || String(order.userId) === String(user.id));
}
