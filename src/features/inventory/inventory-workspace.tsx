"use client";

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { INVENTORY_LOCATIONS, INVENTORY_LOCATION_LABELS, type InventoryContext, type InventoryLocation, type InventoryProductDetail, type InventoryProduct } from "@/domain/inventory";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { useInitialWorkspaceStartedAt } from "@/features/app-shell/initial-workspace-timing";
import { LoadingStatus } from "@/components/ui/loading-status";
import { InventoryListChunks } from "./inventory-list-chunks";
import { InventoryGreeting } from "./inventory-greeting";
import { restoreInventoryProductFocus } from "./inventory-focus";
import { GlassButton } from "@/components/ui/glass-button";
import { BottomSheet, useBottomSheetClose } from "@/components/ui/bottom-sheet";
import { Icon } from "@/components/ui/icon";
import { SearchField } from "@/components/ui/search-field";
import { inventoryCountEligible, inventoryScopeCountState, inventoryScopeIsUrgent, inventoryLocationsFor, inventoryOpeningLocation, inventoryNextCountTarget, inventoryCountState, createInventorySearchIndex, inventorySearchMatcher, type InventoryLocationFilter } from "./inventory-model";
import { readInventoryCountPreference, writeInventoryCountPreference } from "./inventory-count-preference";
import { inventoryErrorMessage, inventoryRepository } from "./inventory-repository";
import { isInventoryAccessFailure, subscribeInventoryAccessFailure } from "./inventory-access-boundary";
import { InventoryDetail } from "./inventory-detail";
import { InventoryCard } from "./inventory-card";
import { inventoryKoreaDate, watchInventoryCalendar } from "./inventory-calendar";
import {
  commitInventoryCatalog, discardInventoryWorkspaceCatalog, getInventoryWorkspaceSession,
  subscribeInventoryCatalog,
  updateInventoryCatalogFreshness, updateInventorySnapshotContext, updateInventorySnapshotProduct,
  updateInventoryWorkspaceUi, type InventoryWorkspaceSnapshot,
} from "./inventory-workspace-snapshot";
import { INVENTORY_OFFLINE_DRAFT_MESSAGE, useInventoryConnection } from "./use-inventory-connection";
import { InventoryProductEditor, InventorySettingsForm, OpeningInventoryForm } from "./inventory-forms";
import { InventoryRegistrationActions } from "./inventory-registration-actions";
import { InventoryNoticeStockSync } from "@/features/inventory-notices/inventory-notices";
import { scheduleInventoryProductEditorPreload } from "./inventory-editor-loader";
import { revalidationFreshnessText, type RevalidationFreshness } from "@/lib/revalidation-coordinator";
import { rememberWorkspaceScroll } from "@/lib/workspace-scroll-memory";
import styles from "./inventory.module.css";

const InventoryScanRegistration = lazy(() => import("./scan/registration"));
function preferenceStorage() { try { return window.sessionStorage; } catch { return undefined; } }
function countPreferenceForDay(sessionKey: string, date?: string) {
  return { key: `${sessionKey}:${date}`, enabled: date ? readInventoryCountPreference(preferenceStorage(), sessionKey, date) : undefined };
}

function AppSettingsOption({ onRequest }: { onRequest: () => void }) {
  const close = useBottomSheetClose();
  return <button type="button" className={styles.appSettings} onClick={() => { onRequest(); close?.(); }}><Icon name="settings" /><span>앱 설정</span><Icon name="chevron-right" /></button>;
}

