import { Schema, model, InferSchemaType } from "mongoose";

const SessionSchema = new Schema(
  {
    date: { type: Date, required: true },
  },
  { _id: true }
);

const PricingSchema = new Schema(
  {
    vip: { type: Number, min: 0, default: 0 },  // precio en MXN
    oro: { type: Number, min: 0, default: 0 },
  },
  { _id: false }
);

const PricingCentsSchema = new Schema(
  {
    vip: { type: Number, min: 0, default: 0 },
    oro: { type: Number, min: 0, default: 0 },
  },
  { _id: false }
);

// Configuración para eventos de ADMISIÓN GENERAL (sin layout de asientos)
const GeneralAdmissionSchema = new Schema(
  {
    price:      { type: Number, min: 0, default: 0 }, // precio del boleto en MXN
    priceCents: { type: Number, min: 0, default: 0 },
    // capacity = null  => cupo ilimitado
    // capacity = número => cupo máximo de boletos a vender
    capacity:   { type: Number, min: 0, default: null },
  },
  { _id: false }
);

const EventSchema = new Schema(
  {
    title:    { type: String, required: true, index: "text" },
    venue:    { type: String, required: true },
    city:     { type: String, required: true },
    imageUrl: { type: String, required: true },
    category: { type: String, enum: ["Conciertos","Teatro","Deportes","Familiares","Especiales"] },
    // "seated"  => venta con layout de mesas/asientos (comportamiento original)
    // "general" => venta solo por cantidad de boletos (admisión general)
    admissionType: { type: String, enum: ["seated", "general"], default: "seated" },
    generalAdmission: {
      type: GeneralAdmissionSchema,
      default: () => ({ price: 0, priceCents: 0, capacity: null }),
    },
    sessions: { type: [SessionSchema], default: [] },
    status:   { type: String, enum: ["draft","published"], default: "draft" },
    featured: { type: Boolean, default: false },
    pricing: { type: PricingSchema, default: () => ({ vip: 0, oro: 0 }) },
    pricingCents: { type: PricingCentsSchema, default: () => ({ vip: 0, oro: 0}) },
    layoutVersion: { type: Number, default: 1 },
    // null => salón original (plano fijo del frontend)
    layoutId: { type: String, default: null },
    disabledTables: {
      type: [String],
      default: [],
    },
    disabledSeats: {
      type: [String],
      default: [],
    },
  },
  { timestamps: true }
);

export type EventDoc = InferSchemaType<typeof EventSchema>;
export const Event = model<EventDoc>("Event", EventSchema);
