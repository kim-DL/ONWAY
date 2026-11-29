export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.5",
  date: "2026-11-29",
  changes: [
    { title: "시작 화면에서 이전 로고를 없앴어요", text: "급식길을 열면 새 로고 모션이 한 번 재생돼요. 홈 화면 앱 아이콘도 같은 도안으로 바뀌어요." },
  ],
};