export function InventoryWorkspace({ session, admin = false, onOpenAppSettings }: { session: AuthenticatedSession; admin?: boolean; onOpenAppSettings?: () => void }) {
  const online = useInventoryConnection();
  const sessionKey = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;
  const workspaceSession = getInventoryWorkspaceSession(sessionKey);
  const initialCatalog = workspaceSession.snapshot.catalog;
  const initialUi = workspaceSession.snapshot.ui;
  const [context, setContext] = useState<InventoryContext | null>(initialCatalog?.context ?? null);
  const [products, setProducts] = useState<InventoryProduct[]>(initialCatalog?.products ?? []);
  const [loading, setLoading] = useState(!initialCatalog);
  const loadingStartedAt = useInitialWorkspaceStartedAt(loading);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [location, setLocation] = useState<InventoryLocationFilter>(initialUi.location);
  const [query, setQuery] = useState(initialUi.query);
  const [urgentOnly, setUrgentOnly] = useState(initialUi.urgentOnly);
  const [limit, setLimit] = useState(initialUi.limit);
  const [selected, setSelected] = useState<{ productId: string; location?: InventoryLocation; detail?: InventoryProductDetail; sequence?: number } | null>(null);
  const [editorOpen, setEditorOpen] = useState<boolean | "scan">(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showInactive, setShowInactive] = useState(initialUi.showInactive);
  const [notice, setNotice] = useState({ message: "", sequence: 0 });
  const [calendarObservedDate, setCalendarObservedDate] = useState(initialCatalog?.observedDate ?? "");
  const [calendarRefreshing, setCalendarRefreshing] = useState(initialCatalog?.freshness === "stale-error");
  const [calendarError, setCalendarError] = useState("");
  const [countPreference, setCountPreference] = useState(() => countPreferenceForDay(sessionKey, initialCatalog?.context?.today));
  // This object changes on a new day, session or explicit mode change, but not a same-day reload.
  const [pendingFor, setPendingFor] = useState<typeof countPreference | null>(null);
  const [freshness, setFreshness] = useState<RevalidationFreshness>(initialCatalog?.freshness ?? "idle");
  const [catalogComplete, setCatalogComplete] = useState(initialCatalog?.complete ?? false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const appSettingsRequested = useRef(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const calendarWatcher = useRef<ReturnType<typeof watchInventoryCalendar> | null>(null);
  // A return after midnight can wake both the calendar and catalog listeners.
  // Share only pending work for the same day and live session generation.
  const contextRead = useRef<{ promise: Promise<InventoryContext>; date: string; current: () => boolean } | null>(null);
  const loadContext = useCallback((force = false) => {
    const pending = contextRead.current;
    const date = inventoryKoreaDate();
    if (!force && pending?.date === date && pending.current()) {
      return pending.promise;
    }
    const promise = inventoryRepository.context().finally(() => {
      if (contextRead.current?.promise === promise) contextRead.current = null;
    });
    contextRead.current = { promise, date, current: workspaceSession.coordinator.guardCurrentGeneration() };
    return promise;
  }, [workspaceSession]);
  const catalogReady = useRef(Boolean(initialCatalog));
  const forcedRefresh = useRef(false);
  const hasCalendarContext = context !== null;
  const calendarReady = online && !calendarRefreshing && !calendarError && calendarObservedDate === inventoryKoreaDate();
  const refresh = useCallback(() => { forcedRefresh.current = true; setRefreshKey((value) => value + 1); }, []);
  const showNotice = useCallback((message: string) => setNotice((old) => ({ message, sequence: old.sequence + 1 })), []);
  const acceptContext = useCallback((next: InventoryContext) => {
    setContext(next);
    const key = `${sessionKey}:${next.today}`;
    // Preserve this screen's preference during refreshes even when browser
    // storage is unavailable. A different employee/session/day still resets it.
    setCountPreference((current) => current.key === key ? current : countPreferenceForDay(sessionKey, next.today));
  }, [sessionKey]);
  const canChooseCountMode = calendarReady && !!context?.canWrite && countPreference.key === `${sessionKey}:${context.today}`;
  const countMode = canChooseCountMode && (countPreference.enabled ?? context.today === context.cycle.startDate);
  const acceptCatalog = useCallback((catalog: NonNullable<InventoryWorkspaceSnapshot["catalog"]>) => {
    catalogReady.current = true;
    if (catalog.context) { acceptContext(catalog.context); setCalendarRefreshing(false); setCalendarError(""); }
    setProducts(catalog.products); setLoading(false); setError(""); setCalendarObservedDate(catalog.observedDate);
    setFreshness(catalog.freshness); setCatalogComplete(catalog.complete);
  }, [acceptContext]);
  function changeCountMode(enabled: boolean) {
    if (!canChooseCountMode) return;
    writeInventoryCountPreference(preferenceStorage(), sessionKey, context.today, enabled);
    setCountPreference({ key: `${sessionKey}:${context.today}`, enabled });
  }
  const currentReconciler = workspaceSession.reconciler;
  const applyProduct = useCallback((product: InventoryProduct, wasListed = false) => {
    const updated = updateInventorySnapshotProduct(sessionKey, product, currentReconciler, wasListed);
    if (updated) setProducts(updated);
  }, [sessionKey, currentReconciler]);
  const closeEditor = () => setEditorOpen(false);
  const newLocation = location === "all" ? "refrigerated" : location;
  const assigned = context?.assignedLocations;
  const scanLocation = (location !== "all" && assigned?.includes(location) ? location : assigned?.[0]) ?? newLocation;
  function openRegistered(product: InventoryProduct, detail?: InventoryProductDetail) {
    setEditorOpen(false);
    setSelected({ productId: product.productId, location: product.defaultLocationId, ...(detail ? { detail } : {}) });
  }
  function saved(product: InventoryProduct) {
    applyProduct(product);
    // Mutations return the complete changed product; do not reread 1,000 rows
    // for each of the hundreds of weekly counts.
    setEditorOpen(false); showNotice("재고 정보를 저장했어요.");
  }
  useEffect(() => {
    let cancelled = false;
    let pending = false;
    let queuedForce = false;
    let accessLost = false;
    const { coordinator, reconciler } = workspaceSession;
    const unsubscribeCatalog = subscribeInventoryCatalog(sessionKey, acceptCatalog);
    const revokeAccess = (cause: unknown) => {
      if (cancelled) return;
      accessLost = true; queuedForce = false;
      discardInventoryWorkspaceCatalog(sessionKey); catalogReady.current = false;
      setContext(null); setProducts([]); setSelected(null); setEditorOpen(false); setSettingsOpen(false); setOptionsOpen(false);
      setQuery(""); setLocation("all"); setUrgentOnly(false); setShowInactive(false); setLimit(60);
      setNotice({ message: "", sequence: 0 }); setLoading(false); setError(inventoryErrorMessage(cause));
      setFreshness("idle"); setCatalogComplete(false);
      setCalendarRefreshing(false); setCalendarError(inventoryErrorMessage(cause));
    };
    const unsubscribeAccess = subscribeInventoryAccessFailure((cause, uid) => {
      if (uid === null || uid === session.uid) revokeAccess(cause);
    });
    // Keep already-open drafts in this authenticated component's memory. There
    // is no persistent cache or queued write, and an auth failure still clears it.
    const clear = () => {
      coordinator.invalidate();
      if (pending) queuedForce = true;
      if (!cancelled) {
        if (catalogReady.current) {
          updateInventoryCatalogFreshness(sessionKey, "stale-error");
          setFreshness("stale-error"); setError("");
        }
        else setError(INVENTORY_OFFLINE_DRAFT_MESSAGE);
      }
    };
    const load = async (force = false) => {
      if (pending || accessLost || document.visibilityState === "hidden") return;
      if (!navigator.onLine) { clear(); setLoading(false); return; }
      const requestIsCurrent = coordinator.guardCurrentGeneration();
      const run = coordinator.run(async () => {
        if (!reconciler.begin()) throw new Error("Inventory revalidation overlap");
        let acceptingProgress = true;
        let contextRequest: Promise<InventoryContext> | undefined;
        try {
          const baseline = workspaceSession.snapshot.catalog;
          const requestedDate = inventoryKoreaDate();
          let nextContext: InventoryContext | null = null;
          let partial = false;
          const publish = (products: InventoryProduct[], fresh = false) => {
            // A midnight calendar refresh can finish between catalog pages.
            // Keep its paired day and settings even when the old list finishes last.
            const current = workspaceSession.snapshot.catalog;
            const { context, observedDate } = current && (!nextContext || current.context !== baseline?.context && current.observedDate !== requestedDate)
              ? current : { context: nextContext, observedDate: requestedDate };
            return commitInventoryCatalog(sessionKey, {
              context, products, observedDate, freshness: fresh ? "fresh" : "refreshing",
              complete: fresh || coordinator.hasSuccessfulRead(),
            }, reconciler);
          };
          contextRequest = loadContext(force);
          const contextPromise = contextRequest.then((value) => {
            nextContext = value;
            const current = workspaceSession.snapshot.catalog;
            if (partial && current && acceptingProgress && requestIsCurrent()) publish(current.products);
          });
          const listPromise = inventoryRepository.list((nextProducts, progress) => {
            if (!acceptingProgress || !requestIsCurrent()) return;
            partial = !progress.complete;
            // Publish the last page below once, unless context is still pending.
            if (!partial && nextContext) return;
            const products = reconciler.reconcile(nextProducts, partial ? baseline?.products : undefined);
            if (products) publish(products);
          }, () => acceptingProgress && requestIsCurrent());
          const [, nextProducts] = await Promise.all([contextPromise, listPromise]);
          const mergedProducts = requestIsCurrent() && reconciler.reconcile(nextProducts);
          if (!mergedProducts || !publish(mergedProducts, true)) {
            throw new Error("Inventory revalidation superseded");
          }
        } finally {
          acceptingProgress = false;
          // A failed list must not lend its late context to the next catalog walk.
          if (contextRead.current?.promise === contextRequest) contextRead.current = null;
          if (requestIsCurrent()) reconciler.finish();
        }
      }, { force, hasData: catalogReady.current });
      if (run.kind === "skipped") return;
      if (force && run.kind === "joined") queuedForce = true;
      pending = true;
      if (catalogReady.current) {
        updateInventoryCatalogFreshness(sessionKey, "refreshing");
        setFreshness("refreshing");
      }
      setCalendarRefreshing(true);
      try {
        await run.promise;
        // A remount can join just after the final subscription notification.
        if (run.kind === "joined" && !cancelled && requestIsCurrent() && workspaceSession.snapshot.catalog) {
          acceptCatalog(workspaceSession.snapshot.catalog);
        }
      } catch (cause) {
        if (!cancelled && requestIsCurrent()) {
          if (isInventoryAccessFailure(cause)) revokeAccess(cause);
          if (catalogReady.current) {
            updateInventoryCatalogFreshness(sessionKey, "stale-error");
            setFreshness("stale-error"); setError("");
          }
          else setError(inventoryErrorMessage(cause));
          setCalendarError(inventoryErrorMessage(cause));
        }
      }
      finally {
        pending = false;
        if (!cancelled) { setLoading(false); setCalendarRefreshing(false); }
        if (queuedForce && !cancelled) { queuedForce = false; void load(true); }
      }
    };
    // A cold mount already bypasses the TTL. A remount can join that read
    // without queuing another full catalog unless a write explicitly requested it.
    const force = forcedRefresh.current;
    forcedRefresh.current = false;
    void load(force);
    // No recurring full-catalog polling. Returning to the app refreshes stale
    // stock once, so removing the refresh button does not strand office users.
    const firstVisible = () => { if (document.visibilityState === "visible") void load(); };
    const onOnline = () => void load();
    window.addEventListener("online", onOnline); window.addEventListener("focus", firstVisible); window.addEventListener("offline", clear);
    document.addEventListener("visibilitychange", firstVisible);
    return () => { cancelled = true; unsubscribeCatalog(); unsubscribeAccess(); window.removeEventListener("online", onOnline); window.removeEventListener("focus", firstVisible); window.removeEventListener("offline", clear); document.removeEventListener("visibilitychange", firstVisible); };
  }, [refreshKey, sessionKey, session.uid, acceptCatalog, workspaceSession, loadContext]);
  useEffect(() => {
    if (!hasCalendarContext || !calendarObservedDate) return;
    const watcher = watchInventoryCalendar({
      observedDate: calendarObservedDate,
      load: loadContext,
      onRefreshing: setCalendarRefreshing,
      onContext: (nextContext) => {
        const observedDate = inventoryKoreaDate();
        acceptContext(nextContext); setCalendarObservedDate(observedDate);
        updateInventorySnapshotContext(sessionKey, nextContext, observedDate);
        setCalendarError(""); showNotice("유통기한과 이번 주 실사 기준을 갱신했어요.");
      },
      onError: (cause) => {
        const message = inventoryErrorMessage(cause);
        setCalendarError(message);
        if (isInventoryAccessFailure(cause)) {
          discardInventoryWorkspaceCatalog(sessionKey);
          setContext(null); setProducts([]); setSelected(null); setEditorOpen(false); setSettingsOpen(false); setError(message);
        }
      },
    });
    calendarWatcher.current = watcher;
    return () => { watcher.dispose(); if (calendarWatcher.current === watcher) calendarWatcher.current = null; };
  }, [hasCalendarContext, calendarObservedDate, session.uid, sessionKey, showNotice, acceptContext, loadContext]);
  useEffect(() => {
    updateInventoryWorkspaceUi(sessionKey, { location, query, urgentOnly, showInactive, limit });
  }, [sessionKey, location, query, urgentOnly, showInactive, limit]);
  useEffect(() => {
    if (!loading && context?.canWrite) return scheduleInventoryProductEditorPreload();
  }, [loading, context?.canWrite]);
  useLayoutEffect(() => {
    const toolbar = workspaceRef.current?.querySelector<HTMLElement>("[data-sticky]");
    const results = workspaceRef.current?.querySelector<HTMLElement>("[data-inventory-results]");
    const scroller = workspaceRef.current?.closest(".workspace-content") as HTMLElement | null;
    if (!toolbar || !results || !scroller) return;
    const previous = scroller.style.scrollPaddingTop;
    const update = () => {
      scroller.style.scrollPaddingTop = `${toolbar.offsetHeight + 8}px`;
      const covered = Math.max(0, toolbar.getBoundingClientRect().bottom - results.getBoundingClientRect().top);
      results.style.clipPath = `inset(${covered}px 0 0)`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(toolbar);
    observer.observe(results);
    scroller.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect(); scroller.removeEventListener("scroll", update);
      scroller.style.scrollPaddingTop = previous; results.style.clipPath = "";
    };
  }, [admin]);
  useLayoutEffect(() => {
    const scroller = workspaceRef.current?.closest(".workspace-content") as HTMLElement | null;
    if (!scroller) return;
    return rememberWorkspaceScroll(scroller, getInventoryWorkspaceSession(sessionKey).snapshot.ui.scrollTop,
      (scrollTop) => updateInventoryWorkspaceUi(sessionKey, { scrollTop }));
  }, [sessionKey]);
  useEffect(() => {
    if (!notice.message) return;
    const timer = setTimeout(() => setNotice((current) => current === notice ? { ...current, message: "" } : current), 3_400);
    return () => clearTimeout(timer);
  }, [notice]);
  const inactiveView = showInactive && !!context?.canWrite;
  const countControlsReady = calendarReady && !inactiveView;
  const locationRows = useMemo(() => products.filter((product) => product.status === (inactiveView ? "inactive" : "active") && (location === "all" || inventoryLocationsFor(product).includes(location))).sort((a, b) => a.name.localeCompare(b.name, "ko")), [products, location, inactiveView]);
  const countProgress = useMemo(() => {
    if (!context || !countControlsReady || (!countMode && context.today !== context.cycle.startDate)) return null;
    const pending: InventoryProduct[] = [];
    let completed = 0;
    for (const product of locationRows) {
      if (inventoryScopeCountState(product, location, context.cycle.cycleId) === "done") completed++;
      else if (inventoryCountEligible(product, context)) pending.push(product);
    }
    const total = completed + pending.length;
    return total ? { total, completed, pending } : null;
  }, [countControlsReady, countMode, locationRows, context, location]);
  const pendingOnly = countProgress && pendingFor === countPreference;
  const rows = pendingOnly ? countProgress.pending : locationRows;
  // Prepare normalized text once per visible catalog so the first keystroke
  // only matches rows. Empty searches can reuse the unfiltered array.
  const [indexProduct] = useState(createInventorySearchIndex);
  const searchIndex = useMemo(() => rows.map(indexProduct), [rows, indexProduct]);
  const filtered = useMemo(() => {
    const matches = query.trim() ? inventorySearchMatcher(query) : null;
    const urgent = countControlsReady && urgentOnly && context;
    if (!matches && !urgent) return rows;
    return rows.filter((product, index) => (!matches || matches(searchIndex[index]!))
      && (!urgent || inventoryScopeIsUrgent(product, location, urgent.today, urgent.settings.urgentDays)));
  }, [rows, searchIndex, query, urgentOnly, context, location, countControlsReady]);
  const selectedId = selected?.productId;
  const selectedProduct = selectedId ? products.find((product) => product.productId === selectedId) : undefined;
  const openProduct = useCallback((product: InventoryProduct) => {
    const opening = inventoryOpeningLocation(product, location);
    // Reuse the post-confirmation order, but never advance to another product on open.
    const remaining = countMode && context && location === "all" && inventoryCountState(product, opening, context.cycle.cycleId) === "done"
      ? inventoryNextCountTarget([], product, opening, location, context) : null;
    setSelected(remaining ?? { productId: product.productId, location: opening });
  }, [location, countMode, context]);
  const productList = useMemo(() => <InventoryListChunks>{filtered.slice(0, limit).map((product) => <li role="listitem" key={product.productId}><InventoryCard product={product} location={location} context={calendarReady ? context : null} countMode={countMode} onOpen={openProduct} /></li>)}</InventoryListChunks>, [filtered, limit, location, calendarReady, context, countMode, openProduct]);
  function countSaved(product: InventoryProduct, checkedLocation: InventoryLocation, detail: InventoryProductDetail) {
    if (!countMode || !countControlsReady || !context || product.status !== "active" || inventoryCountState(product, checkedLocation, context.cycle.cycleId) !== "done") return;
    const next = inventoryNextCountTarget(filtered, product, checkedLocation, location, context);
    setSelected((current) => next ? { ...next, sequence: (current?.sequence ?? 0) + 1, ...(next.productId === product.productId ? { detail } : {}) } : null);
    showNotice(next ? "저장했어요. 다음 미확인 재고를 확인해주세요." : freshness === "refreshing" ? "저장했어요. 추가 품목을 불러오고 있어요." : "저장했어요. 현재 목록의 미확인 재고를 모두 확인했어요.");
  }
  const locationLabel = location === "all" ? "전체" : INVENTORY_LOCATION_LABELS[location];
  const freshnessText = revalidationFreshnessText(freshness);
  const optionsActive = showInactive || urgentOnly || countMode;
  return <section ref={workspaceRef} className={admin ? styles.workspace : `shell-page ${styles.workspace}`} data-admin={admin || undefined} data-write-actions={context?.canWrite || undefined} aria-label="재고 관리">
    {online && context && <InventoryNoticeStockSync key={sessionKey} products={products} catalogComplete={catalogComplete} applyProduct={applyProduct} />}
    <h1 className={styles.hiddenInput}>재고 관리</h1>
    <div style={{ display: "grid", gap: 8, minWidth: 0, alignSelf: "start", position: admin ? "static" : "sticky", top: 0, zIndex: 2, paddingBottom: admin ? 0 : 4 }} data-inventory-toolbar data-sticky={!admin || undefined}>
    {!admin ? <InventoryGreeting displayName={session.displayName} /> : null}
    {notice.message ? <p role="status" className={styles.success}>{notice.message}</p> : null}
    {context && online && !calendarReady ? <div className={styles.notice} role={calendarError ? "alert" : "status"}><p>{calendarRefreshing ? "날짜가 바뀌어 유통기한·실사 기준을 확인하고 있어요." : "날짜 기준을 갱신하지 못했어요. 기준을 다시 확인한 뒤 실사를 저장해주세요."}</p><p className={styles.muted}>기준 확인 전에는 유통기한·실사 필터를 잠시 멈추고 전체 품목을 보여드려요.</p>{calendarError ? <><p className={styles.muted}>{calendarError}</p><GlassButton disabled={calendarRefreshing} onClick={() => calendarWatcher.current?.refresh()}>날짜 기준 다시 확인</GlassButton></> : null}</div> : null}
    <div className={styles.tabs} style={{ position: "relative", display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 4, "--i": location === "all" ? 0 : INVENTORY_LOCATIONS.indexOf(location) + 1 } as CSSProperties} data-catalog role="group" aria-label="보관 장소">{(["all", ...INVENTORY_LOCATIONS] as const).map((item) => <button key={item} type="button" aria-pressed={location === item} style={{ position: "relative", minWidth: 0, minHeight: 48, padding: "8px 1px", border: 0, borderRadius: 8, background: "transparent", color: location === item ? "#25364a" : "#59636f", font: "inherit", fontSize: 13, fontWeight: location === item ? 700 : 600, cursor: "pointer" }} onClick={() => { setLocation(item); setLimit(60); }}>{item === "all" ? "전체" : INVENTORY_LOCATION_LABELS[item]}{item !== "all" ? <i aria-hidden="true" style={{ position: "absolute", left: -2.5, top: 18, width: 1, height: 12, background: "#65717d2b", pointerEvents: "none" }} /> : null}</button>)}<span aria-hidden="true" className={styles.indicator} style={{ position: "absolute", bottom: 4, left: "calc((var(--i) + .5) * (100% + 4px) / 5 - 17px)", width: 30, height: 2, borderRadius: 2, pointerEvents: "none" }} /></div>
    {context && countProgress ? <div className={styles.progressCard} data-count-day><div>
      <span>{context.today === context.cycle.startDate ? "오늘은 재고조사일" : "재고조사 진행 중"}</span>
      <strong>{countProgress.completed}<small> / {countProgress.total}개 확인</small></strong>
      <button type="button" onClick={() => setPendingFor(pendingOnly ? null : countPreference)}>{pendingOnly ? "모두 보기" : "미확인만 보기"}</button>
    </div><progress value={countProgress.completed} max={countProgress.total} aria-label={`${locationLabel} 실사 ${countProgress.total}개 중 ${countProgress.completed}개 완료`} /></div> : null}
    <div className={styles.filters} style={{ display: "flex", alignItems: "stretch" }}>
      <SearchField inputRef={searchRef} label="품목 검색" placeholder="상품명 · 제조사" value={query} onChange={(value) => { setQuery(value); setLimit(60); }} />
      {context?.canWrite || onOpenAppSettings ? <button type="button" className={styles.optionsTrigger} style={{ position: "relative", border: "1px solid #c8d8e3", color: "#376582", display: "grid", placeItems: "center", flex: "0 0 52px", minWidth: 52, minHeight: 52, padding: 0, borderRadius: 11, background: "linear-gradient(150deg, #f9fcff, #e7f0f7)", boxShadow: "inset 0 1px #fff, 0 3px 6px #294c6410", cursor: "pointer" }} aria-label="목록 옵션" aria-haspopup="dialog" aria-expanded={optionsOpen} data-active={optionsActive || undefined} onClick={() => setOptionsOpen(true)}><Icon name="sliders-refined" size={22} strokeWidth={1.5} /><span aria-hidden="true" style={{ position: "absolute", top: 8, right: 8, width: 7, height: 7, border: "1px solid #f4f7f9", borderRadius: "50%", background: "#27745d" }} /></button> : null}
    </div>
    {!loading ? <div className={styles.catalogMeta}><p className={styles.resultCount} aria-live="polite">{pendingOnly && "미확인 "}{filtered.length.toLocaleString("ko-KR")}개 품목{inactiveView ? " · 비활성" : !context?.canWrite ? " · 읽기 전용" : ""}</p>{freshnessText ? <p className={styles.resultCount} role="status" data-freshness={freshness}>{freshnessText}</p> : null}{urgentOnly && context && countControlsReady ? <p className={`${styles.resultCount} ${styles.rowUrgent}`} role="status">임박·기한 경과만 표시</p> : null}{countMode ? <p className={styles.countModeStatus} role="status">재고조사 ON</p> : null}{context?.canAdmin ? <GlassButton compact variant="quiet" aria-label="재고 설정" onClick={() => setSettingsOpen(true)}><Icon name="settings" size={16} />설정</GlassButton> : null}</div> : null}
    </div>
    <div data-inventory-results style={{ display: "grid", gap: 8, minWidth: 0 }}>
    {error ? <div role="alert" className={styles.message}>{error}<GlassButton onClick={refresh}>다시 확인</GlassButton></div> : null}
    {loading ? <LoadingStatus className={styles.message} label="재고 불러오는 중" detail="등록된 품목과 현재 재고를 확인하고 있습니다." startedAt={loadingStartedAt} /> : <>{productList}{!filtered.length && !error ? <p className={styles.message}>{query || urgentOnly ? "조건에 맞는 품목이 없어요." : pendingOnly ? "미확인 품목이 없어요." : `${locationLabel}에 등록된 품목이 없어요.`}</p> : null}{filtered.length > limit ? <GlassButton className={styles.loadMore} onClick={() => setLimit((value) => value + 60)}>품목 더 보기</GlassButton> : null}</>}
    </div>
    {context?.canWrite && <InventoryRegistrationActions key={String(online)} online={online} onChoose={setEditorOpen} />}
    {context && selectedId && selectedProduct ? <InventoryDetail openingSequence={selected?.sequence ?? 0} productId={selectedId} initialProduct={selectedProduct} {...(selected?.detail ? { initialDetail: selected.detail } : {})} initialLocation={selected?.location ?? inventoryOpeningLocation(selectedProduct, location)} context={context} calendarReady={calendarReady} countMode={countMode} onClose={() => { setSelected(null); restoreInventoryProductFocus(selectedId); }} onSaved={saved} onCountSaved={countSaved} /> : null}
    {context?.canWrite && editorOpen && (editorOpen === "scan" ? <Suspense fallback={<OpeningInventoryForm title="AI 스캔 등록" onClose={closeEditor} />}>
      <InventoryScanRegistration products={products} location={scanLocation} canAdmin={context.canAdmin}
        onClose={closeEditor} onCommit={applyProduct} onOpen={openRegistered} />
    </Suspense> : <InventoryProductEditor product={null} location={newLocation} canManageManufacturers={context.canAdmin}
      onClose={closeEditor} onSaved={(product, detail) => { saved(product); openRegistered(product, detail); }} />)}
    {context?.canAdmin && settingsOpen ? <InventorySettingsForm context={context} onAssignmentsSaved={() => { showNotice("보관 장소 담당자를 저장했어요."); refresh(); }} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); showNotice("재고 설정을 저장했어요."); refresh(); }} /> : null}
    {context?.canWrite || onOpenAppSettings ? <BottomSheet open={optionsOpen} title="목록 옵션" onClose={() => {
      setOptionsOpen(false);
      // Finish the sheet's history Back before creating the settings entry.
      if (appSettingsRequested.current) { appSettingsRequested.current = false; onOpenAppSettings?.(); }
    }}><div className={styles.sheet}>
      {context?.canWrite ? <><section className={styles.lotCard} aria-labelledby="inventory-display-options"><div className={styles.sectionHeading}><h3 id="inventory-display-options">표시 옵션</h3></div><label className={styles.optionToggle}><input type="checkbox" checked={showInactive} onChange={(event) => { setShowInactive(event.target.checked); setLimit(60); }} /><span>비활성 품목 보기</span></label><label className={styles.optionToggle} title={context ? `유통기한 D-${context.settings.urgentDays}일 이내, 기한 지난 상품 포함` : undefined}><input type="checkbox" disabled={inactiveView || !calendarReady || !context} checked={urgentOnly} onChange={(event) => { setUrgentOnly(event.target.checked); setLimit(60); }} /><span>임박 상품만 보기<small>{context ? `${context.settings.urgentDays}일 이내 · 기한 지난 품목 포함` : "기준 확인 중"}</small></span></label></section>
      <section className={styles.lotCard} aria-labelledby="inventory-work-mode"><div className={styles.sectionHeading}><h3 id="inventory-work-mode">작업 모드</h3></div><label className={styles.countToggle} data-active={countMode || undefined}><input type="checkbox" role="switch" aria-label="재고조사 모드" checked={countMode} disabled={!canChooseCountMode} onChange={(event) => changeCountMode(event.target.checked)} /><span>재고조사</span><span aria-hidden="true"><b data-selected={!countMode || undefined}>OFF</b><b data-selected={countMode || undefined}>ON</b></span></label></section>
      </> : null}
      {onOpenAppSettings ? <AppSettingsOption onRequest={() => { appSettingsRequested.current = true; }} /> : null}
    </div></BottomSheet> : null}
  </section>;
}
