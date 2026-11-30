export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.3",
  date: "2026-11-30",
  changes: [
    { title: "재고 목록에 상태 배지를 추가했어요", text: "이번 주에 확인한 품목과 재고가 없는 품목을 한눈에 구분할 수 있어요." },
  ],
};
