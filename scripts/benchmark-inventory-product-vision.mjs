// Offline scoring of frozen Responses API readings against Korean catalog names for the public Grocery Store Dataset.
import { readFileSync } from "node:fs";
import { catalogCandidates } from "../src/features/inventory/scan/catalog-match.ts";
import { similarProducts } from "../src/features/inventory/scan/review-model.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/inventory-public-product-readings.json", import.meta.url), "utf8"));
const cases = [
  ["Bravo-Apple-Juice", "Bravo 사과 주스"], ["Bravo-Orange-Juice", "Bravo 오렌지 주스"],
  ["God-Morgon-Apple-Juice", "God Morgon 사과 주스"], ["God-Morgon-Orange-Juice", "God Morgon 오렌지 주스"],
  ["Arla-Medium-Fat-Milk", "Arla 중지방 우유"], ["Arla-Standard-Milk", "Arla 일반 우유"],
  ["Arla-Lactose-Medium-Fat-Milk", "Arla 락토프리 중지방 우유"],
  ["Yoggi-Vanilla-Yoghurt", "Yoggi 바닐라 요거트"], ["Yoggi-Strawberry-Yoghurt", "Yoggi 딸기 요거트"],
  ["Alpro-Blueberry-Soyghurt", "Alpro 블루베리 두유 요거트"], ["Alpro-Vanilla-Soyghurt", "Alpro 바닐라 두유 요거트"],
  ["Oatly-Oat-Milk", "Oatly 귀리 우유"],
];
const catalog = cases.map(([productId, name]) => ({ productId, name, status: "active", manufacturer: "", specification: "" }));
for (const [stage, rows] of Object.entries(fixture.stages)) {
  if (rows.length !== catalog.length || new Set(rows.map(row => row.id)).size !== catalog.length) throw Error("Incomplete stage " + stage);
  const rank = row => {
    const name = row.reading.name?.value ?? "", visual = row.reading.visual;
    const items = stage.startsWith("before") || !visual ? similarProducts(catalog, name)
      : catalogCandidates(catalog, name, [visual], row.reading.netContent?.value ?? "");
    return items.slice(0, 3).map(product => product.productId);
  };
  const ranked = rows.map(row => ({ id: row.id, candidates: rank(row) }));
  const stats = { first: ranked.filter(row => row.candidates[0] === row.id).length,
    inThree: ranked.filter(row => row.candidates.includes(row.id)).length, empty: ranked.filter(row => !row.candidates.length).length };
  const perMillion = stage.startsWith("sol") ? { input: 2, output: 10, read: .1, write: 2.5 } : { input: .1, output: .5, read: .01, write: .125 };
  const usd = rows.map(({ usage: u }) => {
    const read = u.cached;
    const write = u.write30m;
    return ((u.input_tokens - read - write) * perMillion.input + read * perMillion.read + write * perMillion.write
      + u.output_tokens * perMillion.output) / 1e6;
  });
  const times = rows.map(row => row.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ stage, size: rows.length, ...stats, medianMs: (times[5] + times[6]) / 2,
    usdPerImage: usd.reduce((a, b) => a + b, 0) / rows.length, ranked }));
}
