/**
 * Binary-search a quality knob until a measured score reaches a target.
 *
 * The score is assumed monotonic in the knob: `increasing: true` when a higher
 * knob yields a higher score (e.g. avifenc/cwebp `-q`), and `false` when a higher
 * knob yields a lower score (e.g. cjxl/cjpegli `-d` distance).
 *
 * Returns the evaluation closest to the target seen during the search, so a target
 * outside the achievable range resolves to the nearest bound.
 *
 * @param {object} opts
 * @param {number} opts.lo            Lower bound of the knob.
 * @param {number} opts.hi            Upper bound of the knob.
 * @param {number} opts.target        Score to aim for.
 * @param {number} [opts.tolerance]   Stop once |score - target| <= tolerance.
 * @param {number} [opts.maxIterations]
 * @param {boolean} [opts.increasing] Whether the score increases with the knob.
 * @param {(knob: number) => number} opts.evaluate  Measures the score at a knob value.
 * @param {boolean} [opts.bracket]    When the search stops with every score on one side of
 *   the target, keep halving until one lands on the other side, so the size at the target
 *   can be interpolated. These extra evaluations never change the result returned.
 * @param {number} [opts.minStep]     Bracketing stops once the interval is narrower than this,
 *   as the knob would round to a value already tried.
 * @returns {{ value: number, score: number, iterations: number }}
 */
export function searchForTarget({
  lo,
  hi,
  target,
  tolerance = 0.5,
  maxIterations = 12,
  increasing = true,
  evaluate,
  bracket = false,
  minStep = 0,
}) {
  let best = null;
  let settled = false;
  let below = false;
  let above = false;

  for (let i = 0; i < maxIterations; i += 1) {
    if (settled && (!bracket || (below && above) || hi - lo < minStep)) break;
    const mid = (lo + hi) / 2;
    const score = evaluate(mid);
    if (score <= target) below = true;
    if (score >= target) above = true;

    if (!settled && (best === null || Math.abs(score - target) < Math.abs(best.score - target))) {
      best = { value: mid, score, iterations: i + 1 };
    }

    if (Math.abs(score - target) <= tolerance) settled = true;

    const scoreTooLow = increasing ? score < target : score > target;
    if (scoreTooLow) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return best;
}

/**
 * Whether a score is good enough to compare sizes at the target: within tolerance
 * below it, or anywhere above it. A file that falls short is smaller because it
 * looks worse, so its size says nothing about the codec at the target quality.
 */
export function meetsTarget(score, target, tolerance) {
  return score >= target - tolerance;
}

/** The encode whose score is closest to the target, or null when there are none. */
export function closestSample(samples, target) {
  return samples.reduce((best, p) => (!best || Math.abs(p.score - target) < Math.abs(best.score - target) ? p : best), null);
}

/**
 * Estimate the size at exactly the target score from a search's encodes: a search
 * stops within a tolerance, and that slack alone can move a size by several percent.
 * Interpolates ln(bytes) linearly between the closest encode on each side of the
 * target. Returns null without one on each side, since extrapolating is unreliable.
 *
 * @param {Array<{ score: number, bytes: number }>} samples
 * @returns {number | null} bytes, rounded
 */
export function sizeAtTarget(samples, target) {
  const below = closestSample(samples.filter((p) => p.score <= target), target);
  const above = closestSample(samples.filter((p) => p.score >= target), target);
  if (!below || !above) return null;
  if (below.score === above.score) return below.bytes;
  const t = (target - below.score) / (above.score - below.score);
  return Math.round(Math.exp(Math.log(below.bytes) * (1 - t) + Math.log(above.bytes) * t));
}

/**
 * How a search's chosen encode stands against the target, given every encode it ran.
 *
 * - `reached`: its score is within tolerance of the target.
 * - `steppedOver`: it is not, but the codec has a setting on each side of the target:
 *   its knob moves in steps too coarse to land closer.
 * - `meetsTarget`: the codec can give the target quality, so its size is comparable.
 *   False only when every setting tried falls short.
 * - `bytesAtTarget`: the size to compare on, interpolated at exactly the target, or the
 *   closest encode's (`atTargetEstimated: false`) without an encode on each side. Null
 *   when the codec falls short.
 */
export function judgeTarget(score, samples, target, tolerance) {
  const estimate = sizeAtTarget(samples, target);
  const reached = Math.abs(score - target) <= tolerance;
  const meets = estimate !== null || meetsTarget(score, target, tolerance);
  return {
    reached,
    steppedOver: !reached && estimate !== null,
    meetsTarget: meets,
    bytesAtTarget: meets ? (estimate ?? closestSample(samples, target).bytes) : null,
    atTargetEstimated: estimate !== null,
  };
}

/**
 * Sizes at the target closer than this fraction are a tie. The estimate's own error is
 * about 1% (see "Size at the target and ties" in the README), so a smaller difference
 * does not say which codec is ahead.
 */
export const TIE_MARGIN = 0.02;

/**
 * The entries whose size is within the margin of the smallest: one is a clear winner,
 * more are a tie. Also embedded in the HTML report, so it must stay self-contained.
 */
export function smallestAtTarget(entries, sizeOf, margin) {
  const min = Math.min(...entries.map(sizeOf));
  return entries.filter((e) => sizeOf(e) <= min * (1 + margin));
}

/**
 * Binary-search a quality knob for the largest encoded size that fits a byte
 * budget. The size is assumed monotonic in the knob in the same direction as the
 * score (`increasing` as for searchForTarget), since a higher quality costs bytes.
 *
 * The constraint is one-sided: an evaluation over the budget is never returned
 * while one under it has been seen. When nothing fits, the smallest file seen is
 * returned with `fits: false`, so a budget below the codec's range resolves to its
 * lowest-quality end.
 *
 * @param {object} opts
 * @param {number} opts.lo
 * @param {number} opts.hi
 * @param {number} opts.budget        Maximum size in bytes.
 * @param {number} [opts.tolerance]   Stop once the size is within this many bytes
 *                                    under the budget (default: 1% of the budget).
 * @param {number} [opts.maxIterations]
 * @param {boolean} [opts.increasing] Whether the size increases with the knob.
 * @param {(knob: number) => number} opts.evaluate  Encodes at a knob, returns bytes.
 * @returns {{ value: number, bytes: number, iterations: number, fits: boolean }}
 */
export function searchForBudget({
  lo,
  hi,
  budget,
  tolerance = budget * 0.01,
  maxIterations = 12,
  increasing = true,
  evaluate,
}) {
  let best = null;

  for (let i = 0; i < maxIterations; i += 1) {
    const mid = (lo + hi) / 2;
    const bytes = evaluate(mid);
    const fits = bytes <= budget;

    const better = fits
      ? best === null || !best.fits || bytes > best.bytes
      : best === null || (!best.fits && bytes < best.bytes);
    if (better) best = { value: mid, bytes, iterations: i + 1, fits };

    if (fits && budget - bytes <= tolerance) break;

    // Under the budget there is room for more quality; over it, less.
    const raiseKnob = increasing === fits;
    if (raiseKnob) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return best;
}
