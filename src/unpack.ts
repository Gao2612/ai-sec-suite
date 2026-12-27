import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fileOf, makeFolder, removeFolder, runScript, type RunToolOptions } from "./runTool.js";
import type { LayerId, ToolOutcome } from "./types.js";
import type { UnpackReport } from "./unpackWorker.js";

/**
 * Folders that the tools pass over, because in a project they hold generated
 * code. In a published package they hold the code that runs. Bundled
 * dependencies in node_modules stay out.
 */
const PASSED_OVER = /^(?:dist|dist-test|build|out|target|vendor|coverage|\.next|\.git|\.?venv|\.tox|site-packages|__pycache__)$/i;

/** What a package looks like to the tools that only read folders. */
export interface Unpacked {
  folder: string;
  /** The target with the exact version that was unpacked. */
  target: string;
  /** Says of itself that it is an MCP server, an agent or an AI app. */
  aiSoftware: boolean;
  /** The name a path of the package has in `folder`. */
  rename(file: string): string;
  /** Gives the files in a tool's report their real names back. */
  restore(report: unknown): unknown;
  /** Adds what the tool cannot know: which files it never got to see. */
  complete(layer: LayerId, outcome: ToolOutcome): ToolOutcome;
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
  const rename = (file: string) => renamed(file, mark);
  try {
    const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), "unpackWorker.js");
    const report = (await runScript(worker, [loader, target, folder, mark], { timeoutMs: options.timeoutMs, isolated: true })) as UnpackReport;
    return {
      folder,
      target: report.target,
      aiSoftware: report.aiSoftware,
      rename,
      restore: (r) => JSON.parse(JSON.stringify(r).replaceAll(`${folder}${path.sep}`, "").replaceAll(mark, "")) as unknown,
      complete: (layer, outcome) => complete(layer, outcome, report),
      remove: () => removeFolder(folder)
    };
  } catch (err) {
    removeFolder(folder);
    throw new Error(`the package could not be unpacked: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function renamed(file: string, mark: string): string {
  return file
    .split("/")
    .map((part) => (PASSED_OVER.test(part) ? part + mark : part))
    .join("/");
}

function complete(layer: LayerId, outcome: ToolOutcome, { missing, bundled, source, others }: UnpackReport): ToolOutcome {
  const relevant = missing.filter((file) => (layer === "code" ? /\.(?:[cm]?[jt]sx?|pyw?|go|sh|bash|html?|vue)$/i : /\.(?:jsonc?|json5|ya?ml|toml|mdx?|mcpb|dxt)$|dockerfile/i).test(file));
  const built = outcome.findings.filter((f) => (f.severity === "critical" || f.severity === "high") && f.file?.split("/").some((part) => PASSED_OVER.test(part))).length;
  const notes = [
    ...outcome.notes,
    ...(layer === "code" && built > 0 ? [`${built} of the high and critical findings are in built files, which can hold bundled libraries. Look whose code it is before you judge the package by them`] : []),
    ...(layer === "code" && bundled > 0 ? [`Bundled dependencies and minified files were not read by this layer (files: ${bundled})`] : []),
    ...(others.length > 0 ? [`Only ${source} was read by this layer, not ${others.join(", ")}`] : [])
  ];
  if (relevant.length === 0) return { ...outcome, notes };
  const reason = `files could not be unpacked: ${relevant.slice(0, 3).join(", ")}${relevant.length > 3 ? ` and ${relevant.length - 3} more` : ""}`;
  return { ...outcome, notes, status: "ungraded", score: null, reason: outcome.status === "ungraded" ? `${outcome.reason}; ${reason}` : reason };
}
