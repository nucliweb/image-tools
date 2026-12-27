import { test } from "node:test";
import assert from "node:assert/strict";
import { toComparisonTable, toAggregateTable, toCsv, toRdTable, toRdAggregateTable, toRdCsv } from "../src/report.js";

const results = [
  { name: "AVIF", label: "-q 87", bytes: 55966, bpp: 1.708, ssimulacra2: 90.46, dssim: 0.00033, iterations: 7, encodeWallMs: 410, encodeCpuMs: 1290, totalEncodeWallMs: 1800, totalEncodeCpuMs: 5400, encodePeakBytes: 50331648 },
  { name: "JPEG XL", label: "-d 0.86", bytes: 41822, bpp: 1.276, ssimulacra2: 89.83, dssim: 0.0004, iterations: 5, encodeWallMs: 842, encodeCpuMs: 1560, totalEncodeWallMs: 4200, totalEncodeCpuMs: 7800, encodePeakBytes: 104857600 },
];

const meta = { reference: "photo.png", width: 512, height: 512, target: 90 };

test("comparison table is sorted by size ascending (smallest first)", () => {
  const table = toComparisonTable(results, meta);
  assert.ok(table.indexOf("JPEG XL") < table.indexOf("AVIF"), "smaller JPEG XL should come before AVIF");
});

test("comparison table includes a header with reference and target", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /photo\.png/);
  assert.match(table, /512.*512/);
  assert.match(table, /90/);
  assert.match(table, /ssimulacra2/);
});

test("comparison table uses ASCII borders, not markdown pipes", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /\+-+\+/, "expected an ASCII +---+ border row");
  assert.doesNotMatch(table, /\|\s*---\s*\|/, "should not contain a markdown separator row");
});

test("aggregate table uses ASCII borders and names the baseline", () => {
  const rows = [
    { id: "jxl", name: "JPEG XL", avgBpp: 1.2, savingsPct: 12.3, savingsCount: 2, wins: 2, reached: 3, count: 3 },
    { id: "avif", name: "AVIF", avgBpp: 1.5, savingsPct: null, savingsCount: 0, wins: 1, reached: 2, count: 3 },
  ];
  const table = toAggregateTable(rows, { imageCount: 3, target: 90, baselineName: "mozjpeg" });
  assert.match(table, /\+-+\+/, "expected an ASCII +---+ border row");
  assert.match(table, /Batch summary/);
  assert.match(table, /savings vs mozjpeg/);
  assert.match(table, /12\.3% \(2\/3\)/, "savings say how many images they cover");
});

test("comparison table lists a codec short of the target after those that reach it, however small", () => {
  const short = { ...results[0], name: "WebP", bytes: 100, ssimulacra2: 73, reached: false, meetsTarget: false };
  const table = toComparisonTable([short, ...results], meta);
  assert.ok(table.indexOf("| WebP") > table.indexOf("| AVIF"), "after the codecs at the target");
  assert.match(table, /73\.00 \*/);
  assert.match(table, /listed after/, "the footnote explains the order");
});

test("comparison table ranks a codec above the target by size", () => {
  const over = { ...results[0], name: "HEIC", bytes: 100, ssimulacra2: 90.67, reached: false, meetsTarget: true };
  const table = toComparisonTable([...results, over], meta);
  assert.ok(table.indexOf("| HEIC") < table.indexOf("| JPEG XL"));
  assert.doesNotMatch(table, /listed after/);
});

test("comparison table shows encode wall time and cpu time", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /encode/, "expected an encode (wall time) column");
  assert.match(table, /cpu/, "expected a cpu time column");
  assert.match(table, /410 ms/, "AVIF wall time formatted in ms");
  assert.match(table, /1\.56 s/, "JPEG XL cpu time formatted in seconds");
});

test("comparison table shows total encode effort across all iterations", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /enc total/, "expected a total encode wall column");
  assert.match(table, /cpu total/, "expected a total encode cpu column");
  assert.match(table, /4\.20 s/, "JPEG XL total wall effort in seconds");
  assert.match(table, /5\.40 s/, "AVIF total cpu effort in seconds");
});

test("comparison table shows the encoder's peak memory", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /memory/, "expected a memory column");
  assert.match(table, /48\.0 MiB/, "AVIF peak memory in MiB (1024 × 1024 bytes)");
  assert.match(table, /100\.0 MiB/, "JPEG XL peak memory in MiB");
});

