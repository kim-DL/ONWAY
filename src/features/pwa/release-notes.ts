export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.4",
  date: "2026-11-29",
  changes: [
    { title: "새 로고 모션으로 시작해요", text: "급식길을 열면 온누리종합식품 로고가 완성된 뒤 첫 화면으로 이어져요." },
    { title: "제품등록 버튼 하나로", text: "재고 화면 오른쪽 아래의 제품등록을 누르면 직접 입력과 AI 스캔 등록을 선택할 수 있어요." },
  ],
};
