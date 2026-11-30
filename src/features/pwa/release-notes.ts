export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.4",
  date: "2026-11-30",
  changes: [
    { title: "재고 이력에 처리 직원이 표시돼요", text: "입고·출고·실사 기록에서 작업 시간과 함께 처리한 직원의 이름을 확인할 수 있어요." },
  ],
};
