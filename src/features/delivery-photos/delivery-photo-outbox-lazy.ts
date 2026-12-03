import type { PhotoOutboxStore } from "./delivery-photo-outbox";

// Keep IndexedDB implementation outside the memory coordinator's entry.
// The first session activation loads it; browser module loading caches it.
function deferred<Args extends unknown[], Result>(method: (store: PhotoOutboxStore) => (...args: Args) => Promise<Result>) {
  return async (...args: Args) => {
    const { deliveryPhotoOutbox } = await import("./delivery-photo-outbox");
    return method(deliveryPhotoOutbox)(...args);
  };
}

export const lazyDeliveryPhotoOutbox: PhotoOutboxStore = {
  activate: deferred(store => store.activate),
  list: deferred(store => store.list),
  add: deferred(store => store.add),
  save: deferred(store => store.save),
  claim: deferred(store => store.claim),
  remove: deferred(store => store.remove),
  clear: deferred(store => store.clear),
};
