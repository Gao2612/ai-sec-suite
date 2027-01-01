import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asideNote } from "./aside.js";
import { fileOf, makeFolder, removeFolder, runScript, type RunToolOptions } from "./runTool.js";
import { mostSevereFirst } from "./score.js";
import type { Finding, LayerId, ToolOutcome } from "./types.js";
import type { UnpackReport, View } from "./unpackWorker.js";

/**
 * Folders that the tools pass over, because in a project they hold generated
 * code. In a published package they hold the code that runs. Bundled
 * dependencies in node_modules stay out.
 */
const PASSED_OVER = /^(?:dist|dist-test|build|out|target|vendor|coverage|\.next|\.git|\.?venv|\.tox|site-packages|__pycache__)$/i;

/** What a package looks like to the tools that only read folders. */
export interface Unpacked {
  /** Every way in which the package unpacks, the usual one first. The tools have to read all of them. */
  views: View[];
  /** The target with the exact version that was unpacked. */
  target: string;
  /** Says of itself that it is an MCP server, an agent or an AI app. */
  aiSoftware: boolean;
  dependencies?: Record<string, string>;
  /** The name a path of the package has in the folders. */
  rename(file: string): string;
  /** Gives the files in a tool's report their real names back. */
  restore(report: unknown): unknown;
  /** Puts the outcomes for all views together, and adds which files the tool never got to see. */
  complete(layer: LayerId, outcomes: ToolOutcome[], exclude?: string[]): ToolOutcome;
  remove(): void;
}

/**
 * Unpacks a published package or an archive into a temporary folder. The
 * download and the archive are read by mcp-supply-audit, in a process of its
 * own. Nothing from the package is run.
 */
