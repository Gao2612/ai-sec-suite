import path from "node:path";
import { LAYERS, type Layer } from "./layers.js";
import { describeOverlaps } from "./overlaps.js";
import { runTool } from "./runTool.js";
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

  // One at a time: the benchmarks start local servers and may drive a local model.
  const layers: LayerReport[] = [];
  const limits = { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS };
  let unpacking: Promise<Unpacked> | undefined;
  let unpacked: Unpacked | undefined;
  try {
    for (const { layer, plan } of plans) {
      if ("skip" in plan) {
        layers.push(describe(layer, "skipped", { reason: plan.skip }));
        continue;
      }
      try {
        let args = plan.args;
        let runs: string[][] | undefined;
        if (packed && layer.needsUnpacking) {
          unpacked = await (unpacking ??= unpack(forTools.target as string, limits));
          if (layer.id === "code" && !unpacked.aiSoftware && options.layers === undefined) {
            layers.push(describe(layer, "skipped", { reason: "made for MCP servers and AI apps, and this package does not say it is one; --layers code reads it anyway" }));
            continue;
          }
          const exclude = options.exclude?.map(unpacked.rename);
          runs = unpacked.views.map(({ folder }) => {
            const inFolder = layer.plan({ ...forTools, target: folder, exclude }, "folder");
            return "args" in inFolder ? inFolder.args : [];
          });
        } else if (kind === "package" && layer.id === "supply" && unpacked !== undefined) {
          // The very version that the other layers read, should a new one come out right now.
          args = [unpacked.target, ...args.slice(1)];
        }
        options.onLayer?.(layer.title, layer.tool);
        const outcomes: ToolOutcome[] = [];
        for (const run of runs ?? [args]) {
          const report = await runTool(layer.tool, run, { ...limits, isolated: layer.readsTarget });
          outcomes.push(layer.read(runs !== undefined && unpacked !== undefined ? unpacked.restore(report) : report));
        }
        const outcome = runs !== undefined && unpacked !== undefined ? unpacked.complete(layer.id, outcomes, options.exclude) : outcomes[0];
        // The code of a published package is public. Any other can hold what no mask knows, and reports end up in build logs.
        layers.push(describe(layer, outcome.status, kind === "package" || options.showCode === true ? outcome : withoutCode(outcome)));
      } catch (err) {
        layers.push(describe(layer, "error", { reason: err instanceof Error ? err.message : String(err) }));
      }
    }
  } finally {
    unpacked?.remove();
  }

  return {
    tool: "ai-sec-suite",
    version: VERSION,
    schemaVersion: 1,
    target: options.target ?? null,
    timestamp: new Date().toISOString(),
    ...summarize(layers, Object.fromEntries(LAYERS.map((l) => [l.id, l.weight]))),
    layers,
    overlaps: describeOverlaps(layers)
  };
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
