import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { overlapsOf } from "./overlaps.js";
import { elsewhere, newDependencies, printable, safeJson, summaryOf } from "./report.js";
import { titles } from "./score.js";
import { kindOf } from "./target.js";
import { SEVERITIES, type Finding, type LayerId, type LayerReport, type Severity, type SuiteReport } from "./types.js";

/** GitHub shows no more than this for one upload, and refuses a file with over 25,000. */
const MAX_RESULTS = 5000;
const LONGEST_MESSAGE = 1000;

const LEVEL: Record<Severity, "error" | "warning" | "note"> = { critical: "error", high: "error", medium: "warning", low: "note" };
/** GitHub code scanning ranks a rule by this number. */
const SECURITY_SEVERITY: Record<Severity, string> = { critical: "9.5", high: "8.0", medium: "5.5", low: "2.0" };

interface Found {
  layer: LayerReport;
  finding: Finding;
}

export interface SarifContext {
  /** Paths are written relative to this folder. In a workflow it is the root of the repository. */
  cwd: string;
  /** Files that wrap the pipeline and the agent. Findings of those layers name no file of their own. */
  adapters?: Partial<Record<LayerId, string>>;
}

/** One SARIF run for the whole suite, for GitHub code scanning and other viewers. */
export function formatSarif(report: SuiteReport, context: SarifContext = { cwd: process.cwd() }): string {
  const found = SEVERITIES.flatMap((s) => report.layers.flatMap((layer): Found[] => layer.findings.filter((f) => f.severity === s).map((finding) => ({ layer, finding }))));
  const shown = found.slice(0, MAX_RESULTS);
  const rules = new Map<string, { worst: Found; titles: Set<string>; index: number }>();
  for (const f of shown) {
    const rule = rules.get(f.finding.rule) ?? { worst: f, titles: new Set(), index: rules.size };
    rule.titles.add(f.finding.title);
    rules.set(f.finding.rule, rule);
  }

  // Every finding keeps its own result, since each can be dismissed on its own.
  const others = new Map<Finding, Set<string>>();
  for (const { sightings } of overlapsOf(report.layers)) {
    for (const layer of new Set(sightings.map((s) => s.layer))) {
      const names = sightings.filter((s) => s.layer !== layer).slice(0, 3).map((s) => `${s.finding.rule} of ${titles([s.layer])}`);
      for (const { finding } of sightings.filter((s) => s.layer === layer)) others.set(finding, new Set([...(others.get(finding) ?? []), ...names]));
    }
  }
  const alsoHere = (f: Finding) => {
    const parts = [...(f.alsoAt?.length ? [`also ${elsewhere(f)}`] : []), ...(others.has(f) ? [`same line: ${[...(others.get(f) as Set<string>)].slice(0, 3).join(", ")}`] : [])];
    return parts.length > 0 ? ` (${parts.join("; ")})` : "";
  };

  const placeOf = (layer: LayerId, f: Finding) => JSON.stringify([layer, f.severity, f.rule, f.title, f.message, f.file, f.line]);
  const added = report.comparison && new Set(report.comparison.added.map((f) => placeOf(f.layer, f)));

  return safeJson({
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "ai-sec-suite",
            version: report.version,
            informationUri: "https://github.com/Gao2612/ai-sec-suite",
            rules: [...rules].map(([id, { worst, titles }]) => ({
              id,
              // Some rules cover several problems, and then no single title fits.
              shortDescription: { text: line(titles.size === 1 ? worst.finding.title : `${worst.layer.title}: ${id}`) },
              helpUri: `https://github.com/Gao2612/${worst.layer.tool}`,
              properties: { tags: ["security", worst.layer.tool], "security-severity": SECURITY_SEVERITY[worst.finding.severity] }
            }))
          }
        },
        // A layer that failed must not look like a layer without findings.
        invocations: [{ executionSuccessful: report.layers.every((l) => l.status !== "error"), toolExecutionNotifications: notifications(report, found.length) }],
        properties: {
          verdict: report.verdict,
          score: report.summary.score,
          grade: report.summary.grade,
          layers: report.layers.map((l) => ({ id: l.id, tool: l.tool, toolVersion: l.toolVersion, status: l.status, score: l.score }))
        },
        results: shown.map(({ layer, finding }) => ({
          ruleId: finding.rule,
          ruleIndex: rules.get(finding.rule)?.index,
          level: LEVEL[finding.severity],
          ...(added === undefined ? {} : { baselineState: added.has(placeOf(layer.id, finding)) ? "new" : "unchanged" }),
          message: { text: line(`${finding.title}${insideOf(report.target, layer, finding)}${alsoHere(finding)}: ${finding.message}${codeOf(report.target, layer, finding)}`) },
          locations: [{ physicalLocation: locate(report.target, layer, finding, context) }],
          properties: { severity: finding.severity, layer: layer.id }
        }))
      }
    ]
  });
}

