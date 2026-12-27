import { imageBdRates } from "./rd.js";
import { smallestAtTarget, TIE_MARGIN } from "./search.js";

const bySizeAscending = (a, b) => a.bytes - b.bytes;

/** Measured results smallest first, then the codecs that failed on this image. */
const measuredFirst = (results) => [
  ...results.filter((r) => !r.failed).sort(bySizeAscending),
  ...results.filter((r) => r.failed),
];

/** Mark a score off the target: ^ when it falls between two settings, * when out of range. */
const offTargetMark = (r) => (r.reached !== false ? "" : r.steppedOver ? " ^" : " *");

/** The footnotes for the marks in use. */
const offTargetNotes = (results) => {
  const marks = results.map(offTargetMark);
  return [
    ...(marks.includes(" *")
      ? ["", "* no setting tried reaches the target (codec range exhausted, or --max-iterations too low); closest shown."]
      : []),
    ...(marks.includes(" ^") ? ["", "^ the target falls between two settings of the codec; closest shown."] : []),
  ];
};

const sizeOf = (r) => r.bytesAtTarget ?? r.bytes;

/**
 * Comparison order: the codecs at the target quality by size there, then those that
 * fell short (their size is not comparable), then the ones that failed.
 */
const comparableFirst = (results) => {
  const rows = measuredFirst(results);
  const short = (r) => !r.failed && r.meetsTarget === false;
  return [...rows.filter((r) => !r.failed && !short(r)).sort((a, b) => sizeOf(a) - sizeOf(b)), ...rows.filter(short), ...rows.filter((r) => r.failed)];
};

/** Footnote lines naming each failed codec and why it failed. */
const failureNotes = (failures) =>
  failures.length ? ["", ...failures.map((f) => `† ${f.name} failed${f.at ?? ""}: ${f.error}`)] : [];

// Sizes are divided by 1024, so they carry the binary units (KiB, MiB): "KB" means
// 1000 bytes, the unit a --target-bytes budget such as 50KB is given in.
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

