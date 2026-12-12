"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { BottomSheet } from "@/components/ui/bottom-sheet";
import fieldList from "@/components/ui/field-list.module.css";
import { GlassButton } from "@/components/ui/glass-button";
import { Icon } from "@/components/ui/icon";
import { LoadingStatus } from "@/components/ui/loading-status";
import { searchInputProps } from "@/components/ui/search-input-props";
import { useToast } from "@/components/ui/toast";
import type { Customer } from "@/domain/customer";
import type { AuthenticatedSession } from "@/features/auth/auth-context";
import { useTimeGreeting } from "@/features/app-shell/time-greeting";
import { useInitialWorkspaceStartedAt } from "@/features/app-shell/initial-workspace-timing";
import { rememberWorkspaceScroll } from "@/lib/workspace-scroll-memory";

import { CustomerCard, RecentCustomerCard } from "./customer-card";
import { CustomerDetail } from "./customer-detail";
import { CustomerDirectory } from "./customer-directory";
import { CustomerCatalogFreshness } from "./customer-catalog-freshness";
import { CustomerHome } from "./customer-home";
import { searchCustomers } from "./customer-search";
import { readCustomerWorkspaceSnapshot, updateCustomerWorkspaceUi } from "./customer-workspace-snapshot";
import { useRecentCustomers } from "./use-recent-customers";
import { customerHomeRecents } from "./recent-customer-history";
import type { DeliveryPhotoEntry } from "@/features/app-shell/customer-photo-entry";
import { useCustomers } from "./use-customers";
import styles from "./customer.module.css";

const CustomerEditor = dynamic(() => import("./customer-editor"), {
  loading: () => <BottomSheet open title="거래처 정보" onClose={() => undefined} dismissible={false}><LoadingStatus label="입력 화면 여는 중" /></BottomSheet>,
});

export function CustomerWorkspace(props: React.ComponentProps<typeof DirectoryHome> | React.ComponentProps<typeof PhotoCustomerPanels>) {
  return "panel" in props ? <PhotoCustomerPanels {...props} /> : <DirectoryHome {...props} />;
}

