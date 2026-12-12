import type { Firestore, Transaction } from "firebase-admin/firestore";
import { HttpsError, type CallableRequest } from "firebase-functions/v2/https";

import { z } from "zod";
import { requireGoogleIdentity } from "../admin/admin-authorization.js";
import { fieldRead } from "../shared/field-latency.js";
import { claimsMatchAuthz } from "../auth/login-service.js";
import { getAdminFirestore } from "../shared/firebase-admin.js";
import { observeRead } from "../shared/read-observation.js";

export interface CustomerActor {
  uid: string;
  employeeId: string;
  sessionVersion: number;
  permissionsVersion: number;
  isAdmin: boolean;
  roleScopes: string[];
}

export function customerEmployeeIsActive(data: Record<string, unknown> | undefined, actor: CustomerActor) {
  return data?.status === "active"
    && data.firebaseUid === actor.uid
    && data.employeeId === actor.employeeId
    && Array.isArray(data.roleScopes)
    && actor.roleScopes.length > 0 && actor.roleScopes.length <= 4
    && actor.isAdmin === actor.roleScopes.includes("admin")
    && data.roleScopes.length === actor.roleScopes.length
    && data.roleScopes.every((scope) => ["delivery", "sales", "viewer", "admin"].includes(scope) && actor.roleScopes.includes(scope));
}

const employeeIdSchema = z.string().min(1).max(128).refine((value) => !value.includes("/"));
const authorizationSchema = z.object({ employeeId: employeeIdSchema, active: z.boolean(),
  sessionVersion: z.number().int().positive(), permissionsVersion: z.number().int().positive() });
const employeeSchema = z.object({ employeeId: employeeIdSchema, firebaseUid: z.string().min(1),
  status: z.enum(["active", "disabled"]), sessionVersion: z.number().int().positive(),
  roleScopes: z.array(z.enum(["delivery", "sales", "viewer", "admin"])).min(1).max(4) });

export async function requireFieldActor(request: CallableRequest<unknown>): Promise<CustomerActor> {
  if (!request.auth) throw new HttpsError("unauthenticated", "로그인이 필요합니다.");
  // The claim supplies only a lookup key, never authority. Fetch canonical
  // membership together, then compare all session, role and identity bindings.
  // Do not cache this: callables repeat it after I/O and mutations additionally
  // revalidate inside their commit transaction.
  const employeeId = employeeIdSchema.safeParse(request.auth.token.employeeId);
  if (!employeeId.success) throw new HttpsError("failed-precondition", "현재 세션을 확인할 수 없습니다.");
  const db = getAdminFirestore();
  const uid = request.auth.uid;
  const [authorizationSnapshot, employeeSnapshot] = await fieldRead(() => db.getAll(
    db.doc(`authz/${uid}`), db.doc(`employees/${employeeId.data}`),
  ));
  if (!authorizationSnapshot?.exists) throw new HttpsError("failed-precondition", "현재 세션을 확인할 수 없습니다.");
  const authorization = authorizationSchema.safeParse(authorizationSnapshot.data());
  const employee = employeeSchema.safeParse(employeeSnapshot?.data());
  if (!authorization.success || !employee.success) throw new HttpsError("permission-denied", "활성 직원 계정을 확인할 수 없습니다.");
  const authz = { ...authorization.data, uid: request.auth.uid, roleScopes: employee.data.roleScopes };
  if (!claimsMatchAuthz(request.auth.token, authz)) throw new HttpsError("failed-precondition", "현재 세션을 확인할 수 없습니다.");
  const actor: CustomerActor = { uid: request.auth.uid, employeeId: authz.employeeId,
    sessionVersion: authz.sessionVersion, permissionsVersion: authz.permissionsVersion,
    roleScopes: [...authz.roleScopes], isAdmin: authz.roleScopes.includes("admin") };
  if (!customerEmployeeIsActive(employee.data, actor)) throw new HttpsError("permission-denied", "활성 직원 계정을 확인할 수 없습니다.");
  const provider = (request.auth.token.firebase as { sign_in_provider?: unknown } | undefined)?.sign_in_provider;
  if (actor.isAdmin && (request.auth.token.adminApproved !== true || provider !== "google.com")) {
    throw new HttpsError("permission-denied", "승인된 Google 관리자 계정이 필요합니다.");
  }
  return actor;
}

export async function requireCustomerActor(request: CallableRequest<unknown>): Promise<CustomerActor> {
  const actor = await requireFieldActor(request);
  // Customer administrators also require a verified Google email, even on reads.
  if (actor.isAdmin) requireGoogleIdentity(request);
  return actor;
}

export async function verifyCustomerTransactionActor(db: Firestore, transaction: Transaction, actor: CustomerActor) {
  const [authz, employee] = await observeRead("firestore", () => transaction.getAll(db.doc(`authz/${actor.uid}`), db.doc(`employees/${actor.employeeId}`)), (value) => value.length);
  const authorization = authz?.data();
  const employeeData = employee?.data();
  // Roles live on employees, not authz (see LoginRepository.getAuthz). Compare
  // that canonical role snapshot even if a faulty admin update missed a version
  // increment; authz supplies the active/session/permissions revocation state.
  if (!employeeData || !customerEmployeeIsActive(employeeData, actor)
    || authorization?.active !== true || authorization.employeeId !== actor.employeeId
    || authorization.sessionVersion !== actor.sessionVersion || authorization.permissionsVersion !== actor.permissionsVersion) {
    throw new HttpsError("permission-denied", "변경 권한이 만료되었습니다. 다시 로그인해주세요.");
  }
  return employeeData;
}
