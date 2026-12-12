export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-12.3",
  date: "2026-12-12",
  changes: [
    { title: "카카오맵 길안내가 빨라졌어요", text: "휴대폰에서 화면에 보이는 납품처의 주소를 미리 확인해요. 길안내를 누르면 연결 상태가 바로 보여요." },
  ],
};