export async function unpack(target: string, options: Omit<RunToolOptions, "isolated">): Promise<Unpacked> {
  const loader = fileOf("mcp-supply-audit", "library", options.toolsDir);
  const folder = makeFolder();
  // Random, so that no package can hold a folder of the changed name.
  const mark = `-${crypto.randomBytes(6).toString("hex")}`;
  try {
    const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), "unpackWorker.js");
    const report = (await runScript(worker, [loader, target, folder, mark], { timeoutMs: options.timeoutMs, isolated: true })) as UnpackReport;
    return {
      views: report.views,
      target: report.target,
      aiSoftware: report.aiSoftware,
      dependencies: report.dependencies,
      rename: (file) => renamed(file, mark, report.started),
      restore: (r) => JSON.parse(report.views.reduce((text, view) => text.replaceAll(`${view.folder}${path.sep}`, ""), JSON.stringify(r)).replaceAll(mark, "")) as unknown,
      complete: (layer, outcomes, exclude = []) => complete(layer, combine(outcomes, report.views), report, exclude),
      remove: () => removeFolder(folder)
    };
  } catch (err) {
    removeFolder(folder);
    throw new Error(`the package could not be unpacked: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Dependencies keep the name that they are passed over by, but not the ones in `started`. */
export function renamed(file: string, mark: string, started: string[]): string {
  const open = Math.max(0, ...started.filter((s) => `${file}/`.startsWith(s)).map((s) => s.length));
  let at = 0;
  return file
    .split("/")
    .map((part) => {
      const read = PASSED_OVER.test(part) || (part === "node_modules" && at < open);
      at += part.length + 1;
      return read ? part + mark : part;
    })
    .join("/");
}

/** One outcome for all views: the worst of them, with each problem named once. */
export function combine(outcomes: ToolOutcome[], views: View[]): ToolOutcome {
  const [usual] = outcomes;
  if (outcomes.length === 1) return usual;
  const key = (f: Finding) => JSON.stringify([f.severity, f.rule, f.title, f.file, f.line]);
  const findings = [...usual.findings];
  const known = new Set(findings.map(key));
  outcomes.forEach((outcome, i) => {
    if (i === 0) return;
    for (const f of outcome.findings) {
      const { moved, copies } = views[i];
      const usualName = (file: string) => (Object.hasOwn(moved, file) ? moved[file] : file);
      const at = { ...f, ...(f.file !== undefined ? { file: usualName(f.file) } : {}), ...(f.alsoAt !== undefined ? { alsoAt: f.alsoAt.map((p) => ({ ...p, file: usualName(p.file) })) } : {}) };
      const shown = f.file !== undefined && copies.includes(f.file) ? { ...f, file: `${f.file} (another copy)` } : at;
      if (known.has(key(shown))) continue;
      known.add(key(shown));
      findings.push(shown);
    }
  });
  const open = outcomes.find((o) => o.status === "ungraded");
  const scores = outcomes.flatMap((o) => (o.score === null ? [] : [o.score]));
  return {
    toolVersion: usual.toolVersion,
    ...(open !== undefined
      ? { status: "ungraded" as const, score: null, reason: open.reason }
      : scores.length > 0
        ? { status: "graded" as const, score: Math.min(...scores) }
        : { status: "empty" as const, score: null, reason: usual.reason }),
    findings: mostSevereFirst(findings),
    notes: [...new Set(outcomes.flatMap((o) => o.notes)), `The archive holds different files under one name. This layer read it in all ${views.length} ways in which it can unpack`]
  };
}

export const CODE = /\.(?:[cm]?[jt]sx?|pyw?|go|sh|bash|zsh|fish|html?|vue|svelte|rb|php|java|kt|kts|scala|cs|fsx?|rs|c|h|cpp|cxx|hpp|swift|lua|pl|pm|ps1|psm1|bat|cmd)$/i;
/** A name with no ending can be a program that starts with a shebang, unless it is a document that comes with every package. */
const NAMELESS_CODE = /(?:^|\/)(?!(?:readme|licen[cs]e|notice|changelog|authors|contributors|copying|dockerfile)$)[^/.]+$/i;
const CONFIGURATION = /\.(?:jsonc?|json5|ya?ml|toml|ini|conf|cfg|properties|plist|mdx?|mcpb|dxt)$|(?:^|\/)\.env(?:\.[^/]*)?$|dockerfile/i;

function complete(layer: LayerId, outcome: ToolOutcome, { missing, isBundle, programs, installsOnly, aside, bundled, source, others }: UnpackReport, exclude: string[]): ToolOutcome {
  const left = exclude.map((e) => e.replace(/^\.\/|\/+$/g, "")).filter((e) => e !== "");
  const isLeft = ({ file }: { file: string }) => left.some((e) => file === e || file.startsWith(`${e}/`));
  const relevant = missing
    .filter((f) => !isLeft(f))
    // What the archive hides can be anything, unless its name says that it belongs to the other layer.
    .filter(({ file, reason }) => (layer === "code" ? CODE.test(file) || NAMELESS_CODE.test(file) || (reason !== undefined && !CONFIGURATION.test(file)) : CONFIGURATION.test(file) || (reason !== undefined && !path.posix.extname(file))))
    .map(({ file, reason }) => (reason === undefined ? file : `${file} (${reason})`));
  const built = outcome.findings.filter((f) => (f.severity === "critical" || f.severity === "high") && f.file?.split("/").some((part) => PASSED_OVER.test(part))).length;
  const notes = [
    ...outcome.notes,
    ...(layer === "code" ? asideNote(outcome.findings, new Set(aside)) : []),
    ...(layer === "code" && built > 0 ? [`${built} of the high and critical findings are in built files, which can hold bundled libraries. Look whose code it is before you judge the package by them`] : []),
    ...(layer === "code" && bundled > 0 ? [`Bundled dependencies and minified files were not read by this layer (files: ${bundled})`] : []),
    ...(others.length > 0 ? [`Only ${source} was read by this layer, not ${others.join(", ")}`] : [])
  ];
  const elsewhere = layer === "code" ? installsOnly : [];
  // The scanner passes over what is no source code without a word, and here it is what runs.
  const unreadable = layer === "code" ? [...new Map(programs.filter((f) => !isLeft(f)).map(({ file, reason }) => [file, `${file} (${reason})`])).values()] : [];
  const reasons = [
    ...(outcome.status === "ungraded" && outcome.reason !== undefined ? [outcome.reason] : []),
    ...(relevant.length > 0 ? [`files could not be unpacked: ${firstOf(relevant)}`] : []),
    ...(elsewhere.length > 0 ? [`the package holds no code of its own, and what it installs was not read: ${firstOf(elsewhere)}`] : []),
    ...(unreadable.length > 0 ? [`what the ${isBundle ? "bundle" : "package"} starts was not read: ${firstOf(unreadable)}`] : [])
  ];
  if (relevant.length === 0 && unreadable.length === 0 && elsewhere.length === 0) return { ...outcome, notes };
  return { ...outcome, notes, status: "ungraded", score: null, reason: reasons.join("; ") };
}

function firstOf(files: string[]): string {
  return files.slice(0, 3).join(", ") + (files.length > 3 ? ` and ${files.length - 3} more` : "");
}
