// El carrito vive SOLO aquí: el menú, el mapa y la página del carrito leen lo mismo.
// Guarda una función a la vez (cada pago es de un solo evento).
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type CartItem = {
  zoneId: string; // "VIP" | "ORO" | "GENERAL"
  tableId: string;
  tableLabel?: string;
  seatIds: string[]; // vacío en admisión general
  seatLabels?: string[];
  unitPrice: number; // informativo: el servidor calcula el cobro
  quantity?: number; // admisión general
  ticketType?: string;
};

export type Cart = {
  eventId: string;
  sessionId?: string;
  sessionDate?: string;
  items: CartItem[];
  /** orden que se está pagando; al confirmarse se vacía el carrito */
  orderId?: string;
};

type CartState = {
  cart: Cart | null;
  setCart: (cart: Cart | null) => void;
  setItems: (change: (items: CartItem[]) => CartItem[]) => void;
  markOrder: (orderId: string) => void;
  clear: () => void;
};

export const itemQty = (it: CartItem) => it.seatIds?.length || Number(it.quantity) || 0;

export const cartCount = (cart: Cart | null) =>
  cart?.items.reduce((a, it) => a + itemQty(it), 0) ?? 0;

export const useCart = create<CartState>()(
  persist(
    (set) => ({
      cart: null,
      setCart: (cart) => set({ cart: cart && cart.items.length ? cart : null }),
      setItems: (change) =>
        set(({ cart }) => {
          if (!cart) return { cart };
          const items = change(cart.items).filter((it) => itemQty(it) > 0);
          return { cart: items.length ? { ...cart, items } : null };
        }),
      markOrder: (orderId) => set(({ cart }) => ({ cart: cart && { ...cart, orderId } })),
      clear: () => set({ cart: null }),
    }),
    { name: "NT_CART" }
  )
);

// mantener iguales las pestañas abiertas
window.addEventListener("storage", (e) => {
  if (e.key === "NT_CART") void useCart.persist.rehydrate();
});
