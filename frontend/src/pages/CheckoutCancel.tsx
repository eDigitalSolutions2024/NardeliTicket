// Regreso desde Stripe sin pagar.
import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import "../CSS/Cart.css";

export default function CheckoutCancel() {
  const [params] = useSearchParams();
  const orderId = params.get("order");

  // libera de inmediato los asientos que quedaron apartados
  useEffect(() => {
    if (orderId) api.post(`/checkout/orders/${orderId}/cancel`).catch(() => {});
  }, [orderId]);

  return (
    <div className="cart">
      <div className="cart-backdrop" aria-hidden />
      <h1 className="cart__title">No se realizó el pago</h1>
      <p className="cart__empty">
        No se hizo ningún cargo. Tus boletos siguen en el carrito por si quieres intentarlo otra vez.
      </p>
      <Link to="/cart" className="cart__empty-link">Volver al carrito →</Link>
    </div>
  );
}