/** Format a peak memory size in MiB, or "n/a" when it was not measured. */
function formatMemory(bytes) {
  if (bytes === null || bytes === undefined) return "n/a";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Format a duration in ms for a human: "n/a" when unmeasured, ms under a second, else seconds. */
function formatDuration(ms) {
  if (ms === null || ms === undefined) return "n/a";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** A raw ms value for CSV: an empty field when unmeasured, otherwise rounded. */
function csvMs(ms) {
  return ms === null || ms === undefined ? "" : String(Math.round(ms));
}

/**
 * Render a fixed-width ASCII table with +/-/| borders, so columns stay aligned
 * in a terminal. `columns` gives each header and its alignment; `rows` is an
 * array of string cells matching the columns.
 *
 * @param {Array<{ header: string, align?: "left" | "right" }>} columns
 * @param {string[][]} rows
 */
function asciiTable(columns, rows) {
  const widths = columns.map((col, i) =>
    Math.max(col.header.length, ...rows.map((cells) => cells[i].length)),
  );
  const border = `+${widths.map((w) => "-".repeat(w + 2)).join("+")}+`;
  const line = (cells) =>
    `|${cells
      .map((cell, i) => {
        const padding = " ".repeat(widths[i] - cell.length);
        return columns[i].align === "right" ? ` ${padding}${cell} ` : ` ${cell}${padding} `;
      })
      .join("|")}|`;
  return [
    border,
    line(columns.map((col) => col.header)),
    border,
    ...rows.map(line),
    border,
  ].join("\n");
}

/**
 * Render results as an ASCII comparison table: the codecs that reach the target
 * by their size at it, smallest first, then those that fall short of it.
 */
export function toComparisonTable(results, meta) {
  const rows = comparableFirst(results);
  const columns = [
    { header: "Codec", align: "left" },
    { header: "Setting", align: "left" },
    { header: "Size", align: "right" },
    { header: "bpp", align: "right" },
    { header: "ssimulacra2", align: "right" },
    { header: "at target", align: "right" },
    { header: "dssim", align: "right" },
    { header: "iters", align: "right" },
    { header: "encode", align: "right" },
    { header: "cpu", align: "right" },
    { header: "memory", align: "right" },
    { header: "enc total", align: "right" },
    { header: "cpu total", align: "right" },
  ];
  const body = rows.map((r) =>
    r.failed
      ? [r.name, "—", "failed", ...Array(columns.length - 3).fill("—")]
      : [
    r.name,
    r.label,
    formatBytes(r.bytes),
    r.bpp.toFixed(3),
    `${r.ssimulacra2.toFixed(2)}${offTargetMark(r)}`,
    r.meetsTarget === false ? "—" : `${formatBytes(sizeOf(r))}${r.atTargetEstimated === false ? " ~" : ""}`,
    r.dssim.toFixed(5),
    String(r.iterations),
    formatDuration(r.encodeWallMs),
    formatDuration(r.encodeCpuMs),
    formatMemory(r.encodePeakBytes),
    formatDuration(r.totalEncodeWallMs),
    formatDuration(r.totalEncodeCpuMs),
        ],
  );
  const heading = [
    `Codec comparison — ${meta.reference} (${meta.width}×${meta.height})`,
    `Target: ssimulacra2 ${meta.target} (equal perceptual quality; compare size).`,
    ...(meta.effort === null || meta.effort === undefined
      ? []
      : [`Effort: ${meta.effort} (matched where supported; codecs without an effort knob use their default).`]),
    "",
  ];
  const footnote = offTargetNotes(rows);
  if (rows.some((r) => !r.failed && r.meetsTarget === false)) {
    footnote.push("  Codecs below the target are listed after the rest: their files are smaller at a lower quality.");
  }
  if (rows.some((r) => !r.failed && r.meetsTarget !== false && r.atTargetEstimated === false)) {
    footnote.push("", "~ no encode on the other side of the target to interpolate with; the size of the closest one.");
  }
  const tied = smallestAtTarget(rows.filter((r) => !r.failed && r.meetsTarget !== false), sizeOf, TIE_MARGIN);
  if (tied.length > 1) {
    footnote.push("", `Tie: ${tied.map((r) => r.name).join(", ")} (within ${TIE_MARGIN * 100}% at the target).`);
  }
  const failures = failureNotes(rows.filter((r) => r.failed));
  return [...heading, asciiTable(columns, body), ...footnote, ...failures].join("\n");
}

/** Render the per-codec aggregate over a batch of images as an ASCII table. */
export function toAggregateTable(rows, meta) {
  const baseline = meta.baselineName ?? "baseline";
  const columns = [
    { header: "Codec", align: "left" },
    { header: "avg bpp", align: "right" },
    { header: "wins", align: "right" },
    { header: "ties", align: "right" },
    { header: `savings vs ${baseline}`, align: "right" },
    { header: "reached target", align: "right" },
  ];
  const body = rows.map((r) => [
    r.name,
    r.avgBpp === null ? "n/a" : r.avgBpp.toFixed(3),
    String(r.wins),
    String(r.ties ?? 0),
    r.savingsPct === null ? "n/a" : `${r.savingsPct.toFixed(1)}% (${r.savingsCount}/${r.count})`,
    `${r.reached}/${r.count}`,
  ]);
  const heading = [
    `Batch summary — ${meta.imageCount} images, target ssimulacra2 ${meta.target}`,
    "Averages, wins and savings use the size at the target, on the images where a codec reaches it.",
    `A tie is an image where the smallest sizes are within ${TIE_MARGIN * 100}% of each other.`,
    "",
  ];
  return [...heading, asciiTable(columns, body)].join("\n");
}

/** Quote a CSV field when it holds a comma, a quote or a newline (RFC 4180). */
function csvField(value) {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// The metric columns of each CSV, after the codec name and before the error.
const SINGLE_FIELDS = [
  (r) => csvField(r.label),
  (r) => r.bytes,
  (r) => r.bpp.toFixed(4),
  (r) => r.ssimulacra2.toFixed(4),
  (r) => r.dssim.toFixed(6),
  (r) => r.iterations,
  (r) => csvMs(r.encodeWallMs),
  (r) => csvMs(r.encodeCpuMs),
  (r) => csvMs(r.totalEncodeWallMs),
  (r) => csvMs(r.totalEncodeCpuMs),
  (r) => r.encodePeakBytes ?? "",
];
const atTargetField = (r) => (r.meetsTarget === false ? "" : sizeOf(r));
const COMPARISON_FIELDS = [...SINGLE_FIELDS, atTargetField];
const BATCH_FIELDS = [...SINGLE_FIELDS.slice(0, 5), (r) => r.reached, ...SINGLE_FIELDS.slice(5), atTargetField];

/** One CSV row: the codec, its metrics (empty for a failed codec), and the error. */
function csvRow(r, fields) {
  const metrics = r.failed ? fields.map(() => "") : fields.map((f) => f(r));
  return [csvField(r.name), ...metrics, r.failed ? csvField(r.error) : ""].join(",");
}

/** Render batch results as CSV, one row per (image, codec). */
export function toBatchCsv(perImage) {
  const head =
    "image,codec,setting,bytes,bpp,ssimulacra2,dssim,reached,iterations," +
    "encode_wall_ms,encode_cpu_ms,total_encode_wall_ms,total_encode_cpu_ms,encode_peak_rss_bytes,bytes_at_target,error";
  const lines = [];
  for (const { image, results } of perImage) {
    for (const r of measuredFirst(results)) {
      lines.push(`${csvField(image)},${csvRow(r, BATCH_FIELDS)}`);
    }
  }
  return [head, ...lines].join("\n");
}

/** Render results as CSV, smallest file first. */
export function toCsv(results) {
  const header =
    "codec,setting,bytes,bpp,ssimulacra2,dssim,iterations," +
    "encode_wall_ms,encode_cpu_ms,total_encode_wall_ms,total_encode_cpu_ms,encode_peak_rss_bytes,bytes_at_target,error";
  return [header, ...measuredFirst(results).map((r) => csvRow(r, COMPARISON_FIELDS))].join("\n");
}

const formatBdRate = (rate) => (rate === null ? "n/a" : `${rate > 0 ? "+" : ""}${rate.toFixed(1)}%`);
const byRateAscending = (rateOf) => (a, b) => (rateOf(a) ?? Infinity) - (rateOf(b) ?? Infinity);

/**
 * Render one image's rate-distortion result as an ASCII table: one row per codec,
 * its bpp at each target, and its BD-rate against the baseline (best first).
 */
export function toRdTable(imageRd, meta) {
  const rates = imageBdRates(imageRd.codecs, meta.baselineId);
  const rows = [...imageRd.codecs].sort(byRateAscending((c) => rates.get(c.id)));
  const columns = [
    { header: "Codec", align: "left" },
    ...meta.targets.map((t) => ({ header: `bpp @${t}`, align: "right" })),
    { header: `BD-rate vs ${meta.baselineName}`, align: "right" },
  ];
  const body = rows.map((c) => [
    c.name,
    ...meta.targets.map((t) => {
      const p = c.points.find((point) => point.target === t);
      if (!p) return "n/a";
      return p.failed ? "failed" : `${p.bpp.toFixed(3)}${offTargetMark(p)}`;
    }),
    c.id === meta.baselineId ? "baseline" : formatBdRate(rates.get(c.id)),
  ]);
  const heading = [
    `Rate–distortion — ${imageRd.image} (${imageRd.width}×${imageRd.height})`,
    `Targets: ssimulacra2 ${meta.targets.join(", ")} (bpp at each; BD-rate < 0 means fewer bits at equal quality).`,
    "",
  ];
  const footnote = offTargetNotes(rows.flatMap((c) => c.points));
  const failures = failureNotes(
    rows.flatMap((c) => c.points.filter((p) => p.failed).map((p) => ({ name: c.name, at: ` at ${p.target}`, error: p.error }))),
  );
  return [...heading, asciiTable(columns, body), ...footnote, ...failures].join("\n");
}

/** Render the mean BD-rate per codec over a batch of images as an ASCII table. */
export function toRdAggregateTable(rows, meta) {
  const columns = [
    { header: "Codec", align: "left" },
    { header: `mean BD-rate vs ${meta.baselineName}`, align: "right" },
    { header: "rated", align: "right" },
  ];
  const body = rows.map((r) => [
    r.name,
    r.id === meta.baselineId ? "baseline" : formatBdRate(r.meanBdRate),
    `${r.rated}/${r.count}`,
  ]);
  const heading = [
    `Rate–distortion summary — ${meta.imageCount} images, targets ssimulacra2 ${meta.targets.join(", ")}`,
    "",
  ];
  return [...heading, asciiTable(columns, body)].join("\n");
}

/** Render rate-distortion results as CSV, one row per (image, codec, target). */
export function toRdCsv(perImageRd) {
  const head = "image,codec,target,setting,bytes,bpp,ssimulacra2,dssim,reached,iterations,error";
  const lines = [];
  for (const { image, codecs } of perImageRd) {
    for (const c of codecs) {
      for (const p of c.points) {
        const metrics = p.failed
          ? ",,,,,,,"
          : `,${csvField(p.label)},${p.bytes},${p.bpp.toFixed(4)},${p.ssimulacra2.toFixed(4)},` +
            `${p.dssim.toFixed(6)},${p.reached},${p.iterations}`;
        lines.push(`${csvField(image)},${csvField(c.name)},${p.target}${metrics},${p.failed ? csvField(p.error) : ""}`);
      }
    }
  }
  return [head, ...lines].join("\n");
}

const formatExactBytes = (bytes) => `${bytes.toLocaleString("en-US")} B`;
const budgetLine = (meta) => `${meta.budgetLabel} = ${meta.budgetBytes.toLocaleString("en-US")} bytes`;

/**
 * Budget results in display order: the codecs that fit, best quality first; then
 * those over the budget (smallest first, the closest to fitting); then failures.
 */
const budgetOrder = (results) => {
  const measured = results.filter((r) => !r.failed);
  return [
    ...measured.filter((r) => r.fits).sort((a, b) => b.ssimulacra2 - a.ssimulacra2),
    ...measured.filter((r) => !r.fits).sort(bySizeAscending),
    ...results.filter((r) => r.failed),
  ];
};

/**
 * Render budget results (every codec searched to the largest file that fits a byte
 * budget) as an ASCII table: equal size, so the comparison is by quality, best
 * first. A codec that could not fit the budget is flagged and ranked after the rest.
 */
export function toBudgetTable(results, meta) {
  const rows = budgetOrder(results);
  const columns = [
    { header: "Codec", align: "left" },
    { header: "Setting", align: "left" },
    { header: "Size", align: "right" },
    { header: "of budget", align: "right" },
    { header: "bpp", align: "right" },
    { header: "ssimulacra2", align: "right" },
    { header: "dssim", align: "right" },
    { header: "iters", align: "right" },
    { header: "encode", align: "right" },
    { header: "cpu", align: "right" },
    { header: "memory", align: "right" },
    { header: "enc total", align: "right" },
    { header: "cpu total", align: "right" },
  ];
  const body = rows.map((r) =>
    r.failed
      ? [r.name, "—", "failed", ...Array(columns.length - 3).fill("—")]
      : [
          r.name,
          r.label,
          formatExactBytes(r.bytes),
          `${((r.bytes / meta.budgetBytes) * 100).toFixed(1)}%${r.fits ? "" : " *"}`,
          r.bpp.toFixed(3),
          r.ssimulacra2.toFixed(2),
          r.dssim.toFixed(5),
          String(r.iterations),
          formatDuration(r.encodeWallMs),
          formatDuration(r.encodeCpuMs),
          formatMemory(r.encodePeakBytes),
          formatDuration(r.totalEncodeWallMs),
          formatDuration(r.totalEncodeCpuMs),
        ],
  );
  const heading = [
    `Codec comparison — ${meta.reference} (${meta.width}×${meta.height})`,
    `Budget: ${budgetLine(meta)} (equal size; compare quality, higher ssimulacra2 is better).`,
    ...(meta.effort === null || meta.effort === undefined
      ? []
      : [`Effort: ${meta.effort} (matched where supported; codecs without an effort knob use their default).`]),
    "",
  ];
  const footnote = rows.some((r) => !r.failed && !r.fits)
    ? ["", "* cannot fit the budget even at its lowest quality setting; smallest file shown."]
    : [];
  const failures = failureNotes(rows.filter((r) => r.failed));
  return [...heading, asciiTable(columns, body), ...footnote, ...failures].join("\n");
}

const formatPoints = (delta) => (delta === null ? "n/a" : `${delta > 0 ? "+" : ""}${delta.toFixed(2)}`);

/** Render the per-codec budget summary over a batch of images as an ASCII table. */
export function toBudgetAggregateTable(rows, meta) {
  const baseline = meta.baselineName ?? "baseline";
  const columns = [
    { header: "Codec", align: "left" },
    { header: "avg ssimulacra2", align: "right" },
    { header: "wins", align: "right" },
    { header: `vs ${baseline}`, align: "right" },
    { header: "fits budget", align: "right" },
  ];
  const body = rows.map((r) => [
    r.name,
    r.avgScore === null ? "n/a" : r.avgScore.toFixed(2),
    String(r.wins),
    r.id === meta.baselineId ? "baseline" : formatPoints(r.deltaVsBaseline),
    `${r.fits}/${r.count}`,
  ]);
  const compared = rows[0]?.compared ?? 0;
  const scope =
    compared > 0
      ? `Averages and the difference from ${baseline} (in ssimulacra2 points) cover the ${compared} of ${meta.imageCount} images where every codec fits; wins and fits count every image.`
      : "No image fits the budget with every codec, so there are no averages to compare; wins and fits count every image.";
  const heading = [`Budget summary — ${meta.imageCount} images, budget ${budgetLine(meta)}`, scope, ""];
  return [...heading, asciiTable(columns, body)].join("\n");
}

const BUDGET_FIELDS = [
  (r) => csvField(r.label),
  (r) => r.budgetBytes,
  (r) => r.bytes,
  (r) => r.bpp.toFixed(4),
  (r) => r.ssimulacra2.toFixed(4),
  (r) => r.dssim.toFixed(6),
  (r) => r.fits,
  ...SINGLE_FIELDS.slice(5),
];

/** Render budget results as CSV, one row per (image, codec), in table order. */
export function toBudgetCsv(perImage) {
  const head =
    "image,codec,setting,budget_bytes,bytes,bpp,ssimulacra2,dssim,fits,iterations," +
    "encode_wall_ms,encode_cpu_ms,total_encode_wall_ms,total_encode_cpu_ms,encode_peak_rss_bytes,error";
  const lines = [];
  for (const { image, results } of perImage) {
    for (const r of budgetOrder(results)) lines.push(`${csvField(image)},${csvRow(r, BUDGET_FIELDS)}`);
  }
  return [head, ...lines].join("\n");
}
