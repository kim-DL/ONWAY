import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { inventoryLocationMap, type InventoryContext, type InventoryProduct } from "@/domain/inventory";
import { clearInventoryWorkspaceSnapshot, getInventoryWorkspaceSession, subscribeInventoryCatalog, updateInventoryWorkspaceUi } from "./inventory-workspace-snapshot";
import { reportInventoryAccessFailure } from "./inventory-access-boundary";
import { SearchField } from "@/components/ui/search-field";

const harness = vi.hoisted(() => ({ states: [] as unknown[], refs: [] as Array<{ current: unknown }>, effects: [] as Array<() => void | (() => void)>, stateCursor: 0, refCursor: 0, online: true, context: vi.fn(), list: vi.fn() }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(),
  useState: (initial: unknown) => { const index = harness.stateCursor++; if (!(index in harness.states)) harness.states[index] = typeof initial === "function" ? initial() : initial; return [harness.states[index], (next: unknown) => { harness.states[index] = typeof next === "function" ? next(harness.states[index]) : next; }]; },
  useRef: (initial: unknown) => { const index = harness.refCursor++; return harness.refs[index] ?? (harness.refs[index] = { current: initial }); },
  useEffect: (effect: () => void | (() => void)) => harness.effects.push(effect),
  useLayoutEffect: (effect: () => void | (() => void)) => harness.effects.push(effect),
  useMemo: (factory: () => unknown) => factory(), useCallback: (callback: unknown) => callback,
}));
vi.mock("client-only", () => ({}));
vi.mock("./use-inventory-connection", () => ({ useInventoryConnection: () => harness.online, INVENTORY_OFFLINE_DRAFT_MESSAGE: "입력은 유지되며 연결된 뒤 다시 저장해주세요." }));
vi.mock("./inventory-repository", () => ({ inventoryRepository: { context: harness.context, list: harness.list }, inventoryErrorMessage: () => "최신 정보 확인이 필요해요." }));
import { InventoryCard } from "./inventory-card";
import { InventoryListChunks } from "./inventory-list-chunks";
import { InventoryWorkspace } from "./inventory-workspace";
import { InventoryRegistrationActions } from "./inventory-registration-actions";
vi.mock("@/features/app-shell/initial-workspace-timing", () => ({ useInitialWorkspaceStartedAt: () => undefined }));

const context: InventoryContext = { today: "2026-09-13", canWrite: true, canAdmin: false, cycle: { cycleId: "week-2026-09-07", startDate: "2026-09-07", nextDate: "2026-09-14", weekday: 1 }, settings: { weekday: 1, urgentDays: 7, revision: 0, pendingWeekday: null, effectiveDate: null, pendingCycleStartDate: null, updatedAt: null, updatedBy: null } };
const session = { uid: "employee-1", displayName: "가상 직원", claims: { roleScopes: ["delivery"], sessionVersion: 1, permissionsVersion: 1 } } as AuthenticatedSession;
const windowEvents = new Map<string, () => void>();
const documentEvents = new Map<string, () => void>();
type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, predicate: (type: unknown, props: Props) => boolean): Props | null {
  if (Array.isArray(node)) { for (const item of node) { const found = find(item, predicate); if (found) return found; } return null; }
  if (!isValidElement<Props>(node)) return null;
  return predicate(node.type, node.props) ? node.props : find(node.props.children, predicate);
}
function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  return isValidElement<Props>(node) ? textContent(node.props.children) : "";
}
function render(admin = false, activeSession = session) { harness.stateCursor = 0; harness.refCursor = 0; harness.effects = []; return InventoryWorkspace({ session: activeSession, admin }); }
function resetMountedInstance() { harness.states = []; harness.refs = []; harness.effects = []; }
async function settle() { for (let index = 0; index < 12; index += 1) await Promise.resolve(); }
const hasEditor = (tree: ReactNode) => find(tree, (type) => typeof type === "function" && type.name === "InventoryProductEditor") !== null;
const catalog = () => getInventoryWorkspaceSession("employee-1:1:1").snapshot.catalog;
const isLoading = () => find(render(), (type, props) => typeof type === "function" && type.name === "LoadingStatus" && props.label === "재고 불러오는 중") !== null;
const searchField = () => find(render(), (type, props) => type === SearchField && props.label === "품목 검색")!;
const card = (productId: string) => find(render(), (type, props) => type === InventoryCard && (props.product as InventoryProduct).productId === productId);
const countToggle = () => find(render(), (_type, props) => props.role === "switch" && props["aria-label"] === "재고조사 모드");
const progress = () => find(render(), type => type === "progress");
function press(label: string) {
  const button = find(render(), (type, props) => type === "button" && textContent(props.children) === label);
  expect(button, label).not.toBeNull();
  (button!.onClick as () => void)();
}
function expectNoPrivateSurfaces() {
  const tree = render();
  expect(catalog()).toBeNull();
  expect(tree.props["data-write-actions"]).toBeUndefined();
  expect(find(tree, (type) => type === InventoryCard || typeof type === "function" && ["InventoryDetail", "InventoryProductEditor", "InventorySettingsForm"].includes(type.name))).toBeNull();
}