function notifications(report: SuiteReport, found: number): object[] {
  const notes = report.layers.flatMap((l) => {
    const limits = l.notes.map((note) => ({ level: "note", message: { text: line(`${l.title}: ${note}`) } }));
    if (l.status === "graded" || l.status === "empty") return limits;
    const level = l.status === "error" ? "error" : l.status === "ungraded" ? "warning" : "note";
    const what = l.status === "error" ? "failed" : l.status === "ungraded" ? "has no score" : "was not tested";
    return [{ level, message: { text: line(`${l.title} ${what}: ${l.reason}`) } }, ...limits];
  });
  const c = report.comparison;
  notes.unshift({ level: "note", message: { text: line(report.verdictText) } }, ...(c === undefined ? [] : [summaryOf(c), ...newDependencies(c), ...c.notes].map((text) => ({ level: "note", message: { text: line(text) } }))));
  if (found > MAX_RESULTS) notes.push({ level: "warning", message: { text: `Only the ${MAX_RESULTS} most severe of ${found} findings are listed` } });
  return notes;
}

/** GitHub drops a result without a location, so every finding gets the nearest file there is. */
function locate(target: string | null, layer: LayerReport, finding: Finding, { cwd, adapters }: SarifContext): object {
  const region = finding.line === undefined ? {} : { region: { startLine: finding.line, ...(finding.snippet === undefined ? {} : { snippet: { text: line(finding.snippet) } }) } };
  const at = (uri: string, extra: object = {}) => ({ artifactLocation: { uri }, ...extra });
  if (layer.id === "ingestion" || layer.id === "agent" || target === null) return at(fileUri(adapters?.[layer.id] ?? layer.tool, cwd));
  const kind = kindOf(target);
  // The files of a published package are not on this disk.
  if (kind === "package") return at(finding.file === undefined ? encode(target) : encode(finding.file), region);
  if (kind === "folder") {
    const file = finding.file ?? ".";
    const outer = archiveOf(target, file);
    return at(fileUri(path.join(target, outer ?? file), cwd), outer === undefined ? region : {});
  }
  // A line inside a packed file is no line of the packed file itself.
  return at(fileUri(target, cwd), finding.file === path.basename(target) ? region : {});
}

/** The archive in a folder that holds a file such as `lib/a.zip!/index.js`. Undefined when that is a file of its own. */
function archiveOf(folder: string, file: string): string | undefined {
  if (!file.includes("!/") || fs.existsSync(path.join(folder, file))) return undefined;
  for (let at = file.indexOf("!/"); at >= 0; at = file.indexOf("!/", at + 1)) {
    if (fs.statSync(path.join(folder, file.slice(0, at)), { throwIfNoEntry: false })?.isFile()) return file.slice(0, at);
  }
  return undefined;
}

/** Names the file in the message when the location can only point to the archive around it. */
function insideOf(target: string | null, layer: LayerReport, { file, line: at }: Finding): string {
  if (target === null || file === undefined || layer.id === "ingestion" || layer.id === "agent") return "";
  const kind = kindOf(target);
  const packed = kind === "folder" ? archiveOf(target, file) !== undefined : kind !== "package" && file !== path.basename(target);
  return packed ? ` in ${file}${at === undefined ? "" : `, line ${at}`}` : "";
}

/** The line of code, for a finding whose location cannot hold it. */
function codeOf(target: string | null, layer: LayerReport, finding: Finding): string {
  return finding.snippet === undefined || insideOf(target, layer, finding) === "" ? "" : ` Code: ${finding.snippet}`;
}

function fileUri(file: string, cwd: string): string {
  const full = path.resolve(cwd, file);
  const inside = path.relative(cwd, full);
  if (inside === "") return ".";
  return inside.startsWith("..") || path.isAbsolute(inside) ? pathToFileURL(full).href : encode(inside.split(path.sep).join("/"));
}

/** Also encodes the colon, which would read as a scheme. Half a surrogate pair cannot be encoded. */
function encode(file: string): string {
  return file.replace(/[\ud800-\udfff]/gu, "\ufffd").split("/").map(encodeURIComponent).join("/");
}

function line(text: string): string {
  return printable(text, LONGEST_MESSAGE);
}
