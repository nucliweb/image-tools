import { test } from "node:test";
import assert from "node:assert/strict";
import { Script } from "node:vm";
import { nearestPoint } from "../src/sweep.js";
import { buildHtml, readAt, summarizeImages, toClientData } from "../src/report-html.js";

test("nearestPoint returns the point closest to the target score", () => {
  const points = [{ ssimulacra2: 70 }, { ssimulacra2: 85 }, { ssimulacra2: 93 }];
  assert.equal(nearestPoint(points, 90).ssimulacra2, 93);
  assert.equal(nearestPoint(points, 80).ssimulacra2, 85);
  assert.equal(nearestPoint(points, 60).ssimulacra2, 70);
});

const report = {
  target: 90,
  tolerance: 0.5,
  images: [
    {
      name: "a.png",
      width: 2,
      height: 2,
      originalDataUri: "data:image/png;base64,AAAA",
      codecs: [
        {
          id: "jxl",
          name: "JPEG XL",
          points: [
            { ssimulacra2: 70, bpp: 0.5, bytes: 100, label: "-d 5" },
            { ssimulacra2: 92, bpp: 1.2, bytes: 240, label: "-d 1" },
          ],
          preview: {
            ssimulacra2: 92,
            bpp: 1.2,
            bytes: 240,
            dssim: 0.001,
            label: "-d 1",
            dataUri: "data:image/png;base64,BBBB",
            encodeWallMs: 120,
            encodeCpuMs: 350,
            encodePeakBytes: 50331648,
          },
        },
      ],
    },
  ],
};

