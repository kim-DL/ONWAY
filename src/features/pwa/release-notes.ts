export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-01.1",
  date: "2026-12-01",
  changes: [
    { title: "거래처 전경사진을 크게 볼 수 있어요", text: "납품사진처럼 두 손가락으로 확대하고, 사진을 끌어 건물과 출입구를 확인하세요." },
  ],
};
