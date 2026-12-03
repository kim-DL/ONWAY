"use client";

import { memo, useEffect, useMemo, useRef } from "react";
import type { InventoryProduct } from "@/domain/inventory";
import type { InventoryNotice } from "@/features/inventory-notices/notice-repository";
import { isInventoryAccessFailure } from "./inventory-access-boundary";
import { inventoryRepository } from "./inventory-repository";

type StockReadProps = {
  productId: string;
  revision: number;
  listedProduct: InventoryProduct | undefined;
  applyProduct: (product: InventoryProduct, wasListed: boolean) => void;
};

function StockRead({ productId, revision, listedProduct, applyProduct }: StockReadProps) {
  const pending = useRef<Promise<InventoryProduct | null> | null>(null);
  const missingRevision = useRef<number | null>(null);
  useEffect(() => {
    if (!listedProduct && missingRevision.current === revision) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let retryDelay = 1000;
    async function read() {
      const request = pending.current ??= inventoryRepository.productSummary(productId);
      try {
        const product = await request;
        if (!active || !navigator.onLine || document.visibilityState === "hidden") return;
        if (!product) {
          missingRevision.current = revision;
          if (listedProduct) applyProduct({ ...listedProduct, status: "deleted" }, true);
          return;
        }
        if (product.productId === productId && product.stockRevision >= revision) {
          applyProduct(product, Boolean(listedProduct));
          return;
        }
      } catch (error) {
        if (!active || isInventoryAccessFailure(error)) return;
      } finally {
        if (pending.current === request) pending.current = null;
      }
      if (active) {
        timer = setTimeout(read, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [productId, revision, listedProduct, applyProduct]);
  return null;
}

export type StockSyncProps = {
  products: InventoryProduct[];
  catalogComplete: boolean;
  applyProduct: StockReadProps["applyProduct"];
};

export const InventoryStockReads = memo(function InventoryStockReads({ products, catalogComplete, changes, applyProduct }: StockSyncProps & { changes: InventoryNotice[] }) {
  const catalog = useMemo(() => new Map(products.map(product => [product.productId, product])), [products]);
  // Includes already-read changes on reconnect. Only a newer stock revision
  // warrants a read; a single lot's delta cannot determine the product totals.
  const needed = new Map<string, number>();
  for (const { productId, stockRevision } of changes) {
    if (!catalogComplete && !catalog.has(productId)) continue;
    if (stockRevision > (catalog.get(productId)?.stockRevision ?? -1) && stockRevision > (needed.get(productId) ?? -1)) {
      needed.set(productId, stockRevision);
    }
  }
  return Array.from(needed, ([productId, revision]) => <StockRead key={productId}
    productId={productId} revision={revision} listedProduct={catalog.get(productId)} applyProduct={applyProduct} />);
});
