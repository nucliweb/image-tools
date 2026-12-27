import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectImages, aggregate } from "../src/batch.js";

test("collectImages expands directories to PNGs and keeps files", () => {
  const dir = mkdtempSync(join(tmpdir(), "batch-"));
  try {
    writeFileSync(join(dir, "a.png"), "");
    writeFileSync(join(dir, "b.PNG"), "");
    writeFileSync(join(dir, "notes.txt"), "");
    const single = join(dir, "a.png");

    assert.deepEqual(collectImages([dir]), [join(dir, "a.png"), join(dir, "b.PNG")]);
    assert.deepEqual(collectImages([single]), [single]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const perImage = [
  {
    image: "one.png",
    results: [
      { id: "jxl", name: "JPEG XL", bytes: 100, bpp: 1.0, meetsTarget: true },
      { id: "mozjpeg", name: "mozjpeg", bytes: 200, bpp: 2.0, meetsTarget: true },
    ],
  },
  {
    image: "two.png",
    results: [
      { id: "jxl", name: "JPEG XL", bytes: 150, bpp: 1.5, meetsTarget: true },
      { id: "mozjpeg", name: "mozjpeg", bytes: 250, bpp: 2.5, meetsTarget: false },
    ],
  },
];

test("aggregate computes avg bpp, wins, savings and reached, sorted by avg bpp", () => {
  const rows = aggregate(perImage, { baselineId: "mozjpeg" });

  assert.equal(rows[0].id, "jxl", "smallest avg bpp first");
  assert.equal(rows[0].avgBpp, 1.25);
  assert.equal(rows[0].wins, 2);
  assert.equal(rows[0].reached, 2);
  assert.equal(rows[0].savingsPct, 50, "only the image where the baseline reached the target too");
  assert.equal(rows[0].savingsCount, 1);

  const moz = rows.find((r) => r.id === "mozjpeg");
  assert.equal(moz.avgBpp, 2.0, "the image it fell short on is left out");
  assert.equal(moz.wins, 0);
  assert.equal(moz.reached, 1); // reached target in only one image
  assert.equal(moz.savingsPct, 0); // baseline vs itself
});

test("aggregate leaves failed results out of the averages, wins and savings", () => {
  const rows = aggregate(
    [
      ...perImage,
      {
        image: "three.png",
        results: [
          { id: "jxl", name: "JPEG XL", failed: true, error: "boom" },
          { id: "mozjpeg", name: "mozjpeg", bytes: 300, bpp: 3.0, meetsTarget: true },
        ],
      },
    ],
    { baselineId: "mozjpeg" },
  );
  const jxl = rows.find((r) => r.id === "jxl");
  assert.equal(jxl.avgBpp, 1.25, "the failed image does not count towards the average");
  assert.equal(jxl.savingsPct, 50);
  assert.equal(jxl.reached, 2);
  assert.equal(jxl.count, 3, "but it counts as an attempt, so reached shows 2/3");
  assert.equal(rows.find((r) => r.id === "mozjpeg").wins, 1, "mozjpeg wins the image jxl failed on");
});

test("aggregate gives no win or savings to a smaller file that falls short of the target", () => {
  const rows = aggregate(
    [
      {
        image: "red.png",
        results: [
          { id: "webp", name: "WebP", bytes: 50, bpp: 0.5, meetsTarget: false },
          { id: "jxl", name: "JPEG XL", bytes: 100, bpp: 1.0, meetsTarget: true },
          { id: "mozjpeg", name: "mozjpeg", bytes: 200, bpp: 2.0, meetsTarget: true },
        ],
      },
      {
        image: "gray.png",
        results: [
          { id: "webp", name: "WebP", bytes: 60, bpp: 0.6, meetsTarget: true },
          { id: "jxl", name: "JPEG XL", bytes: 80, bpp: 0.8, meetsTarget: true },
          { id: "mozjpeg", name: "mozjpeg", bytes: 120, bpp: 1.2, meetsTarget: true },
        ],
      },
    ],
    { baselineId: "mozjpeg" },
  );
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.webp.wins, 1);
  assert.equal(byId.jxl.wins, 1, "the smallest file at the target wins, not the smallest file");
  assert.equal(byId.webp.savingsPct, 50, "only gray.png");
  assert.equal(byId.webp.savingsCount, 1);
  assert.equal(byId.webp.avgBpp, 0.6);
  assert.deepEqual(rows.map((r) => r.id), ["jxl", "mozjpeg", "webp"], "codecs averaged over every image rank first");
});

test("aggregate has no averages for a codec that never reaches the target", () => {
  const rows = aggregate(
    [{ image: "a.png", results: [{ id: "webp", name: "WebP", bytes: 50, bpp: 0.5, meetsTarget: false }] }],
    { baselineId: "webp" },
  );
  assert.equal(rows[0].avgBpp, null);
  assert.equal(rows[0].savingsPct, null);
  assert.equal(rows[0].wins, 0);
  assert.equal(rows[0].reached, 0);
});

test("aggregate compares the sizes estimated at the target, and counts ties apart from wins", () => {
  const at = (id, bytes, bytesAtTarget) => ({ id, name: id, bytes, bpp: bytes / 100, bytesAtTarget, meetsTarget: true });
  const rows = aggregate(
    [
      { image: "tie.png", results: [at("avif", 93, 100), at("jxl", 100, 101), at("mozjpeg", 200, 200)] },
      { image: "clear.png", results: [at("avif", 95, 100), at("jxl", 94, 110), at("mozjpeg", 200, 200)] },
    ],
    { baselineId: "mozjpeg" },
  );
  const [avif, jxl] = ["avif", "jxl"].map((id) => rows.find((r) => r.id === id));
  assert.deepEqual([avif.wins, avif.ties], [1, 1]);
  assert.deepEqual([jxl.wins, jxl.ties], [0, 1], "94 bytes at a lower score is not the smallest at the target");
  assert.equal(avif.savingsPct, 50);
  assert.ok(Math.abs(avif.avgBpp - 1) < 1e-9);
});
