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
    { title: "보고 있는 화면으로 스캔", text: "세로 화면에서 포장을 크게 비추고 바로 촬영하세요. 화면을 멈춰 글씨를 확인한 뒤 읽거나 기본 카메라로 찍을 수 있어요." },
    { title: "사진으로 기존 품목 찾기", text: "포장의 로고·맛·내용량으로 비슷한 등록 품목을 찾아요. 표시된 제조원이 등록 목록과 일치하면 초안에 채워요." },
  ],
};