test("comparison table labels sizes in KiB, the unit it divides by", () => {
  const table = toComparisonTable(results, meta);
  assert.match(table, /40\.8 KiB/, "41,822 bytes / 1024");
  assert.match(table, /54\.7 KiB/, "55,966 bytes / 1024");
  assert.doesNotMatch(table, /\d KB\b|\d MB\b/, "no decimal unit on a binary figure");
});

test("comparison table shows n/a when timing is unavailable", () => {
  const untimed = [{ ...results[1], encodeWallMs: null, encodeCpuMs: null, encodePeakBytes: null }];
  const table = toComparisonTable(untimed, meta);
  assert.match(table, /n\/a/);
  assert.doesNotMatch(table, /MiB/, "no memory figure when it was not measured");
});

test("csv has a header row and one row per result, sorted by size", () => {
  const csv = toCsv(results);
  const lines = csv.trim().split("\n");
  assert.equal(
    lines[0],
    "codec,setting,bytes,bpp,ssimulacra2,dssim,iterations,encode_wall_ms,encode_cpu_ms,total_encode_wall_ms,total_encode_cpu_ms,encode_peak_rss_bytes,bytes_at_target,error",
  );
  assert.match(lines[1], /^JPEG XL,-d 0\.86,41822,.*,842,1560,4200,7800,104857600,41822,$/);
  assert.match(lines[2], /^AVIF,-q 87,55966,.*,410,1290,1800,5400,50331648,55966,$/);
});

const rdPoint = (target, bpp, ssimulacra2, reached = true) => ({
  target, label: `-q ${target}`, bytes: Math.round(bpp * 1000), bpp, ssimulacra2, dssim: 0.0005, reached, iterations: 4,
});
const rdImage = {
  image: "photo.png",
  width: 512,
  height: 512,
  codecs: [
    { id: "mozjpeg", name: "mozjpeg", points: [rdPoint(80, 2, 80), rdPoint(90, 4, 90)] },
    { id: "jxl", name: "JPEG XL", points: [rdPoint(80, 1, 80), rdPoint(90, 2, 89.2, false)] },
  ],
};

test("RD table has a bpp column per target and BD-rate vs the baseline, best first", () => {
  const table = toRdTable(rdImage, { targets: [80, 90], baselineId: "mozjpeg", baselineName: "mozjpeg" });
  assert.match(table, /\+-+\+/, "expected an ASCII +---+ border row");
  assert.match(table, /photo\.png/);
  assert.match(table, /bpp @80/);
  assert.match(table, /bpp @90/);
  assert.match(table, /BD-rate vs mozjpeg/);
  assert.ok(table.indexOf("JPEG XL") < table.indexOf("| mozjpeg"), "lower BD-rate first");
  assert.match(table, /2\.000 \*/, "unreached point is marked");
  assert.match(table, /-48\.6%/); // overlap 80..89.2: 2^-0.96 - 1
  assert.match(table, /baseline/);
});

test("RD aggregate table shows the mean BD-rate and how many images were rated", () => {
  const rows = [
    { id: "jxl", name: "JPEG XL", meanBdRate: -42.25, rated: 2, count: 3 },
    { id: "mozjpeg", name: "mozjpeg", meanBdRate: 0, rated: 3, count: 3 },
    { id: "heic", name: "HEIC", meanBdRate: null, rated: 0, count: 3 },
  ];
  const table = toRdAggregateTable(rows, { imageCount: 3, targets: [70, 90], baselineId: "mozjpeg", baselineName: "mozjpeg" });
  assert.match(table, /mean BD-rate vs mozjpeg/);
  assert.match(table, /-42\.3%/);
  assert.match(table, /2\/3/);
  assert.match(table, /n\/a/);
  assert.match(table, /\| mozjpeg +\| +baseline \|/, "the baseline is labelled, not rated against itself");
});

test("RD CSV has one row per image, codec and target", () => {
  const lines = toRdCsv([rdImage]).split("\n");
  assert.equal(lines[0], "image,codec,target,setting,bytes,bpp,ssimulacra2,dssim,reached,iterations,error");
  assert.equal(lines.length, 5);
  assert.equal(lines[1], "photo.png,mozjpeg,80,-q 80,2000,2.0000,80.0000,0.000500,true,4,");
});

const failed = { id: "avif-svt", name: "AVIF SVT-AV1", failed: true, error: "Source Height must be even for YUV_420 colorspace" };

