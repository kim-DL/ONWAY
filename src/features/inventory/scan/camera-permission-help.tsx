import styles from "./camera.module.css";

export default function CameraPermissionHelp() {
  return <details className={styles.permissionHelp}>
    <summary>카메라 권한 설정 방법</summary>
    <ul>
      <li><strong>안드로이드 Chrome</strong> 설정 → 사이트 설정 → 카메라에서 급식길을 선택하고 허용하세요.</li>
      <li><strong>아이폰 Safari</strong> 급식길을 연 뒤 페이지 메뉴의 웹사이트 설정에서 카메라를 허용하세요.</li>
    </ul>
    <p>휴대전화에서 카메라 접근을 꺼 두었다면 기기 설정도 확인해주세요. 돌아와서 ‘카메라 다시 열기’를 누르면 돼요.</p>
  </details>;
}