test("buildHtml produces a self-contained document with embedded data", () => {
  const html = buildHtml(report);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Codec comparison/);
  assert.match(html, /JPEG XL/);
  assert.match(html, /data:image\/png;base64,BBBB/); // preview embedded
  assert.match(html, /"encMs":120/, "carries encode wall time"); // stats panel timing
  assert.match(html, /"cpuMs":350/, "carries encode cpu time");
  assert.match(html, /"peakBytes":50331648/, "carries encode peak memory");
  assert.ok(html.includes('id="data"'), "carries the data blob");
  assert.ok(html.includes('id="takeaway"'), "has the plain-language takeaway");
  assert.ok(html.includes('id="aggregate"'), "has the cross-image aggregate section");
  assert.ok(html.includes('class="zoom"'), "has the zoom control");
  // Self-contained: nothing the browser would fetch. Anchor links are allowed.
  assert.ok(!/\bsrc=["']https?:/i.test(html), "no external script/image src");
  assert.ok(!/<link\b/i.test(html), "no external stylesheet <link>");
  assert.ok(!/@import|url\(https?:/i.test(html), "no external CSS resources");
});

test("buildHtml escapes < in embedded JSON to avoid breaking out of the script", () => {
  const evil = structuredClone(report);
  evil.images[0].codecs[0].name = "X</script>";
  const html = buildHtml(evil);
  assert.ok(!html.includes("X</script>"), "raw </script> must not appear from data");
});

test("an RD report carries the targets, each codec's BD-rate and the batch mean", () => {
  const rd = structuredClone(report);
  rd.rd = {
    targets: [70, 92],
    baselineId: "jxl",
    baselineName: "JPEG XL",
    aggregate: [{ id: "jxl", name: "JPEG XL", meanBdRate: 0, rated: 1, count: 1 }],
  };
  rd.images[0].codecs[0].bdRate = 0;
  const data = JSON.parse(buildHtml(rd).match(/<script id="data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.deepEqual(data.rd.targets, [70, 92]);
  assert.equal(data.rd.baselineId, "jxl");
  assert.equal(data.rd.aggregate[0].meanBdRate, 0);
  assert.equal(data.images[0].codecs[0].bd, 0);
});

test("a report without RD data has no BD-rates", () => {
  const data = JSON.parse(buildHtml(report).match(/<script id="data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.equal(data.rd, null);
  assert.equal(data.images[0].codecs[0].bd, null);
});

test("RD points keep their target so the page reads the measured encode there", () => {
  const rd = structuredClone(report);
  rd.rd = { targets: [70, 90], baselineId: "jxl", baselineName: "JPEG XL", aggregate: [] };
  rd.images[0].codecs[0].points = [
    { target: 70, ssimulacra2: 70.3, bpp: 0.5, bytes: 100, label: "-d 5" },
    { target: 90, ssimulacra2: 89.6, bpp: 1.2, bytes: 240, label: "-d 1" },
  ];
  const data = JSON.parse(buildHtml(rd).match(/<script id="data" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.deepEqual(data.images[0].codecs[0].points.map((p) => p.t), [70, 90]);
});

test("the report labels sizes and memory in KiB and MiB, the units it divides by", () => {
  const html = buildHtml(report);
  assert.match(html, /\(b\/1024\)\.toFixed\(1\) \+ ' KiB'/);
  assert.match(html, /\(b\/1048576\)\.toFixed\(1\)\+' MiB'/);
  assert.doesNotMatch(html, /' KB'|' MB'/, "no decimal unit on a binary figure");
});

// One codec of the report: two sweep points and the equal-quality encode.
const codec = (id, points, [s, bytes]) => ({
  id,
  name: id,
  points: points.map(([ssimulacra2, b]) => ({ ssimulacra2, bytes: b, bpp: b / 100, label: "" })),
  preview: { ssimulacra2: s, bytes, bpp: bytes / 100, dssim: 0, label: "", dataUri: "" },
});
const image = (name, codecs) => ({ name, width: 1, height: 1, originalDataUri: "", codecs });
const batch = {
  target: 90,
  tolerance: 0.5,
  images: [
    image("red", [
      codec("webp", [[60, 30], [72, 45]], [73, 50]),
      codec("jxl", [[70, 60], [95, 150]], [90.1, 100]),
      codec("mozjpeg", [[70, 120], [95, 300]], [90, 200]),
    ]),
    image("gray", [
      codec("webp", [[70, 30], [88, 55]], [89.8, 60]),
      codec("jxl", [[70, 40], [95, 120]], [90, 80]),
      codec("mozjpeg", [[70, 60], [95, 200]], [90, 120]),
    ]),
  ],
};

test("the page reads the equal-quality encode at the target, as the table does", () => {
  const data = toClientData(batch);
  const webp = data.images[1].codecs[0];
  assert.equal(readAt(webp, 90, 0.5).bytes, 60, "not the closest sweep point");
  assert.equal(readAt(webp, 90, 0.5).reached, true);
});

test("a codec does not reach a quality above its curve", () => {
  const webp = toClientData(batch).images[0].codecs[0];
  assert.equal(readAt(webp, 90, 0.5).reached, false);
  assert.equal(readAt(webp, 70, 0.5).reached, true);
  assert.equal(readAt(webp, 85, 0.5).reached, false);
});

test("the report's summary gives no win or savings below the target", () => {
  const data = toClientData(batch);
  const rows = summarizeImages(data.images, data.target, data.tolerance, readAt);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.webp.wins, 1);
  assert.equal(byId.jxl.wins, 1);
  assert.equal(byId.webp.n, 1);
  assert.equal(byId.webp.sav, 50);
  assert.equal(byId.webp.savN, 1);
  assert.equal(rows[0].id, "jxl", "a codec averaged over every image ranks first");
});

test("the summary lists a codec that never reaches the target without averages", () => {
  const data = toClientData({ ...batch, images: [batch.images[0]] });
  const webp = summarizeImages(data.images, 90, 0.5, readAt).find((r) => r.id === "webp");
  assert.equal(webp.n, 0);
  assert.equal(webp.avgBpp, null);
  assert.equal(webp.sav, null);
});

test("the page script is valid JavaScript", () => {
  const source = buildHtml(batch).match(/<script>(.*?)<\/script>/s)[1];
  assert.doesNotThrow(() => new Script(source));
});

test("the page compares the size at the target, and reports a tie", () => {
  const close = structuredClone(batch);
  close.images = [close.images[1]];
  close.images[0].codecs[0].preview.bytesAtTarget = 79;
  close.images[0].codecs[1].preview.bytesAtTarget = 80;
  const data = toClientData(close);
  assert.equal(readAt(data.images[0].codecs[0], 90, 0.5).bytes, 79);
  assert.equal(data.images[0].codecs[0].preview.bytes, 60, "the viewer still describes the real file");
  const rows = summarizeImages(data.images, 90, 0.5, readAt, data.tieMargin);
  assert.deepEqual(rows.map((r) => [r.id, r.wins, r.ties]), [["webp", 0, 1], ["jxl", 0, 1], ["mozjpeg", 0, 0]]);
});

test("the page compares a codec whose settings step over the target", () => {
  const stepped = structuredClone(batch);
  Object.assign(stepped.images[0].codecs[0].preview, { ssimulacra2: 89.2, bytesAtTarget: 55, meetsTarget: true });
  const webp = toClientData(stepped).images[0].codecs[0];
  assert.deepEqual(readAt(webp, 90, 0.5), { bytes: 55, bpp: 0.55, reached: true });
});
