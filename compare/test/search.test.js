import { test } from "node:test";
import assert from "node:assert/strict";
import { searchForTarget, searchForBudget, meetsTarget, sizeAtTarget, smallestAtTarget, closestSample, judgeTarget } from "../src/search.js";

test("converges to the target on an increasing function", () => {
  // evaluate(x) = x, so the target score equals the value we search for.
  const result = searchForTarget({
    lo: 0,
    hi: 100,
    target: 63,
    tolerance: 0.1,
    increasing: true,
    evaluate: (x) => x,
  });
  assert.ok(Math.abs(result.score - 63) <= 0.1, `score ${result.score}`);
  assert.ok(Math.abs(result.value - 63) <= 0.5, `value ${result.value}`);
});

test("converges when the score decreases as the knob increases", () => {
  // Distance knobs (cjxl -d): higher x means lower quality/score.
  const result = searchForTarget({
    lo: 0,
    hi: 100,
    target: 30,
    tolerance: 0.1,
    increasing: false,
    evaluate: (x) => 100 - x,
  });
  assert.ok(Math.abs(result.score - 30) <= 0.1, `score ${result.score}`);
  assert.ok(Math.abs(result.value - 70) <= 0.5, `value ${result.value}`);
});

test("stops at maxIterations and returns the closest seen", () => {
  let calls = 0;
  const result = searchForTarget({
    lo: 0,
    hi: 100,
    target: 42,
    tolerance: 0, // impossible to hit exactly with floats -> exhaust iterations
    maxIterations: 8,
    increasing: true,
    evaluate: (x) => {
      calls += 1;
      return x;
    },
  });
  assert.equal(calls, 8);
  assert.ok(Math.abs(result.score - 42) < 1, `score ${result.score}`);
});

test("clamps the target to the achievable range at the bounds", () => {
  // Target above what the max knob can reach: returns the closest bound.
  const result = searchForTarget({
    lo: 0,
    hi: 100,
    target: 999,
    tolerance: 0.1,
    increasing: true,
    evaluate: (x) => x,
  });
  assert.ok(result.value <= 100 && result.value >= 99, `value ${result.value}`);
});

// Budget search: the size grows with quality, so the best setting is the one
// with the largest file that still fits.

test("budget search returns the largest size that fits", () => {
  // bytes(q) = 1000 * q on a 0..100 quality knob; 42,500 bytes fit at q <= 42.5.
  const result = searchForBudget({
    lo: 0,
    hi: 100,
    budget: 42500,
    increasing: true,
    evaluate: (q) => Math.round(1000 * q),
  });
  assert.equal(result.fits, true);
  assert.ok(result.bytes <= 42500, `bytes ${result.bytes}`);
  assert.ok(result.bytes >= 42500 * 0.99, `within 1% under the budget, got ${result.bytes}`);
});

test("budget search handles knobs where a higher value means a smaller file", () => {
  // Distance knobs (cjxl -d): bytes fall as the knob rises.
  const result = searchForBudget({
    lo: 0,
    hi: 100,
    budget: 30000,
    increasing: false,
    evaluate: (d) => Math.round(1000 * (100 - d)),
  });
  assert.equal(result.fits, true);
  assert.ok(result.bytes <= 30000 && result.bytes >= 29700, `bytes ${result.bytes}`);
  assert.ok(Math.abs(result.value - 70) <= 0.5, `value ${result.value}`);
});

test("budget search never returns an evaluation over the budget when one fits", () => {
  // Coarse steps: every evaluation lands on a multiple of 10,000 bytes, so the
  // closest size (50,000) is over the budget and the answer is the 40,000 below it.
  const result = searchForBudget({
    lo: 0,
    hi: 100,
    budget: 49000,
    maxIterations: 10,
    increasing: true,
    evaluate: (q) => Math.round(q / 10) * 10000,
  });
  assert.equal(result.fits, true);
  assert.equal(result.bytes, 40000);
});

test("budget search reports the smallest file when nothing fits", () => {
  // Even the lowest quality is 5,000 bytes against a 1,000-byte budget.
  const result = searchForBudget({
    lo: 0,
    hi: 100,
    budget: 1000,
    increasing: true,
    evaluate: (q) => 5000 + Math.round(100 * q),
  });
  assert.equal(result.fits, false);
  assert.ok(result.bytes < 5100, `closest to the lowest setting, got ${result.bytes}`);
});

test("budget search stops early once within the tolerance under the budget", () => {
  let calls = 0;
  searchForBudget({
    lo: 0,
    hi: 100,
    budget: 50000,
    tolerance: 1000,
    increasing: true,
    evaluate: (q) => {
      calls += 1;
      return Math.round(1000 * q); // the first midpoint, q = 50, is exactly 50,000
    },
  });
  assert.equal(calls, 1);
});

