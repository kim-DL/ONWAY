export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-03.2",
  date: "2026-12-03",
  changes: [
    { title: "재고를 변경한 직원이 보여요", text: "새 재고 알림과 재고 알림함에서 입고·출고·조정을 한 직원 이름을 확인할 수 있어요." },
  ],
};
