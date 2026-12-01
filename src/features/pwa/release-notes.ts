export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-01.2",
  date: "2026-12-01",
  changes: [
    { title: "재고 목록에서 확인 날짜를 볼 수 있어요", text: "실사를 마친 품목에 확인한 날짜가 표시돼요. 전체 목록에서는 해당 품목의 보관 장소를 모두 확인한 날짜가 보여요." },
  ],
};
