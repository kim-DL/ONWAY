// getDocs joins an existing identical SDK target. Keeping the target briefly
// across screen transitions lets Firestore deliver changes instead of a new scan.
const targets = new Map<string, () => void>();
let owner = "";
let users = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function clearSalesTargets() {
  clearTimeout(expiry);
  for (const stop of targets.values()) stop();
  targets.clear();
  owner = "";
  users = 0;
}

export function retainSalesTargets(session: string) {
  if (owner !== session) clearSalesTargets();
  owner = session;
  users++;
  clearTimeout(expiry);
  return () => {
    if (owner === session && --users === 0) expiry = setTimeout(clearSalesTargets, 60_000);
  };
}

export function pruneSalesTargets(session: string, keep: Set<string>) {
  if (owner !== session) return;
  for (const [key, stop] of targets) if (!keep.has(key)) {
    stop();
    targets.delete(key);
  }
}

export function keepSalesTarget(session: string, key: string, listen: (onError: () => void) => () => void) {
  if (owner === session && users && !targets.has(key)) {
    const stop = listen(() => {
      if (targets.get(key) === stop) targets.delete(key);
    });
    targets.set(key, stop);
  }
}
