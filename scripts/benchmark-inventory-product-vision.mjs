// Offline comparison of recorded photo readings with their inventory catalog entries.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { transform } from "esbuild";
import { comparePackageFace } from "../src/features/inventory/scan/face-identity.ts";
import { catalogCandidates } from "../src/features/inventory/scan/catalog-match.ts";
import { identityDifference, innerSalesUnit, labelSuggestions, similarProducts } from "../src/features/inventory/scan/review-model.ts";

const previous = process.argv.includes("--previous-matcher");
let match = catalogCandidates;
if (previous) {
  const revision = "0c5c01bd0bc8";
  const source = execFileSync("git", ["show", revision + ":src/features/inventory/scan/catalog-match.ts"],
    { cwd: new URL("../", import.meta.url), encoding: "utf8" });
  const { code } = await transform(source, { loader: "ts", format: "esm" });
  match = (await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"))).catalogCandidates;
}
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
function candidates(products, reading, nameOnly = false) {
  const name = reading.name?.value ?? "", visual = reading.visual;
  const net = reading.netContent?.value ?? "";
  // This is the first shortlist, before an employee has confirmed a manufacturer.
  const useEvidence = visual || (!previous && net);
  const items = nameOnly || !useEvidence ? similarProducts(products, name)
    : match(products, name, visual ? [visual] : [], net);
  return items.slice(0, 3).map(product => product.productId);
}

for (const [stage, rows] of Object.entries(fixture.stages)) {
  if (rows.length !== catalog.length || new Set(rows.map(row => row.id)).size !== catalog.length) throw Error("Incomplete stage " + stage);
  const ranked = rows.map(row => ({ id: row.id, candidates: candidates(catalog, row.reading, stage.startsWith("before")) }));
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
  console.log(JSON.stringify({ stage, matcher: previous ? "previous" : "current", size: rows.length, ...stats, medianMs: (times[5] + times[6]) / 2,
    usdPerImage: usd.reduce((a, b) => a + b, 0) / rows.length, ranked }));
}

const domestic = JSON.parse(readFileSync(new URL("./fixtures/inventory-korean-package-readings.json", import.meta.url), "utf8"));
const ramen = domestic.samples.map(row => ({ productId: row.id, name: row.name, manufacturer: "농심", specification: row.grams + " g", status: "active" }));
const ranked = domestic.samples.map(({ id, reading, grams }) => {
  const fields = labelSuggestions(reading, "사진 1");
  const net = fields.find(item => item.field === "specification")?.net?.replace(/\s/gu, "");
  return { id, candidates: candidates(ramen, reading), fields: fields.map(item => item.field),
    net: !net ? "blank" : net === grams + "g" ? "correct" : "wrong" };
});
console.log(JSON.stringify({ stage: "korean-fronts", matcher: previous ? "previous" : "current", size: ranked.length,
  first: ranked.filter(row => row.candidates[0] === row.id).length, inThree: ranked.filter(row => row.candidates.includes(row.id)).length, ranked }));

const paired = domestic.samples.map(({ id, grams, reading, labelPanel }) => {
  const fields = labelSuggestions(labelPanel.reading, "사진 2");
  const spec = fields.find(item => item.field === "specification");
  const inner = spec && innerSalesUnit(spec);
  const front = reading.netContent?.value;
  const single = inner?.amount ?? spec?.net;
  const isExpected = value => value?.replace(/\s/gu, "") === grams + "g";
  return { id, front, frontCorrect: isExpected(front), single, singleCorrect: isExpected(single),
    bundleChoice: !!inner, outer: inner && spec.net,
    confirm: comparePackageFace(reading.name?.value ?? "", front ?? "", fields, labelPanel.reading, [reading])?.field,
    fields: fields.map(item => item.field), ms: labelPanel.ms };
});
console.log(JSON.stringify({ stage: "korean-front-and-label", size: paired.length,
  individualNetOnFront: paired.filter(row => row.frontCorrect).length,
  individualNetWithLabel: paired.filter(row => row.singleCorrect).length,
  staffSelectsPackaging: paired.filter(row => row.bundleChoice).length, paired }));

function compareFaces(front, back) {
  const items = labelSuggestions({ kind: "single", innerContents: null, casePack: null, ...back }, "사진 2");
  const name = front.name?.value ?? "", net = front.netContent?.value ?? "";
  return {
    previous: identityDifference(name, net, items)?.field ?? "continue",
    current: comparePackageFace(name, net, items, back, [front])?.field ?? "continue",
  };
}
function compareFaceSets(first, next) {
  const pairs = first.flatMap(a => next.map(b => ({ same: a.id === b.id, ...compareFaces(a.reading, b.reading) })));
  return { before: faceStats(pairs, "previous"), fieldOnlyFallback: faceStats(pairs, "current") };
}
function faceStats(pairs, version) {
  return {
    sameContinued: pairs.filter(pair => pair.same && pair[version] === "continue").length,
    sameTotal: pairs.filter(pair => pair.same).length,
    differentHeld: pairs.filter(pair => !pair.same && pair[version] !== "continue").length,
    differentTotal: pairs.filter(pair => !pair.same).length,
  };
}
const panels = domestic.samples.map(row => ({ id: row.id, reading: row.labelPanel.reading }));
const firstViews = ["sol", "sol-hold", "sol-independent"].flatMap(stage => fixture.stages[stage]);
console.log(JSON.stringify({ stage: "package-face-identity",
  koreanFrontAndPanel: compareFaceSets(domestic.samples, panels),
  groceryViews: compareFaceSets(firstViews, fixture.stages["sol-validation"]),
  groceryVisualOnly: compareFaceSets(firstViews.filter(row => !row.reading.name), fixture.stages["sol-validation"]),
}));

const pairedReadings = JSON.parse(readFileSync(new URL("./fixtures/inventory-paired-package-readings.json", import.meta.url), "utf8"));
const { liveCup } = pairedReadings;
console.log(JSON.stringify({ stage: "live-paired-cup", video: liveCup.videoSize, sameTrack: liveCup.sameTrack,
  screenMs: liveCup.shots.map(row => row.screenMs), ...compareFaces(liveCup.shots[0].reading, liveCup.shots[1].reading) }));
for (const { name, firstStage, nextStage, rows } of pairedReadings.sets) {
  const pairs = rows.map(({ a, b, verdict, first, second, ms }) => {
    const front = fixture.stages[firstStage].find(row => row.id === a).reading;
    const back = fixture.stages[nextStage].find(row => row.id === b).reading;
    const withComparison = compareFaces(front, { ...back, faceComparison: { verdict, first, second } });
    return { a, b, same: a === b, verdict, ms, ...withComparison };
  });
  const elapsed = pairs.map(row => row.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ stage: "two-photo-comparison", name, photos: [firstStage, nextStage], size: pairs.length,
    correct: pairs.filter(row => row.verdict === (row.same ? "same" : "different")).length,
    uncertain: pairs.filter(row => row.verdict === "uncertain").length,
    wrong: pairs.filter(row => row.verdict === (row.same ? "different" : "same")).length,
    before: faceStats(pairs, "previous"), withComparison: faceStats(pairs, "current"),
    elapsedMs: { min: elapsed[0], max: elapsed.at(-1) }, pairs,
  }));
}

