const KEY = "onnuriway:inventory-count-mode";
type Preference = { sessionKey: string; date: string; enabled: boolean };
type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

/** No choice uses the server schedule. An explicit off must survive a same-day refresh. */
export function readInventoryCountPreference(storage: PreferenceStorage | undefined, sessionKey: string, date: string): boolean | undefined {
  try {
    const value: unknown = JSON.parse(storage?.getItem(KEY) ?? "null");
    if (!value || typeof value !== "object") return;
    const preference = value as Partial<Preference>;
    if (preference.sessionKey === sessionKey && preference.date === date && typeof preference.enabled === "boolean") return preference.enabled;
  } catch { return; }
}
export function writeInventoryCountPreference(storage: PreferenceStorage | undefined, sessionKey: string, date: string, enabled: boolean): void {
  try { storage?.setItem(KEY, JSON.stringify({ sessionKey, date, enabled } satisfies Preference)); } catch { /* Memory state still works when storage is unavailable. */ }
}
