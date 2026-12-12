import { z } from "zod";
import { customerSchema } from "./customer-contract.js";

const fields = customerSchema.shape;
export const customerMapVersionSchema = z.string().min(1).max(96);

export const customerMapPageInput = z.object({
  afterId: fields.customerId.nullable().default(null),
  limit: z.number().int().min(1).max(100).default(50),
  includeClosed: z.boolean().default(false),
  knownVersion: customerMapVersionSchema.optional().describe("첫 페이지에서 같은 조건으로 마지막까지 읽은 목록의 버전."),
  expectedVersion: customerMapVersionSchema.optional().describe("다음 페이지에서 첫 페이지가 반환한 버전."),
}).strict()
  .refine((input) => !input.knownVersion || !input.afterId, "knownVersion은 첫 페이지에서 사용하세요.")
  .refine((input) => !input.expectedVersion || Boolean(input.afterId), "expectedVersion은 다음 페이지에서 사용하세요.");

export type CustomerMapPageInput = z.infer<typeof customerMapPageInput>;

export const customerMapLocationSchema = z.object({
  customerId: fields.customerId,
  name: fields.name,
  status: fields.status,
  address: fields.deliveryAddress.nullable(),
  deliveryPoint: fields.deliveryPoint,
}).strict();
