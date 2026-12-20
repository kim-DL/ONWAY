import { createRequire } from "node:module";

// Node 22 can synchronously load these ESM handlers. Keep Firebase discovery
// and every other target on the complete index, including its global options.
// A deployed read function only needs its own group, never the MCP, AI,
// school or export modules. The target is runtime configuration, not input.
const load = createRequire(__filename);

function entry(target: string | undefined) {
  switch (target) {
    case "getCustomerCatalogVersion":
    case "listCustomers": {
      const customers: typeof import("./customer/callables.js") = load("./customer/callables.js");
      return { [target]: customers[target] };
    }
    case "getDeliveryPhotoRoute":
    case "getDeliveryPhotoDay":
    case "listDeliveryPhotos": {
      const photos: typeof import("./delivery-photo/delivery-photo-callables.js") = load("./delivery-photo/delivery-photo-callables.js");
      return { [target]: photos[target] };
    }
    case "getInventoryContext":
    case "listInventoryProducts": {
      const inventory: typeof import("./inventory/callables.js") = load("./inventory/callables.js");
      return { [target]: inventory[target] };
    }
    default:
      return load("./index.js");
  }
}

export = entry(process.env.FUNCTION_TARGET);
