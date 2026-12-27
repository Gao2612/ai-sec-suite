import { SEVERITIES, type Finding, type LayerReport, type Severity, type SuiteReport } from "./types.js";

const SHOWN_PER_LAYER = 5;
/** A hostile file can put a megabyte on one line. */
const LONGEST_LINE = 600;

export function formatJson(report: SuiteReport): string {
  return safeJson(report);
}

/** JSON leaves some hidden characters as they are, and a terminal would obey them. */
export function safeJson(value: object): string {
  return JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u2028\u2029]|\p{Cf}/gu, (c) =>
    Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")
  );
}

export function formatText(r: SuiteReport): string {
  const { score, grade, cappedFrom } = r.summary;
  const total = score === null ? "no total" : `${score}/100 (${grade})`;
  const lines = [
    `ai-sec-suite v${r.version}${r.target === null ? "" : `: ${r.target}`}`,
    "",
    r.verdictText,
    `Total: ${total}${cappedFrom === undefined ? "" : `, held down from ${cappedFrom} by the findings below`}`,
    "",
    ...r.layers.map(layerLine)
  ];
  for (const layer of r.layers.filter((l) => l.findings.length > 0 || l.notes.length > 0)) {
    lines.push("", `${layer.title} (${layer.tool})`);
    for (const f of layer.findings.slice(0, SHOWN_PER_LAYER)) lines.push(...findingLines(f));
    if (layer.findings.length > SHOWN_PER_LAYER) lines.push(`  and ${layer.findings.length - SHOWN_PER_LAYER} more, all of them in the JSON report`);
    for (const note of layer.notes) lines.push(`  Note: ${note}`);
  }
  return lines.map((l) => printable(l)).join("\n");
}

function layerLine(l: LayerReport): string {
  const name = l.title.padEnd(24);
  if (l.status === "graded") return `  ${name}${`${l.score}/100 (${l.grade})`.padEnd(14)}${counts(l.bySeverity)}`;
  const label = { ungraded: "no score", empty: "nothing to check", skipped: "not tested", error: "FAILED" }[l.status];
  const found = l.findings.length > 0 ? `; found ${l.status === "empty" ? "there" : "so far"}: ${counts(l.bySeverity)}` : "";
  return `  ${name}${label}: ${l.reason}${found}`;
}

function counts(by: Record<Severity, number>): string {
  const parts = SEVERITIES.filter((s) => by[s] > 0).map((s) => `${by[s]} ${s}`);
  return parts.length > 0 ? parts.join(", ") : "no findings";
}

function findingLines(f: Finding): string[] {
  const where = f.file === undefined ? "" : `  ${f.file}${f.line === undefined ? "" : `:${f.line}`}`;
  return [`  [${f.severity.toUpperCase()}] ${f.rule} ${f.title}${where}`, `      ${f.message}`];
}

/** Shows control and invisible characters as codes, so text from a hostile target cannot repaint the terminal. */
export function printable(line: string, longest = LONGEST_LINE): string {
  const short = line.length > longest ? `${line.slice(0, longest)}… (cut, in full in the JSON report)` : line;
  return short.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`);
}
