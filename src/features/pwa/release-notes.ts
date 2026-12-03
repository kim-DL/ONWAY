export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-03.3",
  date: "2026-12-03",
  changes: [
    { title: "거래처 목록을 가볍게 갱신해요", text: "거래처와 납품사진 화면은 변경이 있을 때만 거래처 목록을 다시 받아요. 재고 알림도 변경된 품목만 확인해요." },
  ],
};
