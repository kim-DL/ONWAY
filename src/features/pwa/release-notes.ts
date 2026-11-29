export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.3",
  date: "2026-11-29",
  changes: [
    { title: "스캔한 사진을 제품 사진으로 저장", text: "AI 스캔으로 새 품목을 등록하면 첫 제품 사진이 함께 저장돼요. 촬영 사진을 펼쳐 다른 사진으로 바꾸거나 선택을 해제할 수 있어요." },
  ],
};