test("meetsTarget accepts a score within tolerance below the target, and any above it", () => {
  assert.equal(meetsTarget(89.5, 90, 0.5), true);
  assert.equal(meetsTarget(89.4, 90, 0.5), false);
  assert.equal(meetsTarget(97, 90, 0.5), true, "more quality than asked for still meets it");
});

test("sizeAtTarget interpolates the size between the encodes on each side of the target", () => {
  const samples = [{ score: 80, bytes: 100 }, { score: 88, bytes: 200 }, { score: 92, bytes: 800 }, { score: 99, bytes: 5000 }];
  assert.equal(sizeAtTarget(samples, 90), 400, "geometric midpoint: size grows exponentially with the score");
  assert.equal(sizeAtTarget(samples, 88), 200, "a measured score needs no estimate");
});

test("sizeAtTarget does not extrapolate past the measured scores", () => {
  assert.equal(sizeAtTarget([{ score: 80, bytes: 100 }, { score: 89.7, bytes: 200 }], 90), null);
  assert.equal(sizeAtTarget([{ score: 90.2, bytes: 100 }], 90), null);
});

test("the search goes on to a score on the other side of the target, keeping its result", () => {
  const seen = [];
  const evaluate = (k) => (seen.push(k), k - 0.2);
  const opts = { lo: 0, hi: 100, target: 50, tolerance: 0.5, evaluate };
  assert.equal(searchForTarget(opts).value, 50);
  assert.deepEqual(seen, [50], "nothing extra unless asked");
  seen.length = 0;
  const r = searchForTarget({ ...opts, minStep: 1, bracket: true });
  assert.equal(r.value, 50, "the chosen setting does not change");
  assert.equal(r.iterations, 1);
  assert.deepEqual(seen, [50, 75], "one more, above the target");
});

test("the bracketing stops when the knob has no room left", () => {
  let n = 0;
  const r = searchForTarget({ lo: 0, hi: 100, target: 90, tolerance: 0.5, maxIterations: 20, minStep: 1, bracket: true, evaluate: (k) => (n++, Math.min(k, 89.6)) });
  assert.equal(r.score, 89.6);
  assert.ok(n <= 10, `${n} evaluations`);
});

test("smallestAtTarget returns every size within the tie margin of the smallest", () => {
  const rows = [{ id: "a", b: 100 }, { id: "b", b: 101.9 }, { id: "c", b: 103 }];
  assert.deepEqual(smallestAtTarget(rows, (r) => r.b, 0.02).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(smallestAtTarget([], (r) => r.b, 0.02), []);
});

test("the bracketing reaches an integer knob's last value", () => {
  const seen = [];
  const evaluate = (k) => (seen.push(Math.round(k)), Math.round(k) === 100 ? 90.3 : 89.8 - (99 - Math.round(k)));
  searchForTarget({ lo: 1, hi: 100, target: 90, tolerance: 0.5, minStep: 0.5, bracket: true, evaluate });
  assert.equal(seen.at(-1), 100);
});

test("closestSample is the encode nearest the target, on either side", () => {
  const samples = [{ score: 89.52, bytes: 1 }, { score: 89.98, bytes: 2 }, { score: 88, bytes: 3 }];
  assert.equal(closestSample(samples, 90).bytes, 2);
  assert.equal(closestSample([], 90), null);
});

const judge = (scores, target = 90) => {
  const samples = scores.map((score) => ({ score, bytes: Math.round(score * 10) }));
  return judgeTarget(closestSample(samples, target).score, samples, target, 0.5);
};

test("judgeTarget: within tolerance, the target is reached", () => {
  const r = judge([89.8, 90.6]);
  assert.deepEqual([r.reached, r.steppedOver, r.meetsTarget, r.atTargetEstimated], [true, false, true, true]);
});

test("judgeTarget: a codec whose settings step over the target is compared by its estimate", () => {
  const r = judge([89.2, 91.1]);
  assert.equal(r.reached, false);
  assert.equal(r.steppedOver, true);
  assert.equal(r.meetsTarget, true, "it has a setting above the target, so it can reach that quality");
  assert.equal(r.atTargetEstimated, true);
  assert.ok(r.bytesAtTarget > 892 && r.bytesAtTarget < 911);
});

test("judgeTarget: a codec with every setting below the target falls short", () => {
  const r = judge([73, 60]);
  assert.deepEqual([r.reached, r.steppedOver, r.meetsTarget, r.bytesAtTarget, r.atTargetEstimated], [false, false, false, null, false]);
});

test("judgeTarget: a codec with every setting above the target still counts", () => {
  const r = judge([95, 97]);
  assert.deepEqual([r.reached, r.steppedOver, r.meetsTarget, r.bytesAtTarget, r.atTargetEstimated], [false, false, true, 950, false]);
});
