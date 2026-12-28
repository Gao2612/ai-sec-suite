import { overlapsOf } from "./overlaps.js";
import { SEVERITIES, type Finding, type Grade, type LayerReport, type Severity, type SuiteReport, type Verdict } from "./types.js";

/** A critical finding, or a layer below a D, keeps the total under a D. */
const CAP_DO_NOT_USE = 39;
/** A high finding, or a layer below a B, keeps it under a B. */
const CAP_REVIEW = 74;

export function gradeOf(score: number | null): Grade {
  if (score === null) return "N/A";
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

export function countBySeverity(findings: Finding[]): Record<Severity, number> {
  const count = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) count[f.severity]++;
  return count;
}

/** Sets each layer's effective weight and derives the total and the verdict. */
export function summarize(layers: LayerReport[], weights: Record<string, number>): Pick<SuiteReport, "verdict" | "verdictText" | "summary"> {
  const graded = layers.filter((l) => l.status === "graded");
  const totalWeight = graded.reduce((sum, l) => sum + weights[l.id], 0);
  for (const l of graded) l.weight = Math.round((weights[l.id] / totalWeight) * 1000) / 10;

  const bySeverity = countBySeverity(layers.flatMap((l) => l.findings));
  const below = (limit: number) => graded.filter((l) => (l.score as number) < limit);
  const open = layers.filter((l) => l.status === "ungraded" || l.status === "error");

  const reasons: string[] = [];
  let verdict: Verdict;
  if (bySeverity.critical > 0 || below(40).length > 0) {
    verdict = "do-not-use";
    if (bySeverity.critical > 0) reasons.push(found("critical", layers));
    const low = below(40).filter((l) => l.bySeverity.critical === 0);
    if (low.length > 0) reasons.push(`${titles(low)} scored below 40`);
  } else if (bySeverity.high > 0 || below(75).length > 0) {
    verdict = "review";
    if (bySeverity.high > 0) reasons.push(found("high", layers));
    const low = below(75).filter((l) => l.bySeverity.high === 0);
    if (low.length > 0) reasons.push(`${titles(low)} scored below 75`);
  } else {
    verdict = open.length > 0 || graded.length === 0 ? "incomplete" : "ok";
  }
  if (open.length > 0) reasons.push(`no score for ${titles(open)}`);
  else if (graded.length === 0) reasons.push("nothing was scored");

  // A total over the rest would hide that something was not looked at.
  // Rounded down, so that 100 means 100 everywhere and no gate opens by rounding.
  const average = open.length > 0 || graded.length === 0 ? null : Math.floor(graded.reduce((sum, l) => sum + (l.score as number) * weights[l.id], 0) / totalWeight);
  const cap = verdict === "do-not-use" ? CAP_DO_NOT_USE : verdict === "review" ? CAP_REVIEW : 100;
  const score = average === null ? null : Math.min(average, cap);

  return {
    verdict,
    verdictText: sentence(verdict, reasons, layers),
    summary: { score, grade: gradeOf(score), ...(average !== null && average > cap ? { cappedFrom: average } : {}), bySeverity }
  };
}

const LEAD: Record<Verdict, string> = {
  "do-not-use": "Do not use this until the findings are dealt with",
  review: "Read the findings before you use this",
  incomplete: "No answer yet",
  ok: "Nothing found that stands in the way"
};

function sentence(verdict: Verdict, reasons: string[], layers: LayerReport[]): string {
  const text = LEAD[verdict] + (reasons.length > 0 ? `: ${reasons.join("; ")}.` : ".");
  const untested = layers.filter((l) => l.status === "skipped");
  return untested.length > 0 ? `${text} Not tested: ${titles(untested)}.` : text;
}

/** Two layers that report one line can make a single problem look like two, so the sentence says so. */
function found(severity: Severity, layers: LayerReport[]): string {
  const count = layers.reduce((sum, l) => sum + l.bySeverity[severity], 0);
  const shared = overlapsOf(layers).filter(({ sightings }) => new Set(sightings.filter((s) => s.finding.severity === severity).map((s) => s.layer)).size > 1).length;
  const where = titles(layers.filter((l) => l.bySeverity[severity] > 0));
  return `${plural(count, `${severity} finding`)} in ${where}${shared > 0 ? ` (${plural(shared, "line")} reported by more than one of them)` : ""}`;
}

export function titles(layers: LayerReport[]): string {
  return layers.map((l) => l.title.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())).join(", ");
}

function plural(n: number, what: string): string {
  return `${n} ${what}${n === 1 ? "" : "s"}`;
}

export function mostSevereFirst(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
}
