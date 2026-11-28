import { use } from "react";

// Both controls are inside the scanner's Suspense boundaries. Share one download on the first live preview.
const tools = import("./live-focus-sample");
export function useLiveFocus() {
  return use(tools);
}