function DirectoryHome({ session, requestedCustomerId, onOpenDeliveryPhotos }: {
  session: AuthenticatedSession; requestedCustomerId: string | null;
  onOpenDeliveryPhotos?: ((entry?: DeliveryPhotoEntry) => void) | undefined;
}) {
  const sessionKey = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;
  const initialSnapshot = readCustomerWorkspaceSnapshot(sessionKey);
  const greeting = useTimeGreeting();
  const [query, setQuery] = useState(initialSnapshot.ui.query);
  const [searchOpen, setSearchOpen] = useState(initialSnapshot.ui.searchOpen);
  const [limit, setLimit] = useState(initialSnapshot.ui.limit);
  function changeQuery(value: string) { setQuery(value); setLimit(32); }
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreSearchFocus = useRef(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const [selectedId, setSelectedId] = useState(requestedCustomerId);
  const [editing, setEditing] = useState<Customer | "new" | null>(null);
  const clearSensitiveState = useCallback(() => { setSelectedId(null); setEditing(null); setQuery(""); setLimit(32); setDirectoryOpen(false); }, []);
  const catalog = useCustomers(session, clearSensitiveState);
  const startedAt = useInitialWorkspaceStartedAt(catalog.status === "loading");
  const { recentCustomers, rememberCustomer, clearRecentCustomers, ready: recentsReady } = useRecentCustomers(session, catalog.customers);
  const homeRecentCustomers = customerHomeRecents(recentCustomers);
  const results = useMemo(() => searchCustomers(catalog.customers, query), [catalog.customers, query]);
  useEffect(() => {
    updateCustomerWorkspaceUi(sessionKey, { query, searchOpen, limit });
  }, [sessionKey, query, searchOpen, limit]);
  useLayoutEffect(() => {
    const scroller = workspaceRef.current?.closest(".workspace-content") as HTMLElement | null;
    if (!scroller) return;
    return rememberWorkspaceScroll(scroller, readCustomerWorkspaceSnapshot(sessionKey).ui.scrollTop,
      (scrollTop) => updateCustomerWorkspaceUi(sessionKey, { scrollTop }));
  }, [sessionKey]);
  useEffect(() => {
    if (searchOpen) {
      searchRef.current?.focus({ preventScroll: true });
      searchRef.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    } else if (restoreSearchFocus.current) {
      restoreSearchFocus.current = false;
      searchTriggerRef.current?.focus({ preventScroll: true });
    }
  }, [searchOpen]);
  const closeSearch = () => {
    searchRef.current?.blur();
    restoreSearchFocus.current = true;
    changeQuery("");
    setSearchOpen(false);
  };
  const openCustomer = (customerId: string) => {
    rememberCustomer(customerId);
    setSelectedId(customerId);
  };
  return <section ref={workspaceRef} className={`shell-page ${styles.workspace}`} aria-labelledby="customer-heading" data-customer-workspace data-search-open={searchOpen || undefined}>
    <CustomerHome greeting={`${session.displayName}님, ${greeting}.`} searchTriggerRef={searchTriggerRef} onOpenSearch={() => setSearchOpen(true)} onOpenDirectory={() => setDirectoryOpen(true)} onRegister={() => setEditing("new")} registerDisabled={catalog.status !== "ready"}
      onOpenDeliveryPhotos={onOpenDeliveryPhotos ? () => onOpenDeliveryPhotos() : undefined}
      searchContent={searchOpen ? <div className={styles.searchPanel}>
        <label className={styles.search}><Icon name="search" size={22} /><input {...searchInputProps} name="customer-query" ref={searchRef} value={query} onChange={(event) => changeQuery(event.target.value)} onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") { event.preventDefault(); closeSearch(); }
        }} placeholder="거래처명 · 초성 검색" aria-label="거래처명 또는 초성 검색" />{query ? <button type="button" className={styles.iconButton} onClick={() => { changeQuery(""); searchRef.current?.focus(); }} aria-label="검색어 지우기"><Icon name="close" size={18} /></button> : null}</label>
        <button type="button" className={styles.searchClose} onClick={closeSearch} aria-label="검색 닫기">닫기</button>
      </div> : undefined} />
    {catalog.status === "error" ? <div className={styles.empty} role="alert"><Icon name="wifi-off" size={26} /><p>{catalog.message}</p><GlassButton compact onClick={catalog.retry}>다시 불러오기</GlassButton></div>
      : catalog.status === "loading" ? <LoadingStatus className={styles.empty} label="거래처 불러오는 중" detail="거래처 목록을 확인하고 있습니다." startedAt={startedAt} />
        : <><CustomerCatalogFreshness freshness={catalog.freshness} onRetry={catalog.retry} />{!query.trim() ? <section className={styles.recentSection} aria-labelledby="customer-recents-heading" data-customer-recents>
          <header className={styles.recentHeading}><h2 id="customer-recents-heading">최근 검색 거래처</h2>{recentCustomers.length ? <button type="button" className={styles.textButton} onClick={() => { if (window.confirm("최근 검색한 거래처 기록을 지울까요? 거래처 정보는 삭제되지 않습니다.")) clearRecentCustomers(); }}>기록 지우기</button> : null}</header>
          {!recentsReady ? <p className={styles.resultCount} role="status">최근 거래처 확인 중</p> : homeRecentCustomers.length ? <ul className={`${fieldList.list} ${styles.recentList}`}>{homeRecentCustomers.map((customer) => <li key={customer.customerId}>
            <RecentCustomerCard customer={customer} onSelect={() => openCustomer(customer.customerId)} />
          </li>)}</ul> : <button type="button" className={styles.recentEmpty} onClick={() => { setSearchOpen(true); searchRef.current?.focus(); }}>
            <span className={styles.recentIcon} aria-hidden="true"><Icon name="clock" size={23} /></span>
            <span><strong>자주 찾는 거래처로 더 빠르게</strong><span>검색 후 선택한 거래처 10곳이 여기에 모여요.</span></span>
            <Icon name="chevron-right" size={17} />
          </button>}
        </section>
          : <><div className={styles.resultsHeading}><p className={styles.resultCount} role="status">검색 결과 <strong>{results.length}</strong>곳</p><button type="button" className={styles.textButton} onClick={() => changeQuery("")}>최근 거래처</button></div>{results.length ? <ul className={`${fieldList.list} ${styles.results}`}>{results.slice(0, limit).map((customer) => <li key={customer.customerId}><CustomerCard customer={customer} onSelect={() => openCustomer(customer.customerId)} /></li>)}</ul> : <div className={styles.empty}><Icon name="search" size={25} /><h2>등록된 거래처를 찾을 수 없습니다.</h2><p>거래처명의 일부나 초성으로 다시 찾아보세요.</p></div>}{results.length > limit ? <GlassButton onClick={() => setLimit((value) => value + 32)}>거래처 더 보기</GlassButton> : null}</>}</>}
    <CustomerSheets session={session} catalog={catalog} directoryOpen={directoryOpen} selectedId={selectedId} editing={editing}
      setDirectoryOpen={setDirectoryOpen} setSelectedId={setSelectedId} setEditing={setEditing} rememberCustomer={rememberCustomer}
      onOpenDeliveryPhotos={onOpenDeliveryPhotos} />
  </section>;
}

