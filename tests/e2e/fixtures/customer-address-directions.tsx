import { createRoot } from "react-dom/client";
import { CustomerCard, CustomerCardDirectionsLink } from "../../../src/features/customers/customer-card";
import { CustomerDirectionsLink } from "../../../src/features/customers/customer-detail";
import { DeliveryPhotoRow } from "../../../src/features/delivery-photos/delivery-photo-row";
import styles from "../../../src/features/delivery-photos/photo.module.css";
import { customerSchema } from "../../../src/domain/customer";
const customer = customerSchema.parse({ customerId: "fixture", companyId: "onnuri", name: "예시식품", normalizedName: "예시식품", choseongName: "ㅇㅅㅅㅍ",
  district: "대덕구", administrativeDong: "", officialAddress: "예전동 1", deliveryAddress: "대전 대덕구 예시로 38", deliveryPoint: { latitude: 37.1, longitude: 128.2 },
  accessPassword: "", accessPasswordState: "none", deliveryLocationDescription: "", contacts: [], status: "active", noticeType: "none", changeNote: "", revision: 1,
  createdAt: "2026-11-07T00:00:00Z", updatedAt: "2026-11-07T00:00:00Z", createdBy: "fixture", updatedBy: "fixture" });
const params = new URLSearchParams(location.search);
// Mount each surface independently so a second link cannot prepare the tested destination.
createRoot(document.getElementById("root")!).render(<main>
  <h1>주소 길안내 검증</h1>
  {params.has("photo") ? <section aria-label="납품사진" className={styles.workspace} data-delivery-photo-workspace>
    <ul className={styles.list}><DeliveryPhotoRow customer={customer} blocked={null}
      onView={() => undefined} onCapture={() => undefined}
      directions={<CustomerCardDirectionsLink customer={customer} iconOnly className={styles.directions} />} /></ul>
  </section> : params.has("detail")
    ? <section aria-label="상세 화면"><CustomerDirectionsLink customer={{ ...customer, deliveryPoint: null }} /></section>
    : <section aria-label="목록 카드"><CustomerCard customer={customer} onSelect={() => undefined} /></section>}
</main>);
