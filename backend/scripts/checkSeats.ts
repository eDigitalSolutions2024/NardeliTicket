// Revisa que ningún asiento pagado esté libre o vendido dos veces.
//   npm run check:seats            solo informa
//   npm run check:seats -- --fix   vuelve a marcar como vendidos los que falten
import "dotenv/config";
import mongoose from "mongoose";
import Order from "../src/models/Order";
import { checkSoldSeats } from "../src/utils/soldSeats";

async function main() {
  const fix = process.argv.includes("--fix");
  await mongoose.connect(process.env.MONGO_URI || "mongodb://localhost:27017/nardeli_ticket");

  const orders = await Order.find({ status: "paid" }).sort({ paidAt: 1, createdAt: 1 }).lean();
  const owners = new Map<string, string>();
  let missing = 0;
  let duplicated = 0;

  for (const order of orders as any[]) {
    for (const item of order.items || []) {
      for (const seatId of item.seatIds || []) {
        const key = `${order.eventId}|${order.sessionId ?? order.sessionDate?.toISOString()}|${item.tableId}|${seatId}`;
        const first = owners.get(key);
        if (first && first !== String(order._id)) {
          duplicated++;
          console.log(`🚨 VENDIDO DOS VECES ${item.tableId} ${seatId}: órdenes ${first} y ${order._id}`);
        } else owners.set(key, String(order._id));
      }
    }
    const check = await checkSoldSeats(order, fix);
    if (check.missing.length) {
      missing += check.missing.length;
      console.log(`Orden ${order._id}: ${fix ? "recuperados" : "SIN bloquear"} -> ${check.missing.join(", ")}`);
    }
    if (check.conflicts.length) console.log(`Orden ${order._id}: revisar -> ${check.conflicts.join(", ")}`);
  }

  console.log(`\nÓrdenes pagadas: ${orders.length} · asientos sin bloquear: ${missing} · vendidos dos veces: ${duplicated}`);
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect();
  process.exit(1);
});
