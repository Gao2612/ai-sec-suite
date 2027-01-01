import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asideNote, hasSevereAside } from "./aside.js";
import type { FolderReport } from "./folderWorker.js";
import { inTurn } from "./inTurn.js";
import { LAYERS, type Layer } from "./layers.js";
import { describeOverlaps } from "./overlaps.js";
import { runScript, runTool } from "./runTool.js";
import { countBySeverity, gradeOf, mostSevereFirst, summarize } from "./score.js";
import { kindOf } from "./target.js";
import { unpack, type Unpacked } from "./unpack.js";
import { UsageError, type LayerReport, type LayerStatus, type SuiteOptions, type SuiteReport, type ToolOutcome } from "./types.js";
import { VERSION } from "./version.js";

const DEFAULT_TIMEOUT_MS = 900_000;

export async function runSuite(options: SuiteOptions): Promise<SuiteReport> {
  const kind = options.target === undefined ? undefined : kindOf(options.target);
  // The full path, because the tools start in another folder. It also keeps a name like "-x" from reading as an option.
  const forTools = kind === undefined || kind === "package" ? options : { ...options, target: path.resolve(options.target as string) };
  const packed = kind === "package" || kind === "archive";
  const plans = LAYERS.map((layer) => {
    const asked = options.layers?.includes(layer.id);
    if (asked === false) return { layer, plan: { skip: "left out as asked" } };
    // What there is to read only shows once the package is unpacked.
    if (packed && layer.needsUnpacking) return { layer, plan: { args: [] } };
    const plan = layer.plan(forTools, kind);
    if (asked && "skip" in plan) throw new UsageError(`The ${layer.id} layer cannot run: ${plan.skip}`);
    return { layer, plan };
  });
  if (plans.every(({ plan }) => "skip" in plan)) throw new UsageError("Nothing to run: give a target, --ingest-cmd or --agent-cmd");

  const limits = { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  const unpacking = packed && plans.some(({ layer, plan }) => layer.needsUnpacking && "args" in plan) ? unpack(forTools.target as string, limits) : undefined;
  // Undefined when that failed. The layers that need the files say so.
  const unpackedOrNot = unpacking?.catch(() => undefined);

  /** Never throws: what goes wrong in one layer is the result of that layer. */
  const runLayer = async ({ layer, plan }: (typeof plans)[number]): Promise<LayerReport> => {
    if ("skip" in plan) return describe(layer, "skipped", { reason: plan.skip });
    try {
      let args = plan.args;
      let runs: string[][] | undefined;
      let unpacked: Unpacked | undefined;
      if (unpacking !== undefined && layer.needsUnpacking) {
        const files = (unpacked = await unpacking);
        if (layer.id === "code" && !files.aiSoftware && options.layers === undefined) {
          return describe(layer, "skipped", { reason: "made for MCP servers and AI apps, and this package does not say it is one; --layers code reads it anyway" });
        }
        const exclude = options.exclude?.map(files.rename);
        runs = files.views.map(({ folder }) => {
          const inFolder = layer.plan({ ...forTools, target: folder, exclude }, "folder");
          return "args" in inFolder ? inFolder.args : [];
        });
      } else if (kind === "package" && layer.id === "supply") {
        // The very version that the other layers read, should a new one come out right now.
        args = [(await unpackedOrNot)?.target ?? args[0], ...args.slice(1)];
      }
      options.onLayer?.(layer.title, layer.tool);
      const outcomes: ToolOutcome[] = [];
      for (const run of runs ?? [args]) {
        const report = await runTool(layer.tool, run, { ...limits, isolated: layer.readsTarget });
        outcomes.push(layer.read(unpacked?.restore(report) ?? report));
      }
      const outcome = unpacked?.complete(layer.id, outcomes, options.exclude) ?? outcomes[0];
      if (layer.id === "code" && kind === "folder" && hasSevereAside(outcome.findings)) outcome.notes.push(...(await projectNote(forTools.target as string, outcome, limits.timeoutMs)));
      // The code of a published package is public. Any other can hold what no mask knows, and reports end up in build logs.
      return describe(layer, outcome.status, kind === "package" || options.showCode === true ? outcome : withoutCode(outcome));
    } catch (err) {
      return describe(layer, "error", { reason: err instanceof Error ? err.message : String(err) });
    }
  };

  const layers: LayerReport[] = [];
  let resolved: string | undefined;
  try {
    const tasks = (reading: boolean) => plans.filter(({ layer }) => layer.readsTarget === reading).map((p) => () => runLayer(p));
    // With one processor to share, each tool would only take longer and come closer to its time limit.
    layers.push(...(await inTurn(tasks(true), os.availableParallelism() > 1 ? Infinity : 1)));
    // One at a time: the benchmarks start local servers and may drive a local model.
    layers.push(...(await inTurn(tasks(false), 1)));
  } finally {
    const unpacked = await unpackedOrNot;
    if (kind === "package") resolved = unpacked?.target;
    unpacked?.remove();
  }

  return {
    tool: "ai-sec-suite",
    version: VERSION,
    schemaVersion: 1,
    target: options.target ?? null,
    ...(resolved === undefined ? {} : { resolved }),
    timestamp: new Date().toISOString(),
    ...summarize(layers, Object.fromEntries(LAYERS.map((l) => [l.id, l.weight]))),
    layers,
    overlaps: describeOverlaps(layers)
  };
}

/** Which severe findings of a project are only in its tests and examples. In a process of its own, because the files can be made to be slow. */
async function projectNote(folder: string, { findings }: ToolOutcome, timeoutMs: number): Promise<string[]> {
  try {
    const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), "folderWorker.js");
    const { unused, used } = (await runScript(worker, [folder], { timeoutMs: Math.min(timeoutMs, 20_000), isolated: true })) as FolderReport;
    return asideNote(findings, new Set(unused), used);
  } catch {
    // The result stands without it.
    return [];
  }
}

function withoutCode(outcome: ToolOutcome): ToolOutcome {
  return { ...outcome, findings: outcome.findings.map(({ snippet: _, ...f }) => f) };
}

function describe(layer: Layer, status: LayerStatus, outcome: Partial<ToolOutcome>): LayerReport {
  const score = outcome.score ?? null;
  const findings = mostSevereFirst(outcome.findings ?? []);
  return {
    id: layer.id,
    title: layer.title,
    tool: layer.tool,
    toolVersion: outcome.toolVersion ?? null,
    status,
    score,
    grade: gradeOf(score),
    weight: 0,
    ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
    bySeverity: countBySeverity(findings),
    findings,
    notes: outcome.notes ?? []
  };
}
