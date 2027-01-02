import { overlapsOf, type Sighting } from "./overlaps.js";
import { countBySeverity, gradeOf, titles } from "./score.js";
import { SEVERITIES, type Change, type Comparison, type DependencyReport, type Finding, type LayerReport, type Severity, type SuiteReport } from "./types.js";

/** Problems, not findings: one that comes back in twenty places must not push out the next. */
const SHOWN_PER_LAYER = 5;
/** New ones are what someone compares for. */
const SHOWN_NEW = 10;
const SHOWN_DEPENDENCY = 100;
/** Further places of one problem. */
const SHOWN_PLACES = 3;
/** Everything in a minified file is on one line. */
const SHOWN_PER_LINE = 3;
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
    `ai-sec-suite v${r.version}${r.target === null ? "" : `: ${r.resolved ?? r.target}`}`,
    "",
    r.verdictText,
    `Total: ${total}${cappedFrom === undefined ? "" : `, held down from ${cappedFrom} by the findings below`}`,
    "",
    ...r.layers.map(layerLine),
    ...(r.comparison === undefined ? [] : comparisonLines(r.comparison))
  ];
  const { under, moved } = together(r.layers);
  for (const layer of r.layers.filter((l) => l.findings.length > 0 || l.notes.length > 0)) {
    lines.push("", `${layer.title} (${layer.tool})`);
    const problems = group(layer.findings.filter((f) => !moved.has(f)));
    let shown: string | undefined;
    for (const [f, ...again] of problems.slice(0, SHOWN_PER_LAYER)) {
      const others = under.get(f) ?? [];
      const snippet = [f, ...others.map((o) => o.finding)].find((o) => o.snippet !== undefined)?.snippet;
      // Two rules often object to one line, and then stand next to each other.
      const at = JSON.stringify([f.file, f.line, snippet]);
      lines.push(...findingLines(f, at === shown ? undefined : snippet));
      shown = at;
      for (const other of others) lines.push(...sameLine(other));
      for (const other of again.slice(0, SHOWN_PLACES)) lines.push(againLine(other));
      if (again.length > SHOWN_PLACES) lines.push(`      and at ${again.length - SHOWN_PLACES} more, all of them in the JSON report`);
    }
    const rest = problems.slice(SHOWN_PER_LAYER).flat().length;
    if (rest > 0) lines.push(`  and ${rest} more, all of them in the JSON report`);
    const away = layer.findings.filter((f) => moved.has(f));
    if (away.length > 0) lines.push(`  ${away.length} listed under ${titles(r.layers.filter((l) => away.some((f) => moved.get(f) === l)))}, which reports the same ${away.length === 1 ? "line" : "lines"}`);
    for (const note of layer.notes) lines.push(`  Note: ${note}`);
  }
  return lines.map((l) => printable(l)).join("\n");
}

export function summaryOf(c: Comparison): string {
  return `Compared with ${c.target ?? "the earlier report"}, read on ${c.timestamp.slice(0, 10)} (${c.verdict}, ${c.score === null ? "no total" : `${c.score}/100`}): ${c.added.length} new, ${c.gone.length} gone, ${c.unchanged} as before`;
}

/** What the package installs now, and did not then: a line for each, and what to do about it. */
export function newDependencies({ dependencies, target }: Comparison): string[] {
  const added = Object.entries(dependencies?.added ?? {});
  if (added.length === 0) return [];
  if (dependencies?.read !== undefined) return readLines(dependencies.read);
  const from = /^pypi:|\.whl$|\.tar\.gz$/.test(target ?? "") ? "pypi" : "npm";
  return [
    ...added.slice(0, SHOWN_NEW).map(([name, wanted]) => `New dependency ${printable(`${name} ${wanted}`.trim(), SHOWN_DEPENDENCY)}`),
    ...(added.length > SHOWN_NEW ? [`and ${added.length - SHOWN_NEW} more new dependencies, all of them in the JSON report`] : []),
    `The code of ${added.length === 1 ? "this dependency" : "these dependencies"} was not read. To check one: ai-sec-suite ${from}:<name>`
  ];
}

/** Those with something to say come first, since a long list is cut. */
function readLines(read: DependencyReport[]): string[] {
  const worst = (d: DependencyReport) => (d.findings.length > 0 ? SEVERITIES.indexOf(d.findings[0].severity) : SEVERITIES.length) + (d.status === "error" || d.status === "ungraded" ? 0 : 0.5);
  const sorted = [...read].sort((a, b) => worst(a) - worst(b));
  const lines = sorted.slice(0, SHOWN_NEW).flatMap((d) => {
    const found = counts(countBySeverity(d.findings));
    const result = {
      graded: `${d.score}/100 (${gradeOf(d.score)}), ${found}`,
      ungraded: `no score: ${d.reason}${d.findings.length > 0 ? `; found so far: ${found}` : ""}`,
      empty: `nothing to check: ${d.reason}`,
      error: `NOT READ: ${d.reason}`
    }[d.status];
    // Under an alias another package gets installed, and then its name is shown as well.
    const read = d.target?.replace(/^(?:npm|pypi):/, "");
    const version = ["@", "=="].map((sign) => d.name + sign).find((start) => read?.startsWith(start));
    const which = read === undefined ? "" : `, read in version ${read.slice(version?.length ?? 0)}`;
    return [
      `New dependency ${printable(`${d.name} ${d.wanted}`.trim(), SHOWN_DEPENDENCY)}${which}: ${result}`,
      ...d.findings.filter((f) => f.severity !== "low").slice(0, SHOWN_PLACES).map((f) => `  [${f.severity.toUpperCase()}] ${f.rule} ${f.title}${f.file === undefined ? "" : `  ${placeOf(f)}`}`)
    ];
  });
  return [
    ...lines,
    ...(sorted.length > SHOWN_NEW ? [`and ${sorted.length - SHOWN_NEW} more new dependencies, all of them in the JSON report`] : []),
    "New dependencies count neither for the score nor for the verdict. What they install in turn was not read"
  ];
}

