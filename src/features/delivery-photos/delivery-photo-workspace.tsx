"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { LoadingStatus } from "@/components/ui/loading-status";
import type { Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { useRecentCustomers } from "@/features/customers/use-recent-customers";
import { compareCustomers, searchCustomers } from "@/features/customers/customer-search";
import type { CustomerPanel, CustomerWorkspace } from "@/features/customers/customer-workspace";
import type { DeliveryPhotoEntry } from "@/features/app-shell/customer-photo-entry";
import { BottomSheet } from "@/components/ui/bottom-sheet";

import { projectDeliveryPhotoCompletion, resolveDeliveryPhotoDayCustomerIds } from "./delivery-photo-domain";
import { DeliveryPhotoHistoryLoader } from "./delivery-photo-history-loader";
import type { DeliveryPhotoCaptureEntryState } from "./delivery-photo-capture-entry";
import type { DeliveryPhotoInputControllerHandle } from "./delivery-photo-input-controller";
import { mergeConfirmedDeliveryPhoto, deliveryPhotoDateKey } from "./delivery-photo-memory";
import { useDeliveryPhotoData } from "./use-delivery-photo-data";
import { useDeliveryPhotoCatalog } from "./use-delivery-photo-catalog";
import { useDeliveryPhotoUploads } from "./use-delivery-photo-uploads";
import type { DeliveryPhotoEditorMode } from "./delivery-photo-editor";
import styles from "./photo.module.css";

const WorkspacePhotoToolbar = dynamic(() => import("./delivery-photo-toolbar").then((entry) => entry.WorkspacePhotoToolbar), { ssr: false });
const WorkspacePhotoGallery = dynamic(() => import("./delivery-photo-toolbar").then((entry) => entry.WorkspacePhotoGallery));
const DeliveryPhotoCaptureEntry = dynamic(() => import("./delivery-photo-capture-entry"), { ssr: false });
const DirectionsLink = dynamic(() => import("../customers/customer-directions-link"), { ssr: false });
const DeliveryPhotoDayLists = dynamic(() => import("./delivery-photo-day-lists"), { ssr: false });
const DeliveryPhotoRow = dynamic(() => import("./delivery-photo-row"), { ssr: false });
const DeliveryPhotoEditor = dynamic(() => import("./delivery-photo-editor").then((entry) => entry.WorkspaceOrderEditor), { ssr: false });
const HistoryActions = dynamic(() => import("./delivery-photo-more-menu").then((entry) => entry.MenuActions), { ssr: false });
const Shelf = dynamic(() => import("./delivery-photo-shelf"), { ssr: false });
const DeliveryPhotoUploadPanel = dynamic(() => import("./delivery-photo-upload-panel"), { ssr: false });

export function DeliveryPhotoWorkspace({ session, CustomerPanels, initialDetailId, onRecordPhoto, requestedCustomerId, onReturnToCustomer, galleryOpen, onOpenGallery }: {
  session: AuthenticatedSession;
  CustomerPanels?: React.ComponentType<React.ComponentProps<typeof CustomerWorkspace>>;
  initialDetailId?: string | undefined;
  onRecordPhoto?: (entry: DeliveryPhotoEntry) => void;
  requestedCustomerId?: string | undefined;
  onReturnToCustomer?: (() => void) | undefined;
  galleryOpen?: boolean;
  onOpenGallery?: () => void;
}) {
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(null), 3600);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const data = useDeliveryPhotoData(session, galleryOpen);
  const snapshot = data.snapshot;
  const catalog = useDeliveryPhotoCatalog(session, data.clear);
  const inputs = useRef<DeliveryPhotoInputControllerHandle>(null);
  const acceptData = data.accept; const refreshData = data.refresh;
  const acceptConfirmed = useCallback((photo: Parameters<typeof mergeConfirmedDeliveryPhoto>[1]) => {
    if (photo.deliveryDateKey !== deliveryPhotoDateKey()) { refreshData(); return; }
    setSaved(photo.customerId);
    acceptData((current) => mergeConfirmedDeliveryPhoto(current, photo));
  }, [acceptData, refreshData]);
  const uploads = useDeliveryPhotoUploads(session, acceptConfirmed, Boolean(snapshot), refreshData);
  const Inputs = uploads.Inputs;
  const activeCustomers = useMemo(() => catalog.customers.filter((customer) => customer.status === "active"), [catalog.customers]);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [tab, setTab] = useState<"recent" | "today" | "all" | null>(null);
  const [editor, setEditor] = useState<{ mode: DeliveryPhotoEditorMode; addId?: string; onDone?: () => void } | null>(null);
  const [panel, setPanel] = useState<CustomerPanel | null>(initialDetailId ? { kind: "detail", id: initialDetailId } : null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [queue, setQueue] = useState(false);
  const [focusJob, setFocusJob] = useState<string | null>(null);
  const afterHistory = useRef<(() => void) | null>(null);
  const recents = useRecentCustomers(session, catalog.customers);
  const searching = Boolean(query.trim());
  const ready = Boolean(snapshot && catalog.status === "ready");
  const root = useRef<HTMLElement>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (galleryOpen) returning.current = true;
    else if (returning.current) {
      returning.current = false;
      root.current?.querySelector<HTMLElement>("[data-photo-gallery-trigger]")?.focus({ preventScroll: true });
    }
  }, [galleryOpen]);
  const all = useMemo(() => new Map(catalog.customers.map((c) => [c.customerId, c])), [catalog.customers]);
  const byId = useMemo(() => new Map(activeCustomers.map((customer) => [customer.customerId, customer])), [activeCustomers]);
  const requestedCustomer = requestedCustomerId ? byId.get(requestedCustomerId) : undefined;
  const routeIds = useMemo(() => resolveDeliveryPhotoDayCustomerIds(snapshot?.route?.customerIds ?? [], null, byId), [snapshot?.route?.customerIds, byId]);
  const day = snapshot?.day;
  const todayIds = useMemo(() => day?.isOverride
    ? resolveDeliveryPhotoDayCustomerIds(routeIds, day.customerIds, byId) : routeIds, [routeIds, day, byId]);
  const summaries = useMemo(() => new Map(snapshot?.today.customers.map((item) => [item.customerId, item]) ?? []), [snapshot?.today.customers]);
  const completion = useMemo(() => projectDeliveryPhotoCompletion(todayIds,
    (id) => summaries.get(id)?.count ?? 0), [todayIds, summaries]);
  const currentTab = tab ?? (recents.recentCustomers.length ? "recent" : todayIds.length ? "today" : "all");
  const listed = useMemo(() => searching ? searchCustomers(catalog.customers, query)
    : currentTab === "all" ? [...catalog.customers].sort(compareCustomers) : recents.recentCustomers.slice(0, 10),
    [catalog.customers, currentTab, recents.recentCustomers, query, searching]);
  function remember(id: string) {
    // Keep the list under the driver's finger still. New selections in search
    // can join recents without reordering the visible capture targets.
    setTab(currentTab);
    if (searching || currentTab !== "recent" || !recents.recentCustomers.slice(0, 10).some((c) => c.customerId === id)) recents.rememberCustomer(id);
  }
  const history = historyId ? byId.get(historyId) : undefined;
  const capture = (customer: Customer) => { setSaved(null); inputs.current?.openCamera(customer.customerId); };
  const album = (customer: Customer) => { inputs.current?.openAlbum(customer.customerId); };
  const showQueue = (id?: string) => { setFocusJob(id ?? null); setQueue(true); };
  const retry = (jobId: string) => { void uploads.coordinator?.retry(jobId); };
  const globalBlock = uploads.coordinator?.globalCaptureBlockReason();
  const captureBlockReason = (customerId: string) => {
    if (data.authBlocked) return "auth";
    if (catalog.status !== "ready" || !byId.has(customerId)) return "catalog";
    if (!uploads.coordinator) return uploads.storageError ? "reopen" : "opening";
    return uploads.coordinator.captureBlockReason(customerId, globalBlock);
  };
  const captureAvailable = (customerId: string) => captureBlockReason(customerId) === null;
  const captureEntry: DeliveryPhotoCaptureEntryState = requestedCustomer
    ? { status: "ready", customer: requestedCustomer, blocked: captureBlockReason(requestedCustomer.customerId) }
    : { status: catalog.status === "ready" ? "unavailable" : catalog.status };
  const renderRow = (id: string) => {
    const customer = all.get(id); if (!customer) return null;
    const summary = summaries.get(id);
    const upload = uploads.byCustomer.get(id);
    const retryable = upload?.attention?.errorCategory === "retryable" && uploads.coordinator?.canRetry(upload.attention.jobId);
    return <DeliveryPhotoRow key={id} customer={customer} count={summary?.count} latestAt={summary?.latest?.createdAt}
      {...upload} onShowJob={showQueue} blocked={captureBlockReason(id)} inToday={searching && todayIds.includes(id)}
      directions={<DirectionsLink customer={customer} iconOnly className={styles.directions} />}
      onView={() => {
        remember(id);
        if (customer.status === "closed") setPanel({ kind: "detail", id });
        else setHistoryId(id);
      }} onCapture={capture} onRetry={retryable ? retry : undefined} />;
  };
  const again = saved ? byId.get(saved) : undefined;
  const loading = catalog.status === "loading" || (!snapshot && data.loading && !searching && !recents.recentCustomers.length && !tab);
  return <><section ref={root} hidden={galleryOpen} className={styles.workspace} aria-label="납품사진" data-delivery-photo-workspace>
    <WorkspacePhotoToolbar session={session} customers={activeCustomers}
      data={data} catalog={catalog} uploads={uploads} targetVisible={Boolean(requestedCustomer)} onEdit={setEditor} query={query} onQueryChange={setQuery}
      onFocusChange={setFocused} onQueue={() => showQueue()} onPanel={setPanel} onClear={recents.clearRecentCustomers} />
    {requestedCustomerId ? <DeliveryPhotoCaptureEntry state={captureEntry}
      onCamera={() => { if (requestedCustomer) capture(requestedCustomer); }}
      onAlbum={() => { if (requestedCustomer) album(requestedCustomer); }} onReturn={onReturnToCustomer} /> : null}
    {loading
      ? <LoadingStatus className={styles.empty} label="오늘 납품처 불러오는 중" detail="오늘 납품 기록을 확인하고 있습니다." /> : null}
    {!loading && catalog.status === "ready" && <DeliveryPhotoDayLists customers={listed}
      todayIds={todayIds} query={query} tab={currentTab} onTab={setTab} exclude={requestedCustomerId} renderRow={renderRow}
      completed={completion.completedCustomerIds.length} ready={ready} onRegister={() => setPanel({ kind: "register" })}
      onEdit={() => setEditor({ mode: "day" })} />}
    {again && !data.authBlocked && <div className={styles.saved} role="status"><span>{again.name} · 기록 완료</span>
      <button type="button" disabled={!captureAvailable(again.customerId)} onClick={() => capture(again)}>한 장 더</button></div>}
    {onOpenGallery && <Shelf session={session} snapshot={galleryOpen ? null : snapshot} names={all}
      compact={focused || searching} onDenied={data.clear} onOpenGallery={() => {
        if (snapshot && !data.loading) (data.refreshPhotos ?? data.refresh)();
        onOpenGallery();
      }} />}
    {queue && <BottomSheet open title="전송함" onClose={() => setQueue(false)}>
      {uploads.coordinator && uploads.jobs.length ? <DeliveryPhotoUploadPanel coordinator={uploads.coordinator} jobs={uploads.jobs} names={all}
        focusJob={focusJob} onFocused={setFocusJob} /> : <p>보관 중인 사진이 없습니다.</p>}
    </BottomSheet>}
    {editor && ready ? <DeliveryPhotoEditor key={`${editor.mode}:${editor.addId ?? ""}`} mode={editor.mode} session={session} customers={activeCustomers}
      initialIds={editor.mode === "route" ? routeIds : todayIds} initialAddId={editor.addId}
      revision={snapshot?.[editor.mode]?.revision}
      data={data} onClose={() => { const onDone = editor.onDone; setEditor(null); onDone?.(); }} /> : null}
    {history && !data.authBlocked ? <DeliveryPhotoHistoryLoader key={history.customerId}
      customer={history} session={session} sync={data.accept} onClose={() => {
        setHistoryId(null); const follow = afterHistory.current; afterHistory.current = null; follow?.();
      }} actions={<HistoryActions customer={history} albumDisabled={!captureAvailable(history.customerId)} onAlbum={album}
        onDetail={() => { afterHistory.current = () => setPanel({ kind: "detail", id: history.customerId }); }}
        onAdd={ready && !todayIds.includes(history.customerId)
          ? () => { afterHistory.current = () => setEditor({ mode: "day", addId: history.customerId }); } : undefined} />} /> : null}
    {panel && CustomerPanels && catalog.status === "ready" && <CustomerPanels session={session} panel={panel} catalog={catalog}
      rememberCustomer={remember} onRecord={onRecordPhoto} onClose={() => setPanel(null)} />}
    {Inputs && <Inputs ref={inputs} coordinator={uploads.coordinator} jobs={uploads.jobs} names={byId} onSelected={remember} canSelect={captureAvailable} />}
  </section>{galleryOpen && onReturnToCustomer && <WorkspacePhotoGallery session={session} catalog={catalog} data={data} onBack={onReturnToCustomer} />}</>;
}
