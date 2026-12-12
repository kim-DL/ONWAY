import { SampleInvoices } from "./sample-invoice.js";
import { sampleInvoiceReader } from "./sample-invoice-reader.js";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import { createOpaqueKey } from "../auth/pin-crypto.js";
import { firebaseMcpIdentity } from "./authorization.js";
import { mcpConfig } from "./config.js";
import { createMcpHttpApp } from "./http.js";
import { McpOAuth } from "./oauth.js";
import { FirestoreMcpStore } from "./store.js";
import { McpDeliveryWrites } from "./delivery-write.js";
import { PlanningService } from "../delivery-planning/planning-service.js";
import { createPlanningProviders } from "../delivery-planning/planning-providers.js";

const lookup = defineSecret("PIN_LOOKUP_SECRET");
const pepper = defineSecret("PIN_PEPPER");
const openai = defineSecret("OPENAI_API_KEY");
const kakao = defineSecret("KAKAO_REST_API_KEY");
let app: ReturnType<typeof createMcpHttpApp> | undefined;
export const employeeMcp = onRequest({ region: "asia-northeast3", memory: "1GiB", concurrency: 1,
  maxInstances: 3, timeoutSeconds: 60, invoker: "public", cors: false,
  ...(process.env.FUNCTIONS_EMULATOR === "true" ? {} : { serviceAccount: "mcp-readonly-runtime@onnuriway.iam.gserviceaccount.com" }),
  secrets: process.env.FUNCTIONS_EMULATOR === "true" ? [] : [lookup, pepper, openai, kakao],
}, (req, res) => {
  try {
    if (!app) {
      const config = mcpConfig();
      const ids = (process.env.MCP_ALLOWED_EMPLOYEE_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
      if (!ids.length || ids.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error("MCP employee allowlist required.");
      const identity = firebaseMcpIdentity(lookup.value(), pepper.value(), ids);
      const assigners = (process.env.MCP_DELIVERY_ASSIGNER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
      if (assigners.some((id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error("Invalid MCP delivery assigners.");
      const hosts = (process.env.MCP_FILE_DOWNLOAD_HOSTS ?? "files.oaiusercontent.com").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
      if (!hosts.length || hosts.some((host) => !/^[a-z0-9.-]+$/.test(host))) throw new Error("Invalid file host allowlist.");
      const providers = createPlanningProviders({ openai: () => openai.value(), kakao: () => kakao.value(), tmap: () => "",
        model: process.env.INVOICE_OPENAI_MODEL || "gpt-6-luna", photoModel: process.env.PHOTO_OPENAI_MODEL || "gpt-6.1-sol",
        ...(process.env.OPENAI_PROJECT_ID ? { openaiProject: process.env.OPENAI_PROJECT_ID } : {}) });
      app = createMcpHttpApp(new McpOAuth(config, new FirestoreMcpStore(), identity),
        (ip) => createOpaqueKey(ip, lookup.value(), "onnuriway-mcp-network-v1"), undefined,
        { samples: new SampleInvoices(sampleInvoiceReader(hosts, () => openai.value(), process.env.INVOICE_OPENAI_MODEL || "gpt-6-luna", process.env.OPENAI_PROJECT_ID)),
          deliveryCommands: new McpDeliveryWrites(new PlanningService(providers), undefined, assigners, hosts) });
    }
    app(req, res);
  } catch {
    res.set("Cache-Control", "no-store").status(503).json({ error: "mcp_not_configured" });
  }
});
