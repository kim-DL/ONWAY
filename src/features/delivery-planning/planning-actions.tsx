"use client";
import { useBottomSheetClose } from "@/components/ui/bottom-sheet";
import { Icon } from "@/components/ui/icon";
import styles from "./entry.module.css";

const groups = [
  { title: "목록 편집", actions: [
    { id: "day", icon: "calendar", title: "오늘 납품처", hint: "업체 추가·제외 및 순서 편집" },
    { id: "saved", icon: "clipboard", title: "내 납품처", hint: "앞으로 사용할 기본 목록 편집" },
  ] },
  { title: "납품 준비", actions: [
    { id: "invoice", asset: "/ui/delivery-invoice-stack.svg", title: "송장 사진으로 등록", hint: "사진 속 업체를 오늘 목록에 추가" },
    { id: "route", asset: "/ui/delivery-smart-route.svg", title: "인공지능 경로 추천", hint: "이동 경로를 바탕으로 순서 추천" },
  ] },
  { title: "거래처 관리", actions: [
    { id: "directory", icon: "building", title: "전체보기", hint: "지역별 거래처 찾기" },
    { id: "register", icon: "plus", title: "거래처 등록", hint: "새 거래처 정보 입력" },
    { id: "queue", icon: "images", title: "촬영 사진과 저장 상태", hint: "전송 확인 및 재시도" },
    { id: "clear", icon: "clock", title: "기록 지우기", hint: "최근 거래처 목록만 비우기" },
  ] },
] as const;
export type Tool = typeof groups[number]["actions"][number]["id"];

export default function PlanningActions({ onChoose, ready, catalogReady }: { onChoose: (tool: Tool) => void; ready: boolean; catalogReady: boolean }) {
  const close = useBottomSheetClose();
  return <div className={styles.tools}>{groups.map((group) => <div key={group.title} className={styles.group}>
    <h3>{group.title}</h3>
    {group.actions.map((action) => <button key={action.id} type="button" aria-label={action.title}
      disabled={group.title === "거래처 관리" ? action.id !== "queue" && !catalogReady : !ready}
      onClick={() => { onChoose(action.id); close?.(); }}>
      <span className={styles.icon}>{"asset" in action
        ?
        // eslint-disable-next-line @next/next/no-img-element -- Presized local SVG.
        <img src={action.asset} width={26} height={26} alt="" />
        : <Icon name={action.icon} size={22} />}</span>
      <span><strong>{action.title}</strong><small>{action.hint}</small></span>
      <Icon name="chevron-right" size={16} />
    </button>)}
  </div>)}</div>;
}
