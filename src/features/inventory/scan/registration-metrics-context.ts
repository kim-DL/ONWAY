import { createContext } from "react";
import type { RegistrationMetrics } from "./metrics";

export const ScanRegistrationMetrics = createContext<RegistrationMetrics | null>(null);
