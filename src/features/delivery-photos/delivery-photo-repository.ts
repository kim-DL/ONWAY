"use client";

import "client-only";

import { httpsCallable } from "firebase/functions";
import { z } from "zod";

import {
  deliveryPhotoDayResultSchema,
  deliveryPhotoRouteSchema,
  deliveryPhotoTodayResultSchema, unchangedPhotoDaySchema,
  getDeliveryPhotoDayInputSchema,
  getDeliveryPhotoRouteInputSchema,
  saveDeliveryPhotoDayInputSchema,
  saveDeliveryPhotoRouteInputSchema,
} from "@/domain/delivery-photo";
import { getFirebaseClientServices } from "@/lib/firebase/client";

type SaveInput = z.input<typeof saveDeliveryPhotoRouteInputSchema>;
export type DeliveryPhotoRouteResult = z.infer<typeof deliveryPhotoRouteSchema> | null;
export type DeliveryPhotoDayResult = z.infer<typeof deliveryPhotoDayResultSchema>;
export type DeliveryPhotoTodayResult = z.infer<typeof deliveryPhotoTodayResultSchema>;

async function call<Input, Output>(name: string, input: Input, schema: z.ZodType<Output>): Promise<Output> {
  const services = getFirebaseClientServices();
  const uid = services?.auth.currentUser?.uid;
  if (!services || !uid) throw Object.assign(new Error("Delivery photo authentication required."), { code: "unauthenticated" });
  const response = await httpsCallable<Input, unknown>(services.functions, name)(input);
  if (services.auth.currentUser?.uid !== uid) throw Object.assign(new Error("Delivery photo session changed."), { code: "unauthenticated" });
  return schema.parse(response.data);
}

export function deliveryPhotoErrorKind(error: unknown): "auth" | "conflict" | "temporary" {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  if (["permission-denied", "unauthenticated", "failed-precondition"].some((suffix) => code.endsWith(suffix))) return "auth";
  if (code.endsWith("aborted")) return "conflict";
  return "temporary";
}

export const deliveryPhotoRepository = {
  getRoute: () => call("getDeliveryPhotoRoute", getDeliveryPhotoRouteInputSchema.parse({}), deliveryPhotoRouteSchema.nullable()),
  getDay: () => call("getDeliveryPhotoDay", getDeliveryPhotoDayInputSchema.parse({}), deliveryPhotoDayResultSchema),
  async listToday(cached?: DeliveryPhotoTodayResult | null) {
    const knownVersion = cached?.photos.some(photo => Date.parse(photo.expiresAt) <= Date.now()) ? undefined : cached?.version;
    const input = { scope: "today", ...(cached !== undefined && { checkVersion: true, ...(knownVersion && { knownVersion }) }) };
    const result = await call("listDeliveryPhotos", input, deliveryPhotoTodayResultSchema.or(unchangedPhotoDaySchema));
    if (result.scope === "today") return result;
    if (cached?.version === result.version && cached.deliveryDateKey === result.deliveryDateKey) return cached;
    throw new Error("Unexpected photo day version");
  },
  saveRoute: (input: SaveInput) => call("saveDeliveryPhotoRoute", saveDeliveryPhotoRouteInputSchema.parse(input), deliveryPhotoRouteSchema),
  saveDay: (input: SaveInput) => call("saveDeliveryPhotoDay", saveDeliveryPhotoDayInputSchema.parse(input), deliveryPhotoDayResultSchema),
};
