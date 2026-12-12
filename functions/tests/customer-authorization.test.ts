import type { CallableRequest } from "firebase-functions/v2/https";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ getAll: vi.fn(), employeeData: vi.fn(), authzData: vi.fn() }));
vi.mock("../src/shared/firebase-admin.js", () => ({ getAdminFirestore: () => ({
  doc: (path: string) => path, getAll: fixture.getAll,
}) }));

import { requireCustomerActor } from "../src/customer/customer-authorization.js";

const authorization = { uid: "uid-staff", employeeId: "EMP-STAFF", active: true, sessionVersion: 2, permissionsVersion: 3, roleScopes: ["delivery"] };
const employee = { employeeId: "EMP-STAFF", firebaseUid: "uid-staff", status: "active", sessionVersion: 2, roleScopes: ["delivery"] };
function request(claims: Record<string, unknown> = {}, data: unknown = {}) {
  return { auth: { uid: "uid-staff", token: { ...authorization, ...claims } }, data } as unknown as CallableRequest<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  fixture.authzData.mockReturnValue({ ...authorization });
  fixture.getAll.mockImplementation(async () => [
    { exists: Boolean(fixture.authzData()), data: fixture.authzData }, { exists: true, data: fixture.employeeData },
  ]);
  fixture.employeeData.mockReturnValue({ ...employee });
});

describe("customer employee capability", () => {
  it.each(["delivery", "sales", "viewer"])("accepts active %s staff without granting administrator access", async (role) => {
    fixture.employeeData.mockReturnValue({ ...employee, roleScopes: [role] });
    expect(await requireCustomerActor(request({ roleScopes: [role] }))).toEqual({
      uid: "uid-staff", employeeId: "EMP-STAFF", sessionVersion: 2, permissionsVersion: 3, roleScopes: [role], isAdmin: false,
    });
  });
  it("retains verified Google admin enforcement for admin-role accounts", async () => {
    fixture.employeeData.mockReturnValue({ ...employee, roleScopes: ["admin"] });
    const claims = { roleScopes: ["admin"], adminApproved: true, email: "admin@example.invalid",
      email_verified: true, firebase: { sign_in_provider: "google.com" } };
    await expect(requireCustomerActor(request(claims))).resolves.toMatchObject({ isAdmin: true });
    for (const change of [{ email_verified: false }, { email: "" }, { adminApproved: false }, { firebase: { sign_in_provider: "custom" } }]) {
      await expect(requireCustomerActor(request({ ...claims, ...change }))).rejects.toMatchObject({ code: "permission-denied" });
    }
    await expect(requireCustomerActor(request({ roleScopes: ["admin"] }))).rejects.toMatchObject({ code: "permission-denied" });
  });
  it("rejects anonymous and unregistered identities", async () => {
    await expect(requireCustomerActor({ data: {} } as CallableRequest<unknown>)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(fixture.getAll).not.toHaveBeenCalled();
    fixture.authzData.mockReturnValue(null);
    await expect(requireCustomerActor(request())).rejects.toMatchObject({ code: "failed-precondition" });
  });
  it.each([{ employeeId: "EMP-OTHER" }, { sessionVersion: 1 }, { permissionsVersion: 2 }, { roleScopes: ["admin"] }, { uid: "another-uid" }])
    ("rejects stale or forged claims: %j", async (claims) => {
      await expect(requireCustomerActor(request(claims))).rejects.toMatchObject({ code: "failed-precondition" });
    });
  it.each([undefined, { ...employee, status: "disabled" }, { ...employee, firebaseUid: "another" }, { ...employee, employeeId: "other" }, { ...employee, roleScopes: [] }])
    ("checks active employee binding in the same read: %j", async (current) => {
      fixture.employeeData.mockReturnValue(current);
      await expect(requireCustomerActor(request())).rejects.toMatchObject({ code: "permission-denied" });
    });
  it("loads both documents in one request and rechecks role changes before returning data", async () => {
    await requireCustomerActor(request());
    expect(fixture.getAll.mock.calls).toEqual([["authz/uid-staff", "employees/EMP-STAFF"]]);
    fixture.employeeData.mockReturnValue({ ...employee, roleScopes: ["sales"] });
    await expect(requireCustomerActor(request())).rejects.toMatchObject({ code: "failed-precondition" });
    expect(fixture.getAll).toHaveBeenCalledTimes(2);
  });
  it("derives audit identity from server membership instead of fields in the request body", async () => {
    expect(await requireCustomerActor(request({}, { actorEmployeeId: "EMP-ADMIN", actorUid: "admin", isAdmin: true })))
      .toMatchObject({ employeeId: "EMP-STAFF", uid: "uid-staff", isAdmin: false });
  });
});
