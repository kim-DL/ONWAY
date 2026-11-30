export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.1",
  date: "2026-11-30",
  changes: [
    { title: "급식길 시작 영상이 바뀌었어요", text: "급식길을 열면 파랑·초록 선이 왼쪽부터 뻗어 세 물결을 그려요." },
  ],
};
