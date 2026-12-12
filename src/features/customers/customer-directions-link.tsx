import type { MouseEvent } from "react";
import { Icon } from "@/components/ui/icon";
import type { Customer } from "@/domain/customer";
import { customerDirectionsHref, preloadCustomerDirections, openCustomerDirections, watchCustomerDirections } from "./customer-directions";

export function confirmClosedCustomer(event: MouseEvent<HTMLAnchorElement>, customer: Pick<Customer, "name" | "status">) {
  event.stopPropagation();
  if (customer.status === "closed" && !window.confirm(`${customer.name}은(는) 폐업 처리된 거래처입니다. 계속 진행할까요?`)) event.preventDefault();
}

export function CustomerCardDirectionsLink({ customer, className, disabledClassName = className, label = "길안내", iconOnly = false }: {
  customer: Customer; className?: string | undefined; disabledClassName?: string | undefined; label?: string; iconOnly?: boolean;
}) {
  const href = customerDirectionsHref(customer);
  if (!href && iconOnly) return <span className={disabledClassName} aria-hidden="true" />;
  if (!href) return <span className={disabledClassName} aria-disabled="true"><Icon name="route" size={18} />주소 미등록</span>;
  const open = (event: MouseEvent<HTMLAnchorElement>) => { confirmClosedCustomer(event, customer); void openCustomerDirections(event, customer); };
  const prepare = () => preloadCustomerDirections(customer);
  return <a ref={(anchor) => watchCustomerDirections(anchor, customer)} className={className} href={href} target="_blank" rel="noopener noreferrer" onFocus={prepare} onPointerDown={prepare} data-directions-version={`${customer.customerId}:${customer.revision}`}
    aria-label={label === "길안내" ? `${customer.name} 납품지 길안내` : label} onClick={open}
    onAuxClick={(event) => { if (event.button === 1) open(event); }}>
    {iconOnly ? <svg aria-hidden="true" viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor"
      strokeWidth="1.85" strokeLinejoin="round"><path d="m21 3-7 18-2.5-8.5L3 10 21 3Z" /></svg>
      : <><Icon name="route" size={18} />{label}</>}
  </a>;
}
export default CustomerCardDirectionsLink;
