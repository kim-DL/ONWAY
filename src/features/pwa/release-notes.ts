export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-24.1",
  date: "2026-12-24",
  changes: [
    { title: "시작 애니메이션이 1초로 짧아졌어요", text: "온누리종합식품 로고가 1초 동안 나타난 뒤 앱이 준비되는 대로 다음 화면이 열려요." },
  ],
};
