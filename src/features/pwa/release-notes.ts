export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.2",
  date: "2026-11-30",
  changes: [
    { title: "시작 화면이 간결해졌어요", text: "급식길을 열면 로고 영상과 회사명만 보여요." },
  ],
};
