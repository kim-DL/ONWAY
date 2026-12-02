export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-03.1",
  date: "2026-12-03",
  changes: [
    { title: "새 재고 알림에 소리가 나요", text: "급식길 창을 사용 중이면 새 재고 변경을 짧은 소리로 알려드려요. 지난 기록이나 다른 창을 보고 있을 때는 앱 소리가 나지 않아요." },
  ],
};
