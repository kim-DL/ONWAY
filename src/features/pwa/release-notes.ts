export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.6",
  date: "2026-11-29",
  changes: [
    { title: "박스 수와 낱개를 연달아 입력해요", text: "입고·출고·조정에서 박스 수 다음에 낱개를 입력해요. 박스당 수량은 오른쪽 끝에서 확인하거나 바꿀 수 있어요." },
  ],
};