function comparisonLines(c: Comparison): string[] {
  const lines = ["", summaryOf(c), ...newDependencies(c).map((line) => `  ${line}`)];
  const list = (label: string, changes: Change[], most: number) => {
    const problems = group(changes) as Change[][];
    for (const [f, ...again] of problems.slice(0, most)) {
      const places = [f, ...again].filter((p) => p.file !== undefined).slice(0, SHOWN_PLACES).map(placeOf);
      const more = again.length + 1 - places.length;
      lines.push(`  ${label} [${f.severity.toUpperCase()}] ${f.rule} ${f.title}${places.length === 0 ? "" : `  ${places.join(", ")}${more > 0 ? ` and ${more} more` : ""}`}`);
    }
    const rest = problems.slice(most).flat().length;
    if (rest > 0) lines.push(`  and ${rest} more ${label.toLowerCase()}, all of them in the JSON report`);
  };
  list("New", c.added, SHOWN_NEW);
  list("Gone", c.gone, SHOWN_PER_LAYER);
  return [...lines, ...c.notes.map((note) => `  Note: ${note}`)];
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

function findingLines(f: Finding, snippet: string | undefined): string[] {
  const where = f.file === undefined ? "" : `  ${placeOf(f)}`;
  return [`  [${f.severity.toUpperCase()}] ${f.rule} ${f.title}${where}`, `      ${f.message}`, ...(snippet === undefined ? [] : [`      > ${snippet}`]), ...(f.alsoAt?.length ? [`      Also ${elsewhere(f)}`] : [])];
}

function againLine(f: Finding): string {
  const copy = f.alsoAt?.length ? `, also ${elsewhere(f)}` : "";
  return `      Again at ${placeOf(f)}${copy}${f.snippet === undefined ? "" : `  > ${f.snippet}`}`;
}

function placeOf({ file, line }: Finding): string {
  return `${file}${line === undefined ? "" : `:${line}`}`;
}

/**
 * Findings that say the same about different places, the first of each in the
 * order they came in. Only the text report puts them together: everywhere else
 * each one counts and stands for itself.
 */
function group(findings: Finding[]): Finding[][] {
  const groups = new Map<unknown, Finding[]>();
  for (const f of findings) {
    // Without a file there is no place to tell them apart by.
    const key = f.file === undefined ? f : JSON.stringify([f.severity, f.rule, f.title, f.message]);
    const known = groups.get(key);
    if (known === undefined) groups.set(key, [f]);
    else known.push(f);
  }
  return [...groups.values()];
}

/** The other places of a finding, in a few words. */
export function elsewhere({ alsoAt = [] }: Finding): string {
  return `in ${alsoAt.slice(0, 2).map((p) => `${p.file}:${p.line}`).join(", ")}${alsoAt.length > 2 ? ` and ${alsoAt.length - 2} more` : ""}`;
}

function sameLine({ layer, finding: f }: Sighting): string[] {
  return [`      Same line, ${titles([layer])}: [${f.severity.toUpperCase()}] ${f.rule} ${f.title}`, `        ${f.message}`];
}

/**
 * Which findings to show together: those of other layers move under the most
 * severe one of their line. Only when that one is sure to be shown, so that
 * nothing gets lost behind "and 20 more".
 */
function together(layers: LayerReport[]): { under: Map<Finding, Sighting[]>; moved: Map<Finding, LayerReport> } {
  // The first of each problem. It keeps that place, since what moves away only makes the list shorter.
  const shown = new Set(layers.flatMap((l) => group(l.findings).slice(0, SHOWN_PER_LAYER).map(([first]) => first)));
  const under = new Map<Finding, Sighting[]>();
  const moved = new Map<Finding, LayerReport>();
  for (const { sightings: [first, ...rest] } of overlapsOf(layers)) {
    // One that stands under another has nobody under it, and the other way round.
    if (!shown.has(first.finding) || moved.has(first.finding)) continue;
    const known = under.get(first.finding) ?? [];
    const others = rest.filter((s) => s.layer !== first.layer && !moved.has(s.finding) && !under.has(s.finding)).slice(0, SHOWN_PER_LINE - known.length);
    if (others.length === 0) continue;
    under.set(first.finding, [...known, ...others]);
    for (const { finding } of others) moved.set(finding, first.layer);
  }
  return { under, moved };
}

/** Shows control and invisible characters as codes, so text from a hostile target cannot repaint the terminal. */
export function printable(line: string, longest = LONGEST_LINE): string {
  const short = line.length > longest ? `${line.slice(0, longest)}… (cut, in full in the JSON report)` : line;
  return short.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => `\\u{${(c.codePointAt(0) as number).toString(16)}}`);
}
