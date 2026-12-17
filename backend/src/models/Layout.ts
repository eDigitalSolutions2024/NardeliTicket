import { Schema, model, InferSchemaType } from "mongoose";

const TableSchema = new Schema(
  {
    id:    { type: String, required: true }, // "VIP-01" (se deriva de zona + etiqueta)
    zone:  { type: String, enum: ["VIP", "ORO"], required: true },
    label: { type: String, required: true }, // lo que se ve en el mapa y el boleto
    x:     { type: Number, required: true }, // centro de la mesa
    y:     { type: Number, required: true },
    seats: { type: Number, required: true, min: 1, max: 14 },
  },
  { _id: false }
);

const StageSchema = new Schema(
  {
    x: { type: Number, default: 0 }, // esquina superior izquierda
    y: { type: Number, default: 0 },
    w: { type: Number, default: 800, min: 50 },
    h: { type: Number, default: 120, min: 50 },
  },
  { _id: false }
);

const LayoutSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    // "sides": sillas a los lados de la mesa · "topbottom": sillas arriba y abajo
    seatStyle: { type: String, enum: ["sides", "topbottom"], default: "sides" },
    stage: { type: StageSchema, default: () => ({}) },
    tables: { type: [TableSchema], default: [] },
  },
  { timestamps: true }
);

export type LayoutDoc = InferSchemaType<typeof LayoutSchema>;
export const Layout = model<LayoutDoc>("Layout", LayoutSchema);
