import { api } from "./client";
import type { LayoutDef } from "../layout/layoutModel";

const mapLayout = (d: any): LayoutDef => ({
  id: String(d._id ?? d.id),
  name: d.name,
  seatStyle: d.seatStyle === "topbottom" ? "topbottom" : "sides",
  stage: d.stage,
  tables: d.tables ?? [],
});

export async function fetchLayouts(): Promise<LayoutDef[]> {
  const { data } = await api.get("/layouts");
  return (data as any[]).map(mapLayout);
}

export async function fetchLayout(id: string): Promise<LayoutDef> {
  const { data } = await api.get(`/layouts/${id}`);
  return mapLayout(data);
}

export async function saveLayout(layout: LayoutDef): Promise<LayoutDef> {
  const { data } = layout.id
    ? await api.put(`/layouts/${layout.id}`, layout)
    : await api.post("/layouts", layout);
  return mapLayout(data);
}

export async function deleteLayout(id: string): Promise<void> {
  await api.delete(`/layouts/${id}`);
}
