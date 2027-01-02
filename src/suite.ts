import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asideNote, hasSevereAside } from "./aside.js";
import { withoutLogins } from "./excerpt.js";
import type { FolderReport } from "./folderWorker.js";
import { compareReports, LEFT_OUT, masked, maskedFinding } from "./compare.js";
import { readDependencies, readPackages } from "./dependencies.js";
import { inTurn } from "./inTurn.js";
import { LAYERS, type Layer } from "./layers.js";
import { describeOverlaps } from "./overlaps.js";
import { runScript, runTool } from "./runTool.js";
import { countBySeverity, gradeOf, mostSevereFirst, summarize } from "./score.js";
import { kindOf } from "./target.js";
import { unpack, type Unpacked } from "./unpack.js";
import { UsageError, type LayerReport, type LayerStatus, type LockedPackages, type SuiteOptions, type SuiteReport, type ToolOutcome } from "./types.js";
import { VERSION } from "./version.js";

const DEFAULT_TIMEOUT_MS = 900_000;

export async function runSuite({ compare, ...options }: SuiteOptions): Promise<SuiteReport> {
  let earlier = typeof compare === "string" ? undefined : compare;
  if (typeof compare === "string") {
    const layers = options.layers?.filter((id) => LAYERS.find((l) => l.id === id)?.readsTarget);
    if (options.target === undefined || layers?.length === 0) throw new UsageError("Only the layers that read a target can compare it with another one");
    if ([options.ingestCmd, options.ingestAdapter, options.agentCmd, options.agentAdapter].some((o) => o !== undefined)) throw new UsageError("An adapter tests the same program, whatever the target is. To compare its results, take an earlier JSON report");
    earlier = await scan({
      target: compare,
      ...(layers === undefined ? {} : { layers }),
      exclude: options.exclude,
      timeoutMs: options.timeoutMs,
      toolsDir: options.toolsDir,
      onLayer: options.onLayer && ((title, tool) => options.onLayer?.(`${title} of ${compare}`, tool))
    }, true);
  }
  const report = await scan(options, earlier !== undefined);
  const comparison = earlier && compareReports(earlier, report);
  const registry = /^(npm|pypi):./.exec(report.target ?? "")?.[1] as "npm" | "pypi" | undefined;
  const added = comparison?.dependencies?.added ?? {};
  // The names in an archive on this computer can be private, so they are not looked up.
  if (comparison?.dependencies !== undefined && registry !== undefined && Object.keys(added).length > 0 && report.layers.some((l) => l.id === "supply" && l.status !== "skipped")) {
    comparison.dependencies.read = await readDependencies(registry, added, { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, onLayer: options.onLayer });
  }
  if (comparison?.packages !== undefined && report.layers.some((l) => l.id === "supply" && l.status !== "skipped")) {
    comparison.packages.read = await readPackages(comparison.packages, earlier?.locked?.packages ?? [], { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, onLayer: options.onLayer });
  }
  // The code of a published package is public. Any other can hold what no mask knows, and reports end up in build logs.
  const isPublic = (target: string | null) => options.showCode === true || (target !== null && /^(?:npm|pypi):./.test(target));
  if (!isPublic(report.target)) {
    for (const f of [...report.layers.flatMap((l) => l.findings), ...(comparison?.added ?? [])]) delete f.snippet;
  }
  if (comparison !== undefined && typeof compare === "string" && !isPublic(compare)) for (const f of comparison.gone) delete f.snippet;
  return comparison === undefined ? report : { ...report, comparison };
}

/** One run of the layers. The findings hold the code that they are about. */
async function scan(options: SuiteOptions, comparing = false): Promise<SuiteReport> {
  const kind = options.target === undefined ? undefined : kindOf(options.target);
  // The full path, because the tools start in another folder. It also keeps a name like "-x" from reading as an option.
  const forTools = kind === undefined || kind === "package" ? options : { ...options, target: path.resolve(options.target as string) };
  const packed = kind === "package" || kind === "archive";
  const plans = LAYERS.map((layer) => {
    const asked = options.layers?.includes(layer.id);
    if (asked === false) return { layer, plan: { skip: LEFT_OUT } };
    // What there is to read only shows once the package is unpacked.
    if (packed && layer.needsUnpacking) return { layer, plan: { args: [] } };
    const plan = layer.plan(forTools, kind);
    if (asked && "skip" in plan) throw new UsageError(`The ${layer.id} layer cannot run: ${plan.skip}`);
    return { layer, plan };
  });
  if (plans.every(({ plan }) => "skip" in plan)) throw new UsageError("Nothing to run: give a target, --ingest-cmd or --agent-cmd");

  const limits = { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  // To compare, it also takes the list of what the package installs.
  const unpacking = packed && (comparing || plans.some(({ layer, plan }) => layer.needsUnpacking && "args" in plan)) ? unpack(forTools.target as string, limits) : undefined;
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
      return describe(layer, outcome.status, outcome);
    } catch (err) {
      return describe(layer, "error", { reason: err instanceof Error ? err.message : String(err) });
    }
  };

  const layers: LayerReport[] = [];
  const reading = kind === "folder" ? lockedIn(forTools.target as string, options.exclude, limits.timeoutMs) : undefined;
  let resolved: string | undefined;
  let dependencies: Record<string, string> | undefined;
  try {
    const tasks = (reading: boolean) => plans.filter(({ layer }) => layer.readsTarget === reading).map((p) => () => runLayer(p));
    // With one processor to share, each tool would only take longer and come closer to its time limit.
    layers.push(...(await inTurn(tasks(true), os.availableParallelism() > 1 ? Infinity : 1)));
    // One at a time: the benchmarks start local servers and may drive a local model.
    layers.push(...(await inTurn(tasks(false), 1)));
  } finally {
    const unpacked = await unpackedOrNot;
    if (kind === "package") resolved = unpacked?.target;
    dependencies = unpacked?.dependencies && masked(unpacked.dependencies);
    unpacked?.remove();
  }

  const locked = await reading;
  return {
    tool: "ai-sec-suite",
    version: VERSION,
    schemaVersion: 1,
    target: options.target ?? null,
    ...(resolved === undefined ? {} : { resolved }),
    ...(dependencies === undefined ? {} : { dependencies }),
    ...(locked === undefined ? {} : { locked }),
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

/** What the lockfiles install. In a process of its own, like all that reads the files of a project. */
async function lockedIn(folder: string, exclude: string[] = [], timeoutMs: number): Promise<LockedPackages> {
  try {
    const worker = path.join(path.dirname(fileURLToPath(import.meta.url)), "lockfiles.js");
    return (await runScript(worker, [folder, ...exclude], { timeoutMs: Math.min(timeoutMs, 60_000), isolated: true })) as LockedPackages;
  } catch (err) {
    return { packages: [], notRead: { "the lockfiles": err instanceof Error ? err.message : String(err) } };
  }
}

function describe(layer: Layer, status: LayerStatus, outcome: Partial<ToolOutcome>): LayerReport {
  const score = outcome.score ?? null;
  const findings = mostSevereFirst((outcome.findings ?? []).map(maskedFinding));
  return {
    id: layer.id,
    title: layer.title,
    tool: layer.tool,
    toolVersion: outcome.toolVersion ?? null,
    status,
    score,
    grade: gradeOf(score),
    weight: 0,
    ...(outcome.reason !== undefined ? { reason: withoutLogins(outcome.reason) } : {}),
    bySeverity: countBySeverity(findings),
    findings,
    notes: (outcome.notes ?? []).map(withoutLogins)
  };
}
