export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.5",
  date: "2026-11-30",
  changes: [
    { title: "유통기한 카메라가 날짜에 집중해요", text: "유통기한 옆 카메라로 포장의 날짜를 찍어주세요. 기한이 명확하면 입력하고, 기한 표시가 없는 날짜는 확인 후 적용할 수 있어요." },
  ],
};
