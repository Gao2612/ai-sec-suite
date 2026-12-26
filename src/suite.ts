import path from "node:path";
import { LAYERS, type Layer } from "./layers.js";
import { runTool } from "./runTool.js";
import { countBySeverity, gradeOf, mostSevereFirst, summarize } from "./score.js";
import { kindOf } from "./target.js";
import { UsageError, type LayerReport, type LayerStatus, type SuiteOptions, type SuiteReport, type ToolOutcome } from "./types.js";
import { VERSION } from "./version.js";

const DEFAULT_TIMEOUT_MS = 900_000;

export async function runSuite(options: SuiteOptions): Promise<SuiteReport> {
  const kind = options.target === undefined ? undefined : kindOf(options.target);
  // The full path, because the tools start in another folder. It also keeps a name like "-x" from reading as an option.
  const forTools = kind === undefined || kind === "package" ? options : { ...options, target: path.resolve(options.target as string) };
  const plans = LAYERS.map((layer) => {
    const asked = options.layers?.includes(layer.id);
    if (asked === false) return { layer, plan: { skip: "left out as asked" } };
    const plan = layer.plan(forTools, kind);
    if (asked && "skip" in plan) throw new UsageError(`The ${layer.id} layer cannot run: ${plan.skip}`);
    return { layer, plan };
  });
  if (plans.every(({ plan }) => "skip" in plan)) throw new UsageError("Nothing to run: give a target, --ingest-cmd or --agent-cmd");

  // One at a time: the benchmarks start local servers and may drive a local model.
  const layers: LayerReport[] = [];
  for (const { layer, plan } of plans) {
    if ("skip" in plan) {
      layers.push(describe(layer, "skipped", { reason: plan.skip }));
      continue;
    }
    options.onLayer?.(layer.title, layer.tool);
    try {
      const report = await runTool(layer.tool, plan.args, { toolsDir: options.toolsDir, timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS, isolated: layer.readsTarget });
      const outcome = layer.read(report);
      layers.push(describe(layer, outcome.status, outcome));
    } catch (err) {
      layers.push(describe(layer, "error", { reason: err instanceof Error ? err.message : String(err) }));
    }
  }

  return {
    tool: "ai-sec-suite",
    version: VERSION,
    schemaVersion: 1,
    target: options.target ?? null,
    timestamp: new Date().toISOString(),
    ...summarize(layers, Object.fromEntries(LAYERS.map((l) => [l.id, l.weight]))),
    layers
  };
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