beforeEach(() => {
  clearInventoryWorkspaceSnapshot();
  harness.states = []; harness.refs = []; harness.effects = []; harness.online = true; windowEvents.clear(); documentEvents.clear();
  harness.context.mockReset().mockResolvedValue(context); harness.list.mockReset().mockResolvedValue([]);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener: (name: string, callback: () => void) => documentEvents.set(name, callback), removeEventListener: (name: string) => documentEvents.delete(name) });
  vi.stubGlobal("window", { addEventListener: (name: string, callback: () => void) => windowEvents.set(name, callback), removeEventListener: (name: string) => windowEvents.delete(name) });
});
afterEach(() => { clearInventoryWorkspaceSnapshot(); vi.unstubAllGlobals(); vi.useRealTimers(); });
function chooseManualRegistration() {
  const actions = find(render(), type => type === InventoryRegistrationActions)!;
  (actions.onChoose as (mode: true) => void)(true);
}
async function openEditor() {
  render(); const cleanup = harness.effects[0]!() as () => void; await settle();
  chooseManualRegistration(); expect(hasEditor(render())).toBe(true);
  return cleanup;
}
describe("inventory in-memory draft lifecycle", () => {
  it.each([
    { code: "functions/permission-denied" },
    { code: "functions/unauthenticated" },
    { code: "appCheck/token-error" },
    { code: "functions/failed-precondition", message: "현재 세션을 확인할 수 없습니다." },
  ])("clears all inventory surfaces on a nested request access failure: $code", async (cause) => {
    const cleanup = await openEditor();
    const product = { productId: "private-product", name: "private query", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "freezer1", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    (editor.onSaved as (product: InventoryProduct) => void)(product);
    expect(find(render(), (type) => typeof type === "function" && type.name === "InventoryDetail")).not.toBeNull();
    (find(render(), (type, props) => type === "button" && textContent(props.children) === "냉동1")!.onClick as () => void)();
    (searchField().onChange as (value: string) => void)("private query");
    chooseManualRegistration();
    reportInventoryAccessFailure(cause, session.uid);
    expect(hasEditor(render())).toBe(false);
    expectNoPrivateSurfaces();
    expect(searchField().value).toBe("");
    expect(find(render(), (type, props) => type === "button" && textContent(props.children) === "전체")?.["aria-pressed"]).toBe(true);
    windowEvents.get("focus")!(); await settle(); expect(harness.list).toHaveBeenCalledOnce();
    cleanup();
  });

  it("keeps a draft for business validation errors and errors belonging to another account", async () => {
    const cleanup = await openEditor();
    reportInventoryAccessFailure({ code: "functions/failed-precondition", message: "현재 실사 기간을 확인해주세요." }, session.uid);
    expect(hasEditor(render())).toBe(true);
    reportInventoryAccessFailure({ code: "functions/permission-denied" }, "another-account");
    expect(hasEditor(render())).toBe(true); cleanup();
  });

  it("does not republish an in-flight catalog after a nested request loses access", async () => {
    let finish!: (products: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce(() => new Promise<InventoryProduct[]>((resolve) => { finish = resolve; }));
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    reportInventoryAccessFailure({ code: "functions/permission-denied" }, session.uid);
    finish([{ productId: "late-private", name: "권한 폐기 뒤 늦은 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct]); await settle();
    expectNoPrivateSurfaces();
    cleanup();
  });

  it("passes backend admin capability to the new-product manufacturer field", async () => {
    harness.context.mockResolvedValue({ ...context, canAdmin: true });
    const cleanup = await openEditor();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    expect(editor.canManageManufacturers).toBe(true);
    cleanup();
  });

  it("publishes the first page before the full cold catalog completes and carries progress across re-entry", async () => {
    const first = { productId: "first-page", name: "첫 페이지 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const second = { ...first, productId: "second-page", name: "다음 페이지 품목" };
    let push!: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void;
    let finish!: () => void;
    harness.list.mockImplementation((onProgress?: typeof push) => new Promise<InventoryProduct[]>((resolve) => {
      push = onProgress!;
      push([first], { pageCount: 1, complete: false });
      finish = () => { push([first, second], { pageCount: 2, complete: true }); resolve([first, second]); };
    }));

    render(); expect(isLoading()).toBe(true);
    const firstCleanup = harness.effects[0]!() as () => void; await settle();
    expect(catalog()).toMatchObject({ products: [first], complete: false });
    expect(card(first.productId)?.product).toEqual(first);
    expect(isLoading()).toBe(false);
    firstCleanup();

    resetMountedInstance();
    render();
    expect(catalog()).toMatchObject({ products: [first], complete: false });
    expect(card(first.productId)?.product).toEqual(first);
    expect(isLoading()).toBe(false);
    const secondCleanup = harness.effects[0]!() as () => void; await settle();
    expect(harness.list).toHaveBeenCalledOnce();
    finish(); await settle();
    expect(catalog()).toMatchObject({ products: [first, second], complete: true });
    expect(card(second.productId)?.product).toEqual(second);
    expect(isLoading()).toBe(false);
    secondCleanup();
  });

  it("preserves committed edits, new products and deletions while later catalog pages are pending", async () => {
    const product = (productId: string, revision = 1): InventoryProduct => ({ productId, name: productId, unitLabel: "봉", status: "active", revision, stockRevision: revision,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct);
    const first = product("first"), second = product("second"), deleted = product("deleted");
    let finish!: (products: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress([first, deleted], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>((resolve) => { finish = resolve; });
    });
    const cleanup = await openEditor();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    const saved = product("first", 2), added = product("added");
    for (const write of [saved, added, { ...deleted, status: "deleted" as const, revision: 2 }]) {
      (editor.onSaved as (product: InventoryProduct) => void)(write);
    }
    finish([first, second, deleted]); await settle();
    expect(catalog()?.products).toEqual([saved, second, added]);
    expect(card(saved.productId)?.product).toEqual(saved);
    expect(card(added.productId)?.product).toEqual(added);
    expect(card(deleted.productId)).toBeNull();
    expect(harness.list).toHaveBeenCalledOnce(); cleanup();
  });

  it("joins the first catalog request when reopening before any page arrives", async () => {
    let finish!: (products: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce(() => new Promise<InventoryProduct[]>(resolve => { finish = resolve; }));
    render(); const firstCleanup = harness.effects[0]!() as () => void;
    await settle(); firstCleanup();
    resetMountedInstance();
    render(); const secondCleanup = harness.effects[0]!() as () => void;
    await settle(); finish([]); await settle(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(1);
    expect(harness.context).toHaveBeenCalledTimes(1);
    expect(catalog()).toMatchObject({ freshness: "fresh", complete: true });
    secondCleanup();
  });

  it.each([false, true])("queues one settings reread when joining a pending catalog load (reconnect: %s)", async (reconnect) => {
    const product = { productId: "old", name: "이전 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.context.mockResolvedValue({ ...context, canAdmin: true });
    let finish!: (products: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress([product], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>((resolve) => { finish = resolve; });
    });
    render(); const firstCleanup = harness.effects[0]!() as () => void; await settle();
    (find(render(), (_type, props) => props["aria-label"] === "재고 설정")!.onClick as () => void)();
    const settings = find(render(), (type) => typeof type === "function" && type.name === "InventorySettingsForm")!;
    (settings.onSaved as () => void)(); firstCleanup();
    render(); const secondCleanup = harness.effects[0]!() as () => void; await settle();
    expect(harness.list).toHaveBeenCalledOnce();
    if (reconnect) {
      Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
      Object.assign(navigator, { onLine: true }); windowEvents.get("online")!();
    }
    finish([product]); await settle(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(2);
    expect(harness.context).toHaveBeenCalledTimes(2);
    expect(catalog()?.products).toEqual([]); expect(card(product.productId)).toBeNull();
    expect(isLoading()).toBe(false); secondCleanup();
  });

  it("publishes each page once when the context is ready, including the final 1,000 products", async () => {
    const products = Array.from({ length: 1_000 }, (_, index) => ({ productId: String(index), status: "active" } as InventoryProduct));
    let finish!: () => void;
    harness.list.mockImplementationOnce((push: (rows: InventoryProduct[], state: { pageCount: number; complete: boolean }) => void) =>
      new Promise<InventoryProduct[]>(resolve => {
        finish = () => {
          for (let pageCount = 1; pageCount <= 10; pageCount++) {
            push(products.slice(0, pageCount * 100), { pageCount, complete: pageCount === 10 });
          }
          resolve(products);
        };
      }));
    render();
    const namespace = "employee-1:1:1";
    const publications: number[] = [];
    const unsubscribe = subscribeInventoryCatalog(namespace, snapshot => publications.push(snapshot.products.length));
    const reconcile = vi.spyOn(getInventoryWorkspaceSession(namespace).reconciler, "reconcile");
    const cleanup = harness.effects[0]!() as () => void;
    await settle();
    finish(); await settle();
    expect(publications).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1_000]);
    expect(reconcile).toHaveBeenCalledTimes(10);
    expect(catalog()?.freshness).toBe("fresh");
    cleanup(); unsubscribe(); reconcile.mockRestore();
  });

  it("locates a confirmed edit once in a 1,000 item catalog without another list read", async () => {
    let idReads = 0;
    const products = Array.from({ length: 1_000 }, (_, index) => ({
      get productId() { idReads++; return String(index); },
      name: String(index), status: "active", revision: 1, stockRevision: 1,
    } as InventoryProduct));
    harness.list.mockResolvedValueOnce(products);
    const cleanup = await openEditor();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    const saved = { ...products[999]!, revision: 2 };
    idReads = 0;
    (editor.onSaved as (product: InventoryProduct) => void)(saved);
    expect(idReads).toBeLessThanOrEqual(products.length);
    expect(catalog()?.products[999]).toBe(saved);
    expect(catalog()?.products[0]).toBe(products[0]);
    expect(products[999]?.revision).toBe(1);
    expect(harness.list).toHaveBeenCalledOnce();
    cleanup();
  });

  it("does not restore an old private response after the permission namespace changes", async () => {
    const product = (productId: string): InventoryProduct => ({ productId, name: productId, unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct);
    let finish!: (products: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce(() => new Promise<InventoryProduct[]>((resolve) => { finish = resolve; }));
    render(); const firstCleanup = harness.effects[0]!() as () => void; await settle(); firstCleanup();
    resetMountedInstance();
    const nextSession = { ...session, claims: { ...session.claims, permissionsVersion: 2 } };
    const nextProduct = product("new-permission"); harness.list.mockResolvedValueOnce([nextProduct]);
    render(false, nextSession); const secondCleanup = harness.effects[0]!() as () => void; await settle();
    finish([product("old-private")]); await settle();
    const tree = render(false, nextSession);
    expect(getInventoryWorkspaceSession("employee-1:1:2").snapshot.catalog?.products).toEqual([nextProduct]);
    expect(find(tree, (type, props) => type === InventoryCard && (props.product as InventoryProduct).productId === "old-private")).toBeNull();
    expect(find(tree, (type) => type === InventoryCard)?.product).toEqual(nextProduct);
    secondCleanup(); expect(windowEvents.size).toBe(0); expect(documentEvents.size).toBe(0);
  });

  it("keeps a published first page when a later page fails", async () => {
    const first = { productId: "first-page", name: "첫 페이지 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockImplementation(async (onProgress?: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress?.([first], { pageCount: 1, complete: false });
      throw new Error("page 2 unavailable");
    });

    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    expect(catalog()?.products).toEqual([first]);
    expect(card(first.productId)?.product).toEqual(first);
    expect(isLoading()).toBe(false);
    expect(find(render(), (_type, props) => props["data-freshness"] === "stale-error")).not.toBeNull();
    cleanup();
  });

  it("discards a published page when a later page reports an authorization failure", async () => {
    const first = { productId: "private-first-page", name: "권한 폐기 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockImplementation(async (onProgress?: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress?.([first], { pageCount: 1, complete: false });
      throw { code: "functions/permission-denied" };
    });

    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    expectNoPrivateSurfaces();
    expect(isLoading()).toBe(false);
    cleanup();
  });

  it.each(["context", "list"] as const)("ignores late sibling results after %s fails and a newer catalog starts", async (failedPart) => {
    const staleProduct = { productId: "same-product", name: "재검증 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(1),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const currentProduct = { ...staleProduct, revision: 2, stockRevision: 2, quantityByLocation: inventoryLocationMap(9) };
    const currentContext = { ...context, settings: { ...context.settings, urgentDays: 3, revision: 2 } };
    let completeLateSibling!: () => void;
    let completeCurrentList!: () => void;

    if (failedPart === "context") {
      harness.context.mockRejectedValueOnce(new Error("context unavailable"));
      harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) =>
        new Promise<InventoryProduct[]>((resolve) => {
          completeLateSibling = () => { onProgress([staleProduct], { pageCount: 1, complete: true }); resolve([staleProduct]); };
        }));
    } else {
      harness.context.mockImplementationOnce(() => new Promise<InventoryContext>((resolve) => { completeLateSibling = () => resolve(context); }));
      harness.list.mockImplementationOnce(async (onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
        onProgress([staleProduct], { pageCount: 1, complete: false });
        throw new Error("next page unavailable");
      });
    }
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();

    harness.context.mockResolvedValueOnce(currentContext);
    harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress([currentProduct], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>((resolve) => { completeCurrentList = () => resolve([currentProduct]); });
    });
    windowEvents.get("focus")!(); await settle();
    expect(card(currentProduct.productId)?.product).toEqual(currentProduct);
    completeLateSibling(); await settle();
    const productAfterLateSibling = card(currentProduct.productId)?.product;
    const contextAfterLateSibling = card(currentProduct.productId)?.context;
    completeCurrentList(); await settle(); cleanup();

    expect(productAfterLateSibling).toEqual(currentProduct);
    expect(contextAfterLateSibling).toEqual(currentContext);
  });

  it("keeps a newer catalog and its committed writes when an invalidated read settles after re-entry", async () => {
    const original = { productId: "overlapping-product", name: "재진입 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(1),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const reloaded = { ...original, revision: 2, stockRevision: 2, quantityByLocation: inventoryLocationMap(2) };
    const committed = { ...original, revision: 3, stockRevision: 3, quantityByLocation: inventoryLocationMap(9) };
    let finishOld!: () => void;
    let finishCurrent!: () => void;
    harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress([original], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>((resolve) => { finishOld = () => resolve([original]); });
    });
    render(); const firstCleanup = harness.effects[0]!() as () => void; await settle();
    harness.online = false; Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
    firstCleanup(); resetMountedInstance();

    harness.online = true; Object.assign(navigator, { onLine: true });
    harness.list.mockImplementationOnce((onProgress: (products: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      onProgress([reloaded], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>((resolve) => { finishCurrent = () => resolve([reloaded]); });
    });
    render(); const secondCleanup = harness.effects[0]!() as () => void; await settle();
    expect(card(original.productId)?.product).toEqual(reloaded);
    chooseManualRegistration();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    (editor.onSaved as (product: InventoryProduct) => void)(committed);
    finishOld(); await settle();
    expect(card(original.productId)?.product).toEqual(committed);
    finishCurrent(); await settle();
    const finalCatalog = catalog();
    const finalProduct = card(original.productId)?.product;
    secondCleanup();

    expect(finalCatalog?.freshness).toBe("fresh");
    expect(finalProduct).toEqual(committed);
    expect(harness.list).toHaveBeenCalledTimes(2);
  });

  it("shows a warm catalog immediately, skips reads inside TTL, then revalidates in background after TTL", async () => {
    const product = { productId: "warm-product", name: "복원 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    harness.list.mockResolvedValue([product]);
    render(); const coldCleanup = harness.effects[0]!() as () => void; await settle(); coldCleanup();

    resetMountedInstance();
    render();
    expect(catalog()?.products).toEqual([product]);
    expect(card(product.productId)?.product).toEqual(product);
    expect(isLoading()).toBe(false);
    const warmCleanup = harness.effects[0]!() as () => void; await settle();
    expect(harness.list).toHaveBeenCalledTimes(1);
    warmCleanup();

    now.mockReturnValue(161_000);
    resetMountedInstance();
    render();
    expect(catalog()?.products).toEqual([product]);
    expect(card(product.productId)?.product).toEqual(product);
    const staleCleanup = harness.effects[0]!() as () => void; await settle();
    expect(harness.list).toHaveBeenCalledTimes(2);
    staleCleanup(); now.mockRestore();
  });

  it("restores inventory list controls and a committed write on re-entry", async () => {
    const original = { productId: "saved-product", name: "기존 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "freezer1", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockResolvedValue([original]);
    const cleanup = await openEditor();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    const saved = { ...original, name: "최신 품목", revision: 2 };
    (editor.onSaved as (product: InventoryProduct) => void)(saved);
    updateInventoryWorkspaceUi("employee-1:1:1", { location: "freezer1", query: "최신", urgentOnly: true, showInactive: true, limit: 180, scrollTop: 700 });
    cleanup();

    resetMountedInstance();
    render();
    expect(catalog()?.products).toEqual([saved]);
    expect(searchField().value).toBe("최신");
    expect(find(render(), (type, props) => type === "button" && textContent(props.children) === "냉동1")?.["aria-pressed"]).toBe(true);
    for (const label of ["임박 상품만 보기", "비활성 품목 보기"]) {
      const option = find(render(), (type, props) => type === "label" && textContent(props.children).includes(label))!;
      expect(find(option.children, (type) => type === "input")?.checked).toBe(true);
    }
  });
  it("restores the saved page size before a warm screen starts any effects", async () => {
    const products = Array.from({ length: 181 }, (_, index) => ({ productId: `restored-${index}`, name: `품목 ${index}`, unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct));
    harness.list.mockResolvedValue(products);
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    updateInventoryWorkspaceUi("employee-1:1:1", { limit: 180 }); cleanup();
    resetMountedInstance();
    const tree = render();
    expect(find(tree, (type) => type === InventoryListChunks)?.children).toHaveLength(180);
    expect(find(tree, (_type, props) => props.children === "품목 더 보기")).not.toBeNull();
    expect(harness.list).toHaveBeenCalledOnce();
  });
  it("switches on at the verified KST cycle start and off the next day without rereading products", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-13T14:59:59Z"));
    const product = { productId: "calendar-kept", name: "날짜 갱신 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockResolvedValue([product]);
    const catalogCleanup = await openEditor();
    expect(countToggle()?.checked).toBe(false);
    const nextContext = { ...context, today: "2026-09-14", cycle: { ...context.cycle, cycleId: "week-2026-09-14", startDate: "2026-09-14", nextDate: "2026-09-21" } };
    harness.context.mockResolvedValue(nextContext);
    const calendarCleanup = harness.effects[1]!() as () => void;
    await vi.advanceTimersByTimeAsync(1_250);
    expect(catalog()).toMatchObject({ context: nextContext, products: [product], observedDate: "2026-09-14" });
    expect(card(product.productId)?.context).toEqual(nextContext);
    expect(countToggle()?.checked).toBe(true);
    expect(card(product.productId)?.countMode).toBe(true);
    press("미확인만 보기");
    expect(find(render(), (_type, props) => props.role === "status" && props.children === "유통기한과 이번 주 실사 기준을 갱신했어요.")).not.toBeNull();
    expect(harness.list).toHaveBeenCalledOnce(); expect(harness.context).toHaveBeenCalledTimes(2);
    harness.context.mockResolvedValue({ ...nextContext, today: "2026-09-15" });
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(countToggle()?.checked).toBe(false);
    (countToggle()!.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    press("미확인만 보기");
    expect(harness.list).toHaveBeenCalledOnce();
    calendarCleanup(); catalogCleanup(); expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves a writer's explicit off and on across same-day warm re-entry without any extra reads", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T01:00:00Z"));
    let stored: string | null = null;
    Object.assign(window, { sessionStorage: { getItem: () => stored, setItem: (_key: string, value: string) => { stored = value; } } });
    harness.context.mockResolvedValue({ ...context, today: context.cycle.startDate });
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    expect(countToggle()?.checked).toBe(true);
    expect(stored).toBeNull();
    cleanup();
    for (const checked of [false, true]) {
      (countToggle()!.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked } });
      resetMountedInstance();
      expect(countToggle()?.checked).toBe(checked);
      const unmount = harness.effects[0]!() as () => void; await settle();
      expect(countToggle()?.checked).toBe(checked);
      unmount();
    }
    expect(harness.context).toHaveBeenCalledOnce();
    expect(harness.list).toHaveBeenCalledOnce();
  });

  it("does not infer a new period from the weekday during a pending schedule change", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-14T01:00:00Z"));
    harness.context.mockResolvedValue({ ...context, today: "2026-09-14", cycle: { ...context.cycle, nextDate: "2026-09-16" },
      settings: { ...context.settings, pendingWeekday: 3, effectiveDate: "2026-09-16", pendingCycleStartDate: context.cycle.startDate } });
    const cleanup = await openEditor();
    expect(countToggle()?.checked).toBe(false);
    cleanup();
  });

  it("never enables scheduled counting for read-only staff", async () => {
    harness.context.mockResolvedValue({ ...context, today: context.cycle.startDate, canWrite: false });
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    expect(countToggle()).toBeNull();
    expect(textContent(render())).not.toContain("재고조사 ON");
    cleanup();
  });

  it.each(["pending", "changed", "done"])("opens the remaining %s location only from all locations during counting", async (state) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T01:00:00Z"));
    harness.context.mockResolvedValue({ ...context, today: context.cycle.startDate });
    const count = { cycleId: context.cycle.cycleId, checkedAt: "2026-09-07T00:00:00Z", checkedBy: "employee-1", stockRevision: 1, changed: false, stockChangedSinceCount: false };
    const product = { productId: "multiple-storage", name: "여러 장소 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 1, freezer1: 5 },
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: { ...inventoryLocationMap(null), refrigerated: count,
        freezer1: state === "pending" ? null : { ...count, stockChangedSinceCount: state === "changed" } } } as InventoryProduct;
    harness.list.mockResolvedValue([product]);
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    const open = () => {
      (card(product.productId)!.onOpen as (item: InventoryProduct) => void)(product);
      return find(render(), type => typeof type === "function" && type.name === "InventoryDetail")?.initialLocation;
    };
    const select = (tab: string) => (find(render(), (type, props) => type === "button" && textContent(props.children) === tab)!.onClick as () => void)();
    expect(open()).toBe(state === "done" ? "refrigerated" : "freezer1");
    select("냉장");
    expect(open()).toBe("refrigerated");
    select("전체");
    (countToggle()!.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: false } });
    expect(open()).toBe("refrigerated");
    cleanup();
  });

  it("suspends scheduled counting when offline and on re-entry with yesterday's cached calendar", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T14:59:59Z"));
    harness.context.mockResolvedValue({ ...context, today: context.cycle.startDate });
    const cleanup = await openEditor();
    expect(countToggle()?.checked).toBe(true);
    harness.online = false;
    expect(countToggle()).toMatchObject({ checked: false, disabled: true });
    harness.online = true;
    cleanup(); resetMountedInstance();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(countToggle()).toMatchObject({ checked: false, disabled: true });
    harness.context.mockRejectedValueOnce({ code: "functions/unavailable" });
    const stopCalendar = harness.effects[1]!() as () => void; await settle();
    expect(countToggle()).toMatchObject({ checked: false, disabled: true });
    stopCalendar();
  });

  it("filters unfinished stock in the selected location while preserving search, progress and an exit from zero results", async () => {
    const count = { cycleId: context.cycle.cycleId, checkedAt: "2026-09-07T00:00:00Z", checkedBy: "employee-1", stockRevision: 1, changed: false, stockChangedSinceCount: false };
    const product = { productId: "waiting", name: "간장", unitLabel: "병", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 1, freezer1: 5 },
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: { ...inventoryLocationMap(null), freezer1: count } } as InventoryProduct;
    harness.list.mockResolvedValue([product,
      { ...product, productId: "changed", name: "간장 소스", lastCountByLocation: { ...product.lastCountByLocation, freezer1: { ...count, stockChangedSinceCount: true } } },
      { ...product, productId: "new", name: "간장 신상품", createdAt: "2026-09-10T00:00:00Z", lastCountByLocation: inventoryLocationMap(null) },
      { ...product, productId: "other", name: "소금", lastCountByLocation: inventoryLocationMap(null) },
    ]);
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    const toggle = (checked: boolean) => (countToggle()!.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked } });
    const search = (value: string) => (searchField().onChange as (value: string) => void)(value);
    toggle(true); press("냉동1"); search("간장");
    expect(progress()).toMatchObject({ value: 1, max: 3 });
    press("미확인만 보기");
    expect(progress()).toMatchObject({ value: 1, max: 3 });
    expect(card("waiting")).toBeNull();
    expect(card("changed")?.location).toBe("freezer1");
    expect(textContent(render())).toContain("미확인 1개 품목");
    expect(card("new")).toBeNull();
    expect(card("other")).toBeNull();
    search("신상품");
    expect(card("new")).toBeNull();
    press("모두 보기");
    expect(searchField().value).toBe("신상품");
    expect(card("new")?.location).toBe("freezer1");
    press("미확인만 보기");
    toggle(false); toggle(true);
    expect(card("new")?.location).toBe("freezer1");
    expect(harness.list).toHaveBeenCalledOnce();
    cleanup();
  });

  it("keeps counting other locations and the next matching product until all unfinished results disappear", async () => {
    harness.context.mockResolvedValue({ ...context, today: context.cycle.startDate });
    const count = { cycleId: context.cycle.cycleId, checkedAt: "2026-09-07T00:00:00Z", checkedBy: "employee-1", stockRevision: 1, changed: false, stockChangedSinceCount: false };
    const first = { productId: "a", name: "가", unitLabel: "병", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: { ...inventoryLocationMap(0), refrigerated: 1, freezer1: 5 },
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    const second = { ...first, productId: "b", name: "나", quantityByLocation: { ...first.quantityByLocation, freezer1: 0 } };
    harness.list.mockResolvedValue([first, second]);
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    press("미확인만 보기");
    (card("a")!.onOpen as (item: InventoryProduct) => void)(first);
    const detail = () => find(render(), type => typeof type === "function" && type.name === "InventoryDetail");
    const check = (item: InventoryProduct, location: "refrigerated" | "freezer1") => {
      const active = detail()!;
      expect(active).toMatchObject({ productId: item.productId, initialLocation: location });
      const saved = { ...item, revision: item.revision + 1, lastCountByLocation: { ...item.lastCountByLocation, [location]: count } };
      (active.onSaved as (product: InventoryProduct) => void)(saved);
      (active.onCountSaved as (product: InventoryProduct, location: string, detail: unknown) => void)(saved, location, { product: saved, lots: [] });
      return saved;
    };
    const partial = check(first, "refrigerated");
    expect(progress()).toMatchObject({ value: 0, max: 2 });
    check(partial, "freezer1");
    expect(progress()).toMatchObject({ value: 1, max: 2 });
    expect(card("a")).toBeNull();
    check(second, "refrigerated");
    expect(detail()).toBeNull();
    expect(progress()).toMatchObject({ value: 2, max: 2 });
    expect(textContent(render())).toContain("미확인 품목이 없어요.");
    press("모두 보기");
    expect(card("a")).not.toBeNull();
    expect(card("b")).not.toBeNull();
    cleanup();
  });

  it("clears private surfaces on a calendar authorization failure while preserving the existing list controls", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-13T14:59:59Z"));
    const product = { productId: "calendar-private", name: "calendar draft", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "freezer1", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockResolvedValue([product]);
    const catalogCleanup = await openEditor();
    (searchField().onChange as (value: string) => void)("calendar draft");
    (find(render(), (type, props) => type === "button" && textContent(props.children) === "냉동1")!.onClick as () => void)();
    expect(card(product.productId)?.product).toEqual(product);
    render(); const calendarCleanup = harness.effects[1]!() as () => void;
    harness.context.mockRejectedValueOnce({ code: "functions/permission-denied" });
    await vi.advanceTimersByTimeAsync(1_250);
    expectNoPrivateSurfaces();
    expect(searchField().value).toBe("calendar draft");
    expect(find(render(), (type, props) => type === "button" && textContent(props.children) === "냉동1")?.["aria-pressed"]).toBe(true);
    expect(find(render(), (_type, props) => props.role === "alert")).not.toBeNull();
    expect(harness.list).toHaveBeenCalledOnce();
    calendarCleanup(); catalogCleanup(); expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps count mode off until this employee enables it and disables toggling while offline", async () => {
    const cleanup = await openEditor();
    const toggle = () => find(render(), (_type, props) => props.role === "switch" && props["aria-label"] === "재고조사 모드");
    expect(toggle()?.checked).toBe(false);
    (toggle()!.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    expect(toggle()?.checked).toBe(true);
    expect(find(render(), (type) => type === "progress")).toBeNull();
    expect(harness.list).toHaveBeenCalledTimes(1);
    harness.online = false;
    expect(toggle()?.disabled).toBe(true);
    expect(hasEditor(render())).toBe(true);
    cleanup();
  });
  it("keeps search and all list options across opening and closing the options sheet", async () => {
    const cleanup = await openEditor();
    let tree = render();
    const trigger = find(tree, (_type, props) => props["aria-label"] === "목록 옵션")!;
    expect(trigger).toMatchObject({ "aria-expanded": false });
    (trigger.onClick as () => void)(); tree = render();
    expect(find(tree, (_type, props) => props.title === "목록 옵션")?.open).toBe(true);
    const search = find(tree, (type, props) => type === SearchField && props.label === "품목 검색")!;
    (search.onChange as (value: string) => void)("닭");
    const urgent = find(tree, (type, props) => type === "label" && textContent(props.children).includes("임박 상품만 보기"))!;
    const urgentInput = find(urgent.children, (type) => type === "input")!;
    (urgentInput.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    const inactive = find(tree, (type, props) => type === "label" && textContent(props.children).includes("비활성 품목 보기"))!;
    const inactiveInput = find(inactive.children, (type) => type === "input")!;
    expect(Array.isArray(inactive.children) && isValidElement(inactive.children[0]) && inactive.children[0].type).toBe("input");
    (inactiveInput.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    const count = find(tree, (_type, props) => props.role === "switch" && props["aria-label"] === "재고조사 모드")!;
    expect(textContent(find(tree, (type, props) => type === "label" && textContent(props.children).includes("재고조사OFFON"))?.children)).toContain("재고조사OFFON");
    (count.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    tree = render();
    const sheet = find(tree, (_type, props) => props.title === "목록 옵션")!;
    (sheet.onClose as () => void)(); tree = render();
    expect(find(tree, (type, props) => type === SearchField && props.label === "품목 검색")?.value).toBe("닭");
    expect(find(tree, (_type, props) => props["aria-label"] === "목록 옵션")).toMatchObject({ "aria-expanded": false, "data-active": true });
    expect(find(tree, (_type, props) => props.role === "status" && textContent(props.children) === "재고조사 ON")).not.toBeNull();
    const reopen = find(tree, (_type, props) => props["aria-label"] === "목록 옵션")!;
    (reopen.onClick as () => void)(); tree = render();
    const restoredInactive = find(tree, (type, props) => type === "label" && textContent(props.children).includes("비활성 품목 보기"))!;
    const restoredUrgent = find(tree, (type, props) => type === "label" && textContent(props.children).includes("임박 상품만 보기"))!;
    expect(find(restoredInactive.children, (type) => type === "input")?.checked).toBe(true);
    expect(find(restoredUrgent.children, (type) => type === "input")?.checked).toBe(true);
    expect(find(tree, (_type, props) => props.role === "switch" && props["aria-label"] === "재고조사 모드")?.checked).toBe(true);
    cleanup();
  });
  it("omits an empty 0/0 progress card for new products but keeps eligible count progress", async () => {
    const product = { productId: "new-product", name: "새 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-13T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockResolvedValue([product]);
    const cleanup = await openEditor();
    const toggle = find(render(), (_type, props) => props.role === "switch" && props["aria-label"] === "재고조사 모드")!;
    (toggle.onChange as (event: { target: { checked: boolean } }) => void)({ target: { checked: true } });
    expect(find(render(), (type) => type === "progress")).toBeNull();
    harness.list.mockResolvedValue([{ ...product, createdAt: "2026-09-06T00:00:00Z" }]);
    harness.online = false; Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
    harness.online = true; Object.assign(navigator, { onLine: true });
    windowEvents.get("online")!(); await settle();
    expect(find(render(), (_type, props) => props["aria-label"] === "재고조사 모드")?.checked).toBe(true);
    expect(find(render(), (type) => type === "progress")).toMatchObject({ max: 1, value: 0 });
    cleanup();
  });
  it("hides confirmation after 3.4 seconds and never lets an old timer hide a newer save", async () => {
    vi.useFakeTimers();
    const cleanup = await openEditor();
    const editor = find(render(), (type) => typeof type === "function" && type.name === "InventoryProductEditor")!;
    const product = { productId: "notice-product", name: "알림 검증 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1, defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0), nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    (editor.onSaved as (product: InventoryProduct) => void)(product);
    render(); const oldTimerCleanup = harness.effects.at(-1)!() as () => void;
    vi.advanceTimersByTime(2_000);
    (editor.onSaved as (product: InventoryProduct) => void)({ ...product, revision: 2 });
    render(); const newTimerCleanup = harness.effects.at(-1)!() as () => void;
    vi.advanceTimersByTime(1_400);
    const message = () => find(render(), (_type, props) => props.role === "status" && props.children === "재고 정보를 저장했어요.");
    expect(message()).not.toBeNull();
    vi.advanceTimersByTime(2_000); expect(message()).toBeNull();
    oldTimerCleanup(); newTimerCleanup(); cleanup();
  });
  it("lets an inventory-writing employee find inactive products without exposing settings", async () => {
    const cleanup = await openEditor();
    const tree = render();
    expect(find(tree, (type, props) => type === "label" && textContent(props.children).includes("비활성 품목 보기"))).not.toBeNull();
    expect(find(tree, (_type, props) => props["aria-label"] === "재고 설정")).toBeNull(); cleanup();
  });
  it("refreshes on return only when stale, without recurring full-list polling or dropping a draft", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    const cleanup = await openEditor();
    documentEvents.get("visibilitychange")!(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(1);
    now.mockReturnValue(161_000); documentEvents.get("visibilitychange")!(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(2); expect(hasEditor(render())).toBe(true);
    documentEvents.get("visibilitychange")!(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(2); cleanup(); now.mockRestore();
  });
  it("shares the context read when returning after Korean midnight with a stale catalog", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T14:58:00Z"));
    render();
    const stopCatalog = harness.effects[0]!() as () => void;
    await settle();
    const refreshCatalog = windowEvents.get("focus")!;
    render();
    const stopCalendar = harness.effects[1]!() as () => void;
    await settle();
    now.mockReturnValue(Date.parse("2026-12-01T15:01:00Z"));
    windowEvents.get("focus")!(); // calendar listener first, then the catalog listener
    refreshCatalog();
    await settle();
    expect(harness.context).toHaveBeenCalledTimes(2); // cold and one return
    expect(harness.list).toHaveBeenCalledTimes(2);
    stopCalendar(); stopCatalog(); now.mockRestore();
  });

  it("keeps the new Korean day's context when yesterday's last catalog page arrives late", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-13T14:59:45Z"));
    const tomorrow = { ...context, today: "2026-09-14" };
    harness.context.mockResolvedValueOnce(context).mockResolvedValueOnce(tomorrow);
    let finish!: (rows: InventoryProduct[]) => void;
    harness.list.mockImplementationOnce((push: (rows: InventoryProduct[], progress: { pageCount: number; complete: boolean }) => void) => {
      push([], { pageCount: 1, complete: false });
      return new Promise<InventoryProduct[]>(resolve => { finish = resolve; });
    });
    render(); const stopCatalog = harness.effects[0]!() as () => void; await settle();
    render(); const stopCalendar = harness.effects[1]!() as () => void; await settle();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(catalog()?.context?.today).toBe(tomorrow.today);
    finish([]); await settle();
    expect(catalog()).toMatchObject({ context: tomorrow, observedDate: tomorrow.today, freshness: "fresh" });
    expect(harness.context).toHaveBeenCalledTimes(2);
    stopCalendar(); stopCatalog();
  });

  it("coalesces focus, visibility, and online bursts after one stale refresh", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    const cleanup = await openEditor();
    now.mockReturnValue(161_000);
    documentEvents.get("visibilitychange")!(); await settle();
    windowEvents.get("focus")!(); windowEvents.get("online")!(); await settle();
    expect(harness.list).toHaveBeenCalledTimes(2);
    cleanup(); now.mockRestore();
  });
  it("keeps the existing catalog and reports stale freshness after a background failure", async () => {
    const product = { productId: "kept-product", name: "유지 품목", unitLabel: "봉", status: "active", revision: 1, stockRevision: 1,
      createdAt: "2026-09-06T00:00:00Z", defaultLocationId: "refrigerated", quantityByLocation: inventoryLocationMap(0),
      nearestExpiryByLocation: inventoryLocationMap(null), lastCountByLocation: inventoryLocationMap(null) } as InventoryProduct;
    harness.list.mockResolvedValueOnce([product]);
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    render(); const cleanup = harness.effects[0]!() as () => void; await settle();
    harness.context.mockRejectedValueOnce({ code: "functions/unavailable" });
    now.mockReturnValue(161_000); documentEvents.get("visibilitychange")!(); await settle();
    const tree = render();
    expect(find(tree, (_type, props) => props["data-freshness"] === "stale-error")?.children).toContain("갱신 실패 · 기존 정보 표시");
    expect(catalog()?.products).toEqual([product]);
    expect(card(product.productId)?.product).toEqual(product);
    cleanup(); now.mockRestore();
  });
  it("reuses the shell page gutter only outside the already-padded administrator layout", () => {
    const workspace = render();
    expect(workspace.props.className.split(/\s+/)).toContain("shell-page");
    const adminWorkspace = render(true);
    expect(adminWorkspace.props.className.split(/\s+/)).not.toContain("shell-page");
    expect(adminWorkspace.props["data-admin"]).toBe(true);
  });
  it("keeps an open editor mounted across a temporary disconnect and an online refresh", async () => {
    const cleanup = await openEditor();
    harness.online = false; Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
    expect(hasEditor(render())).toBe(true); expect(catalog()?.context).toEqual(context);
    harness.online = true; Object.assign(navigator, { onLine: true }); windowEvents.get("online")!(); await settle();
    expect(hasEditor(render())).toBe(true); expect(harness.list).toHaveBeenCalledTimes(2); cleanup();
  });
  it("keeps a draft when reconnecting fails, but marks its calendar context as unverified", async () => {
    const cleanup = await openEditor();
    harness.online = false; Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
    harness.online = true; Object.assign(navigator, { onLine: true });
    harness.context.mockRejectedValueOnce({ code: "functions/unavailable" }); windowEvents.get("online")!(); await settle();
    const tree = render(); expect(hasEditor(tree)).toBe(true);
    expect(find(tree, (_type, props) => props.role === "alert")).not.toBeNull();
    cleanup();
  });
  it("disposes records and the editor after an authorization failure", async () => {
    const cleanup = await openEditor();
    harness.online = false; Object.assign(navigator, { onLine: false }); windowEvents.get("offline")!();
    harness.online = true; Object.assign(navigator, { onLine: true });
    harness.context.mockRejectedValueOnce({ code: "functions/permission-denied" }); windowEvents.get("online")!(); await settle();
    expect(hasEditor(render())).toBe(false); expectNoPrivateSurfaces(); cleanup();
  });
});
