export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.1",
  date: "2026-11-29",
  changes: [
    { title: "카메라를 켠 채 제품 인식", text: "비추며 AI 인식을 누르면 선명한 장면 한 장을 읽고 제품 후보를 보여줘요. 카메라의 줌과 초점을 사용하거나 기본 카메라로 찍을 수 있어요." },
    { title: "사진으로 기존 품목 찾기", text: "포장의 로고·맛·내용량으로 비슷한 등록 품목을 찾아요. 표시된 제조원이 등록 목록과 일치하면 초안에 채워요." },
  ],
};