if (!previous) {
  const selected = JSON.parse(readFileSync(new URL("./fixtures/inventory-selected-package-readings.json", import.meta.url), "utf8"));
  const byId = new Map(selected.readings.map(row => [row.id, row]));
  for (const scene of selected.scenes) {
    const full = byId.get(scene.scene + "-full");
    const chosen = scene.crops.map(({ id }) => {
      const item = byId.get(id);
      return { name: item.name, content: item.net, inner: item.insidePack };
    });
    console.log(JSON.stringify({ stage: "selected-pack", scene: scene.scene, full: full.name ?? full.kind, chosen }));
  }
  console.log(JSON.stringify({ stage: "selected-pack-live", ...selected.liveShelf }));
  const { views } = JSON.parse(readFileSync(new URL("./fixtures/inventory-reference-photo-scores.json", import.meta.url), "utf8"));
  const scores = {};
  for (const method of ["small", "large", "sift"]) {
    scores[method] = views.filter(({ product, candidates }) => {
      const [top] = candidates.toSorted((a, b) => b[method] - a[method]);
      return top?.product === product;
    }).length;
  }
  console.log(JSON.stringify({ stage: "recorded-reference-photo-shortlist", size: views.length,
    first: views.filter(row => row.candidates[0]?.product === row.product).length,
    inThree: views.filter(row => row.candidates.some(item => item.product === row.product)).length, ...scores }));
}