export type CustomerPanel = { kind: "register" | "directory" } | { kind: "detail"; id: string };

export function PhotoCustomerPanels({ session, catalog, panel, onClose, rememberCustomer, onRecord }: {
  session: AuthenticatedSession; catalog: ReturnType<typeof useCustomers>; panel: CustomerPanel; onClose: () => void;
  rememberCustomer: (id: string) => void; onRecord?: ((entry: DeliveryPhotoEntry) => void) | undefined;
}) {
  const [selectedId, setSelectedId] = useState(panel.kind === "detail" ? panel.id : null);
  const [editing, setEditing] = useState<Customer | "new" | null>(panel.kind === "register" ? "new" : null);
  return <CustomerSheets session={session} catalog={catalog} directoryOpen={panel.kind === "directory"}
    selectedId={selectedId} editing={editing} setDirectoryOpen={onClose}
    setSelectedId={(id) => { setSelectedId(id); if (!id && panel.kind !== "directory") onClose(); }}
    setEditing={setEditing} onCancelRegister={onClose}
    rememberCustomer={rememberCustomer} onOpenDeliveryPhotos={onRecord} />;
}

function CustomerSheets({ session, catalog, directoryOpen, selectedId, editing, setDirectoryOpen, setSelectedId, setEditing, rememberCustomer, onOpenDeliveryPhotos, onCancelRegister }: {
  session: AuthenticatedSession; catalog: ReturnType<typeof useCustomers>; directoryOpen: boolean; selectedId: string | null;
  editing: Customer | "new" | null; setDirectoryOpen: (value: boolean) => void; setSelectedId: (id: string | null) => void;
  setEditing: (value: Customer | "new" | null) => void; rememberCustomer: (id: string) => void;
  onOpenDeliveryPhotos?: ((entry: DeliveryPhotoEntry) => void) | undefined;
  onCancelRegister?: () => void;
}) {
  const sessionKey = `${session.uid}:${session.claims.sessionVersion}:${session.claims.permissionsVersion}`;
  const { showToast } = useToast();
  const selected = selectedId && catalog.status === "ready" ? catalog.customers.find((customer) => customer.customerId === selectedId) : undefined;
  const openCustomer = (id: string) => { rememberCustomer(id); setSelectedId(id); };
  return <>
    {directoryOpen ? <CustomerDirectory sessionKey={sessionKey} customers={catalog.customers} status={catalog.status} message={catalog.message} freshness={catalog.freshness} onRetry={catalog.retry} onSelect={openCustomer} onClose={() => setDirectoryOpen(false)} /> : null}
    {selected && !editing ? <CustomerDetail key={selected.customerId} customer={selected} session={session} onClose={() => setSelectedId(null)} onEdit={() => setEditing(selected)}
      onRecordPhoto={onOpenDeliveryPhotos ? () => onOpenDeliveryPhotos({ customerId: selected.customerId }) : undefined} /> : null}
    {editing && catalog.canRetainDraft ? <CustomerEditor key={editing === "new" ? "new" : `${editing.customerId}:${editing.revision}`} customer={editing === "new" ? null : editing} refreshMessage={catalog.status === "error" || catalog.freshness === "stale-error" ? "목록 갱신이 지연되고 있어요. 작성 중인 내용은 유지됩니다." : ""} onClose={() => { setEditing(null); if (editing === "new") onCancelRegister?.(); }} onSaved={(customer) => { catalog.accept(customer); setSelectedId(customer.customerId); setEditing(null); rememberCustomer(customer.customerId); catalog.retry(); showToast("거래처 정보를 저장했어요.", "success"); }} /> : null}
  </>;
}
