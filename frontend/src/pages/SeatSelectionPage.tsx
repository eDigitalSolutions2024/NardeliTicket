// src/pages/SeatSelectionPage.tsx
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { getEvent, fetchBlockedSeats } from "../api/events";
import { fetchLayout } from "../api/layouts";
import { useAuth } from "../auth/AuthProviders";
import SeatMap, { ZONE_STYLE } from "../components/SeatMap";
import { buildSeatMap, originalSeatMap, type SeatMap as SeatMapData, type ZoneId } from "../layout/layoutModel";
import type { EventItem } from "../types/Event";
import { useCart } from "../store/useCartStore";
import "../CSS/SeatSelection.css";

// Solo informativos: el servidor vuelve a validar y calcular todo al pagar
const MAX_SEATS = 12;
const FEE_PCT = 5;
const REFRESH_MS = 30_000;

const money = (n: number) =>
  new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(n);

export default function SeatSelectionPage() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { sessionDate, sessionId } = (location.state ?? {}) as {
    sessionDate?: string;
    sessionId?: string;
  };

  const [data, setData] = useState<{ event: EventItem; map: SeatMapData } | null>(null);
  const [failed, setFailed] = useState(false);
  const [sold, setSold] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const setCart = useCart((s) => s.setCart);
  const otherCart = useCart((s) => !!s.cart && (s.cart.eventId !== id || s.cart.sessionId !== sessionId));
  // lo que ya estaba en el carrito de esta función aparece marcado
  const [selected, setSelected] = useState<Record<string, string[]>>(() => {
    const cart = useCart.getState().cart;
    if (cart?.eventId !== id || cart.sessionId !== sessionId) return {};
    return Object.fromEntries(cart.items.map((it) => [it.tableId, it.seatIds]));
  });

  useEffect(() => {
    if (!sessionDate) navigate(`/events/${id}`, { replace: true });
  }, [sessionDate, id, navigate]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const event = await getEvent(id);
        const map = event.layoutId ? buildSeatMap(await fetchLayout(event.layoutId)) : originalSeatMap();
        if (alive) setData({ event, map });
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  // Asientos ocupados: al entrar, cada 30 s y al volver a la pestaña
  useEffect(() => {
    if (!sessionId) return;
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      fetchBlockedSeats(id, sessionId)
        .then((list) => alive && setSold(list))
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [id, sessionId]);

  const blocked = useMemo(() => new Set(sold), [sold]);
  const hiddenTables = useMemo(() => new Set(data?.event.disabledTables ?? []), [data]);
  const hiddenSeats = useMemo(() => new Set(data?.event.disabledSeats ?? []), [data]);

  // Lo que se puede vender en este evento: "mesa:asiento" -> datos
  const catalog = useMemo(() => {
    const out = new Map<string, { zone: ZoneId; table: string; seat: string; price: number }>();
    data?.map.tables.forEach((t) => {
      if (hiddenTables.has(t.id)) return;
      const price = Number(data.event.pricing?.[t.zoneId === "VIP" ? "vip" : "oro"] ?? 0);
      t.seats.forEach((s) => {
        const key = `${t.id}:${s.id}`;
        if (!hiddenSeats.has(key)) out.set(key, { zone: t.zoneId, table: t.label, seat: s.label, price });
      });
    });
    return out;
  }, [data, hiddenTables, hiddenSeats]);

  // Quita de la selección lo que alguien más haya comprado o ya no exista
  useEffect(() => {
    if (!data) return;
    setSelected((prev) => {
      let changed = false;
      const next: Record<string, string[]> = {};
      for (const [tableId, seats] of Object.entries(prev)) {
        const kept = seats.filter((s) => catalog.has(`${tableId}:${s}`) && !blocked.has(`${tableId}:${s}`));
        if (kept.length !== seats.length) changed = true;
        if (kept.length) next[tableId] = kept;
      }
      if (changed) setNotice("Quitamos asientos que ya no están disponibles.");
      return changed ? next : prev;
    });
  }, [data, catalog, blocked]);

  // cada cambio se refleja en el carrito (y en el número del menú)
  useEffect(() => {
    if (!data || !sessionId) return;
    const items = Object.entries(selected).flatMap(([tableId, seatIds]) => {
      const infos = seatIds.flatMap((s) => catalog.get(`${tableId}:${s}`) ?? []);
      if (!infos.length || infos.length !== seatIds.length) return [];
      return [{
        zoneId: infos[0].zone,
        tableId,
        tableLabel: infos[0].table,
        seatIds,
        seatLabels: infos.map((i) => i.seat),
        unitPrice: infos[0].price,
      }];
    });
    const current = useCart.getState().cart;
    const mine = current?.eventId === id && current.sessionId === sessionId;
    // entrar a ver otra función no borra el carrito; elegir asientos sí lo reemplaza
    if (items.length) setCart({ eventId: id, sessionId, sessionDate, items });
    else if (mine) setCart(null);
  }, [selected, catalog, data, id, sessionId, sessionDate, setCart]);

  const toggle = useCallback((tableId: string, seatId: string) => {
    setNotice("");
    setSelected((prev) => {
      const current = prev[tableId] ?? [];
      const adding = !current.includes(seatId);
      if (adding && Object.values(prev).flat().length >= MAX_SEATS) {
        setNotice(`Puedes elegir hasta ${MAX_SEATS} asientos por compra.`);
        return prev;
      }
      const seats = adding ? [...current, seatId] : current.filter((s) => s !== seatId);
      const next = { ...prev, [tableId]: seats };
      if (!seats.length) delete next[tableId];
      return next;
    });
  }, []);

  if (failed) {
    return (
      <div className="ss ss-state">
        <p>No pudimos cargar el mapa del salón.</p>
        <button className="ss-back" onClick={() => window.location.reload()}>Intentar de nuevo</button>
      </div>
    );
  }
  if (!data) return <div className="ss ss-state">Cargando el salón…</div>;

  const { event, map } = data;
  // el recuadro toma la forma del plano para no dejar espacio muerto
  const [, , planW, planH] = map.viewBox.split(" ").map(Number);
  const chosen = Object.entries(selected).flatMap(([tableId, seats]) =>
    seats.flatMap((seatId) => {
      const info = catalog.get(`${tableId}:${seatId}`);
      return info ? [{ tableId, seatId, ...info }] : [];
    })
  );
  const subtotal = chosen.reduce((a, s) => a + s.price, 0);
  const fees = (subtotal * FEE_PCT) / 100;
  const total = subtotal + fees;
  const unpriced = chosen.some((s) => s.price <= 0);
  const canPay = chosen.length > 0 && !unpriced;

  const zones = (["VIP", "ORO"] as const)
    .filter((z) => map.tables.some((t) => t.zoneId === z && !hiddenTables.has(t.id)))
    .map((z) => ({ id: z, price: Number(event.pricing?.[z === "VIP" ? "vip" : "oro"] ?? 0) }));

  function goToPay() {
    if (user) navigate("/cart");
    else navigate("/auth?tab=login", { state: { redirectTo: "/cart" } });
  }

  return (
    <div className="ss" style={{ "--plan-ratio": planW / planH } as React.CSSProperties}>
      <header className="ss-head">
        <div>
          <button type="button" className="ss-back" onClick={() => navigate(`/events/${id}`)}>
            ← Volver al evento
          </button>
          <h1 className="ss-title">{event.title}</h1>
          {sessionDate && (
            <p className="ss-meta">
              {new Date(sessionDate).toLocaleString("es-MX", { dateStyle: "full", timeStyle: "short" })}
            </p>
          )}
        </div>
        <div className="ss-zones">
          {zones.map((z) => (
            <div key={z.id} className="ss-zone">
              <i style={{ background: ZONE_STYLE[z.id].color }} />
              {ZONE_STYLE[z.id].name}
              <strong>{z.price > 0 ? money(z.price) : "Próximamente"}</strong>
            </div>
          ))}
        </div>
      </header>

      <div className="ss-grid">
        <section>
          <p className="ss-hint">
            <span aria-hidden>👆</span>
            <span>
              <strong>Primero selecciona una mesa</strong> y después elige tus asientos.
            </span>
          </p>
          <SeatMap
            map={map}
            selected={selected}
            blocked={blocked}
            hiddenTables={hiddenTables}
            hiddenSeats={hiddenSeats}
            onSeat={toggle}
            max={MAX_SEATS}
            prices={{ VIP: Number(event.pricing?.vip ?? 0), ORO: Number(event.pricing?.oro ?? 0) }}
          />
          <p className="ss-legend">
            <span><i className="ss-dot" /> Disponible</span>
            <span><i className="ss-dot is-selected" /> Tu selección</span>
            <span><i className="ss-dot is-taken" /> No disponible</span>
          </p>
        </section>

        <aside className="ss-side">
          <h2>Tus asientos</h2>
          <span className="ss-count">{chosen.length} de {MAX_SEATS}</span>

          {chosen.length ? (
            <ul className="ss-list">
              {chosen.map((s) => (
                <li key={`${s.tableId}:${s.seatId}`} className="ss-item">
                  <i style={{ background: ZONE_STYLE[s.zone].color }} />
                  <div>
                    Mesa {s.table} · Asiento {s.seat}
                    <small>{ZONE_STYLE[s.zone].name}</small>
                  </div>
                  <span>{money(s.price)}</span>
                  <button type="button" aria-label="Quitar asiento" onClick={() => toggle(s.tableId, s.seatId)}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ss-empty">Toca una mesa en el mapa para elegir tus asientos.</p>
          )}

          <div className="ss-totals">
            <span>Subtotal</span><b>{money(subtotal)}</b>
            <span>Tarifa de servicio ({FEE_PCT}%)</span><b>{money(fees)}</b>
            <span className="is-total">Total</span><b className="is-total">{money(total)}</b>
          </div>

          {notice && <p className="ss-warning" role="status">{notice}</p>}
          {otherCart && (
            <p className="ss-warning">Tienes boletos de otra función en el carrito. Si eliges aquí, se reemplazan.</p>
          )}
          {unpriced && <p className="ss-warning">Esta zona todavía no está a la venta.</p>}

          <button type="button" className="ss-pay" disabled={!canPay} onClick={goToPay}>
            Continuar al pago
          </button>
          {chosen.length > 0 && (
            <button type="button" className="ss-clear" onClick={() => setSelected({})}>
              Quitar todos
            </button>
          )}
        </aside>
      </div>

      <div className="ss-bar">
        <div>
          <small>{chosen.length} asiento(s)</small>
          <b>{money(total)}</b>
        </div>
        <button type="button" className="ss-pay" disabled={!canPay} onClick={goToPay}>
          Continuar
        </button>
      </div>
    </div>
  );
}
