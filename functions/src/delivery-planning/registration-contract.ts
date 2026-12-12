import { z } from "zod";
import { photoBatchRowSchema, photoBatchDecisionSchema, photoExtractionSchema } from "./photo-batch-contract.js";

export const registrationOwnerSchema = z.object({ employeeId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), displayName: z.string().min(1).max(120) }).strict();
export type RegistrationOwner = z.infer<typeof registrationOwnerSchema>;
export const registrationSourceSchema = z.object({ sourceId: z.string().regex(/^source-\d+$/), contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  extraction: photoExtractionSchema }).strict();
export type RegistrationSource = z.infer<typeof registrationSourceSchema>;
export const registrationRowSchema = photoBatchRowSchema.omit({ status: true }).extend({
  sourceId: registrationSourceSchema.shape.sourceId, kind: photoExtractionSchema.shape.kind,
  status: z.enum(["matched", "review", "registered", "skipped"]), needsDateConfirmation: z.boolean(),
});
export type RegistrationRow = z.infer<typeof registrationRowSchema>;
export const preparedRegistrationSchema = z.object({ sources: z.array(registrationSourceSchema).max(20),
  rows: z.array(registrationRowSchema).max(1200), basisHash: z.string(),
  customers: z.array(z.object({ customerId: z.string(), name: z.string(), address: z.string() }).strict()).max(5000),
}).strict();
export type PreparedRegistration = z.infer<typeof preparedRegistrationSchema>;
export const registrationDecisionSchema = photoBatchDecisionSchema;
export type RegistrationDecision = z.infer<typeof registrationDecisionSchema>;
