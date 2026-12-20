export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-20.1",
  date: "2026-12-20",
  changes: [
    { title: "거래처 목록이 더 빨리 열려요", text: "거래처 모드를 처음 열 때 목록과 최신 변경 정보를 한 번에 불러와 기다리는 시간을 줄였어요." },
    { title: "재고 품목을 더 빨리 확인할 수 있어요", text: "재고 버튼을 누르면 바로 화면을 준비해 첫 품목이 더 빨리 보여요. 검색과 입출고는 그대로 이용하세요." },
  ],
};
