export interface AppReleaseNotes {
  id: string;
  date: string;
  changes: readonly { title: string; text: string }[];
}

// A waiting worker must describe its own build, including when two releases
// arrive before a device reopens the app.
export const releaseNotesRequest = "ONNURIWAY_RELEASE_NOTES";
export const appRelease: AppReleaseNotes = {
  id: "2026-12-12.1",
  date: "2026-12-12",
  changes: [
    { title: "거래처에서 바로 촬영해요", text: "행정동과 출입비번을 확인하고 거래처 옆 카메라를 누르세요. 오늘 등록한 사진은 아래 갤러리에서 볼 수 있어요." },
    { title: "납품처 관리가 검색창 옆으로 옮겨졌어요", text: "오른쪽 메뉴에서 거래처를 등록하거나 오늘 납품처와 순서를 편집할 수 있어요." },
  ],
};
