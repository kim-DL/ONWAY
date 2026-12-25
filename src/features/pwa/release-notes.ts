export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-25.1",
  date: "2026-12-25",
  changes: [
    { title: "모드 선택 버튼 아래 선을 없앴어요", text: "학교·영업·재고 화면에서도 거래처 화면처럼 버튼 아래 구분선이 보이지 않아요." },
  ],
};
