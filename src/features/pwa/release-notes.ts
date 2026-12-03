export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-03.4",
  date: "2026-12-03",
  changes: [
    { title: "납품사진 갤러리와 영업 화면의 조회를 줄였어요", text: "사진과 영업 목록을 확인할 때 이미 받은 데이터를 재사용하고 CSV 미리보기를 가볍게 처리해요." },
  ],
};
