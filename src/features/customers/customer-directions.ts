import type { Customer, CustomerPoint } from "@/domain/customer";
import type { MouseEvent } from "react";
import { registeredCustomerAddress } from "./customer-address";

type Addresses = Pick<Customer, "deliveryAddress" | "officialAddress">;
type DirectionCustomer = Addresses & Pick<Customer, "name" | "customerId" | "revision">;
const loadDirections = () => import("./customer-directions-repository");
const mobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let cancelMobile: (() => void) | undefined;

export function watchCustomerDirections(anchor: HTMLAnchorElement | null, customer: Customer) {
  if (!anchor || customer.status !== "active" || !mobileDevice() || !window.IntersectionObserver) return;
  let cancelled = false;
  let stop: (() => void) | undefined;
  void loadDirections().then((api) => {
    if (!cancelled) stop = api.watchDestination(anchor, registeredCustomerAddress(customer), customer, () => cancelMobile?.());
  }).catch(() => undefined);
  return () => { cancelled = true; stop?.(); };
}

/** The normal anchor fallback searches the displayed address, never a stale pin or a shop name. */
export function customerDirectionsHref(customer: Addresses): string | null {
  const address = registeredCustomerAddress(customer);
  return address ? `https://map.kakao.com/link/search/${encodeURIComponent(address)}` : null;
}

export function preloadCustomerDirections(customer: Customer) {
  const address = registeredCustomerAddress(customer);
  if (address && customer.status === "active") void loadDirections()
    .then((api) => api.resolveDirectionsPoint(address, customer)).catch(() => undefined);
}
export async function openCustomerDirections(event: MouseEvent<HTMLAnchorElement>, customer: DirectionCustomer,
  resolve?: (address: string, popup: Window | null) => Promise<CustomerPoint | null>) {
  if (event.defaultPrevented || event.button > 1) return;
  event.preventDefault();
  const anchor = event.currentTarget;
  if (anchor.ariaBusy === "true") return;
  const originalHref = anchor.href;
  const version = anchor.dataset.directionsVersion;
  const mobile = mobileDevice();
  let status: HTMLElement | undefined;
  const finish = () => {
    if (mobile && cancelMobile !== finish) return;
    if (mobile) cancelMobile = undefined;
    anchor.ariaBusy = null;
    status?.remove();
  };
  const current = () => (!mobile || cancelMobile === finish) && anchor.isConnected && anchor.href === originalHref && anchor.dataset.directionsVersion === version;
  anchor.ariaBusy = "true";
  // Reserve the window during the user's gesture so async geocoding does not trigger a popup block.
  let popup: Window | null = null;
  try {
    if (mobile) {
      cancelMobile?.();
      cancelMobile = finish;
      status = document.createElement("span");
      status.setAttribute("role", "status");
      status.className = "directions-progress";
      status.textContent = "카카오맵 연결 중";
      (anchor.closest("dialog") ?? document.body).append(status);
    } else popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    const navigation = await loadDirections();
    await navigation.navigateToCustomer(customer, registeredCustomerAddress(customer), popup, mobile, current, resolve);
  } catch {
    popup?.close();
    if (current()) window.alert("주소를 확인하지 못했어요. 인터넷 연결과 등록 주소를 확인한 뒤 다시 시도해주세요.");
  } finally { finish(); }
}
