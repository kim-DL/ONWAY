export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-12.2",
  date: "2026-12-12",
  changes: [
    { title: "거래처 화면에 아침 하늘빛을 담았어요", text: "상단부터 갤러리까지 배경색이 부드럽게 이어져요. 촬영 버튼과 납품처 관리 메뉴는 같은 자리에 있어요." },
  ],
};
