export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-12.4",
  date: "2026-12-12",
  changes: [
    { title: "유통기한만 바로 찍을 수 있어요", text: "AI 스캔에서 날짜만 촬영하거나 제품 사진에 함께 찍힌 기한을 확인해 적용하세요. 기존 품목과 이번 입고 장소도 대조할 수 있어요." },
    { title: "재고조사일에 실사 모드가 자동으로 켜져요", text: "마지막 확인일을 계속 볼 수 있어요. 미확인 품목을 모아 보고 기한별 수량이 다르면 바로 조정하세요." },
  ],
};