test("comparison table lists a failed codec last, with its reason in a footnote", () => {
  const table = toComparisonTable([failed, ...results], meta);
  const lines = table.split("\n");
  const row = lines.find((l) => l.includes("AVIF SVT-AV1"));
  assert.match(row, /\| +failed \|/);
  assert.ok(table.indexOf("AVIF SVT-AV1") > table.indexOf("| AVIF "), "failed codecs sort after measured ones");
  assert.match(table, /† AVIF SVT-AV1 failed: Source Height must be even for YUV_420 colorspace/);
});

test("CSV keeps a row for a failed codec, with empty metrics and the error", () => {
  const lines = toCsv([...results, failed]).split("\n");
  assert.match(lines[0], /,error$/);
  assert.match(lines[1], /,$/, "measured rows have an empty error");
  assert.equal(lines.at(-1), "AVIF SVT-AV1,,,,,,,,,,,,,Source Height must be even for YUV_420 colorspace");
});

test("RD table marks a failed target, and the CSV carries its error", () => {
  const withFailure = {
    ...rdImage,
    codecs: [...rdImage.codecs, { id: "avif-svt", name: "AVIF SVT-AV1", points: [rdPoint(80, 1.5, 80), { target: 90, failed: true, error: "boom" }] }],
  };
  const table = toRdTable(withFailure, { targets: [80, 90], baselineId: "mozjpeg", baselineName: "mozjpeg" });
  assert.match(table.split("\n").find((l) => l.includes("AVIF SVT-AV1")), /\| +failed \|/);
  assert.match(table, /† AVIF SVT-AV1 failed at 90: boom/);
  const csv = toRdCsv([withFailure]).split("\n");
  assert.match(csv[0], /,error$/);
  assert.equal(csv.at(-1), "photo.png,AVIF SVT-AV1,90,,,,,,,,boom");
});

test("comparison table shows and ranks by the size at the target, and names a tie", () => {
  const at = (r, bytesAtTarget, atTargetEstimated = true) => ({ ...r, bytesAtTarget, atTargetEstimated, meetsTarget: true, reached: true });
  const [avif, jxl] = results;
  const table = toComparisonTable([at(jxl, 60000), at(avif, 59500)], meta);
  assert.match(table, /at target/);
  assert.ok(table.indexOf("| AVIF") < table.indexOf("| JPEG XL"), "58.1 KiB before 58.6 KiB, whatever the file sizes");
  assert.match(table, /Tie: AVIF, JPEG XL/);
  assert.doesNotMatch(toComparisonTable([at(jxl, 40000), at(avif, 59500)], meta), /Tie:/);
  assert.match(toComparisonTable([at(jxl, 41822, false)], meta), /40\.8 KiB ~/, "a size that could not be estimated is marked");
});

test("CSV carries the size at the target, empty when the codec falls short", () => {
  const csv = toCsv([{ ...results[0], bytesAtTarget: 54321, meetsTarget: true }, { ...results[1], bytesAtTarget: null, meetsTarget: false }]).split("\n");
  assert.match(csv[0], /,bytes_at_target,error$/);
  assert.match(csv[1], /,,$/);
  assert.match(csv[2], /,54321,$/);
});

test("tables tell a target between two settings from one out of the codec's range", () => {
  const between = { ...results[0], ssimulacra2: 90.67, reached: false, steppedOver: true, meetsTarget: true };
  const out = { ...results[1], ssimulacra2: 73, reached: false, steppedOver: false, meetsTarget: false };
  const table = toComparisonTable([between, out], meta);
  assert.match(table, /90\.67 \^/);
  assert.match(table, /73\.00 \*/);
  assert.match(table, /\^ the target falls between two settings/);
  assert.match(table, /\* no setting tried reaches the target/);
  const only = toComparisonTable([between], meta);
  assert.doesNotMatch(only, /\* no setting/, "only the notes in use");

  const rd = { image: "a.png", width: 1, height: 1, codecs: [{ id: "avif", name: "AVIF", points: [{ target: 80, ...between }, { target: 90, ...out }] }] };
  const rdTable = toRdTable(rd, { targets: [80, 90], baselineId: "avif", baselineName: "AVIF" });
  assert.match(rdTable, /1\.708 \^/);
  assert.match(rdTable, /1\.276 \*/);
  assert.match(rdTable, /\^ the target falls between two settings/);
});
