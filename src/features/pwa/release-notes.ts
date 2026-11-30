export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-30.6",
  date: "2026-11-30",
  changes: [
    { title: "재고와 학교를 더 빠르게 찾아요", text: "재고 목록을 갱신하거나 오타가 있는 학교명을 검색할 때 대기 시간을 줄였어요." },
    { title: "납품사진 전송 준비가 가벼워졌어요", text: "사진을 전송하거나 열 때 같은 사진 데이터를 반복해서 읽는 작업을 줄였어요." },
  ],
};
