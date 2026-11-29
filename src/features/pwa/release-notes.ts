export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-11-29.2",
  date: "2026-11-29",
  changes: [
    { title: "휴대폰 카메라로 제품 등록", text: "제품이나 라벨을 찍으면 AI가 읽은 품목명·규격·원산지를 등록 화면에 채워요." },
    { title: "유통기한 사진 입력", text: "날짜 칸의 달력 옆 카메라를 눌러 포장에 찍힌 기한을 읽을 수 있어요. 입력된 날짜를 확인한 뒤 저장해주세요." },
  ],
};
