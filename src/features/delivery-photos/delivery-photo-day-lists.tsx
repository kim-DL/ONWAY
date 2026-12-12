"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Customer } from "@/domain/customer";
import styles from "./photo.module.css";

const tabs = { recent: "최근 거래처", today: "오늘 납품처", all: "전체" };
type Tab = keyof typeof tabs;
export default function DeliveryPhotoDayLists({ customers, todayIds, query, tab, onTab, exclude, renderRow,
  completed, ready, onRegister, onEdit }: {
  customers: readonly Customer[]; todayIds: readonly string[];
  query: string; tab: Tab; onTab: (value: Tab) => void; exclude: string | undefined;
  renderRow: (id: string) => ReactNode; completed: number; ready: boolean; onRegister: () => void; onEdit: () => void;
}) {
  const searching = Boolean(query.trim());
  const [limit, setLimit] = useState(32);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [tab, query]);
  const { rows, targetOnly } = useMemo(() => {
    const ids = !searching && tab === "today" ? todayIds : customers.map(c => c.customerId);
    return { rows: ids.filter(id => id !== exclude), targetOnly: ids.length === 1 && ids[0] === exclude };
  }, [customers, todayIds, searching, tab, exclude]);
  const showAll = tab === "today" && !searching;
  const total = todayIds.length;
  return <>
    <div className={styles.tabs}>
      {searching ? <span role="status">검색 결과 {rows.length}곳</span>
        : (Object.keys(tabs) as Tab[]).map(id => <button type="button" key={id} aria-pressed={tab === id}
          onClick={() => { setLimit(32); onTab(id); }}>{tabs[id]}</button>)}
      {searching || tab === "all" ? <button type="button" onClick={onRegister}>{searching ? "거래처 등록" : "등록"}</button>
        : tab === "today" && <button type="button" disabled={!ready} onClick={onEdit}>편집</button>}
    </div>
    {showAll && total > 0 && <div className={styles.progress}>
      <span role="status">남음 {total - completed}곳 · 기록완료 {completed}곳</span>
      <progress aria-label="오늘 사진 기록" value={completed} max={total} />
    </div>}
    <div ref={scroller} role="region" className={styles.scroll} data-photo-list={searching ? "search" : tab}
      aria-label={searching ? "거래처 검색 결과" : tabs[tab] + " 목록"}>
      {rows.length ? <ul className={styles.list}>{rows.slice(0, showAll ? rows.length : limit).map(renderRow)}</ul>
        : <div className={styles.empty}>
          <p>{targetOnly ? "선택한 거래처가 위에 표시되어 있어요." : searching ? "일치하는 거래처가 없습니다." : showAll ? "오늘 납품처가 비어 있어요."
            : tab === "recent" ? "최근 본 거래처가 없어요." : "등록된 거래처가 없습니다."}</p>
          {!searching && tab !== "all" && <button type="button" onClick={() => onTab("all")}>전체 거래처 보기</button>}
        </div>}
      {!showAll && rows.length > limit && <button className={styles.load} type="button" onClick={() => setLimit(n => n + 32)}>거래처 더 보기</button>}
    </div>
  </>;
}
