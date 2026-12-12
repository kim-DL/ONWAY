import type { Firestore, Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { requireFieldActor, verifyCustomerTransactionActor, type CustomerActor } from "../customer/customer-authorization.js";

export type InventoryActor = CustomerActor;
export type InventoryAccess = "read" | "write" | "admin";

export function inventoryActorCanWrite(actor: InventoryActor): boolean {
  return actor.isAdmin || actor.roleScopes.some((role) => role === "delivery" || role === "sales");
}
export function assertInventoryAccess(actor: InventoryActor, access: InventoryAccess) {
  if ((access === "admin" && !actor.isAdmin) || (access === "write" && !inventoryActorCanWrite(actor))) {
    throw new HttpsError("permission-denied", access === "admin" ? "관리자만 처리할 수 있습니다." : "재고 변경 권한이 없습니다.");
  }
}
export async function requireInventoryActor(request: CallableRequest<unknown>, access: InventoryAccess = "read"): Promise<InventoryActor> {
  const actor = await requireFieldActor(request);
  assertInventoryAccess(actor, access);
  return actor;
}
export async function verifyInventoryTransactionActor(db: Firestore, transaction: Transaction, actor: InventoryActor, access: InventoryAccess = "write") {
  const employee = await verifyCustomerTransactionActor(db, transaction, actor);
  assertInventoryAccess(actor, access);
  return employee;
}
