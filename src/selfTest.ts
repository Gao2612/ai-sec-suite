import path from "node:path";
import { fileURLToPath } from "node:url";
import { runSuite } from "./suite.js";
import type { LayerId, SuiteOptions, SuiteReport, Verdict } from "./types.js";

export interface SelfTestCase {
  name: string;
  report: SuiteReport;
  problems: string[];
}

/** Runs the whole chain on one sample set for each verdict it can give. */
export async function runSelfTest(options: Pick<SuiteOptions, "toolsDir" | "onLayer"> = {}): Promise<SelfTestCase[]> {
  const samples = findSamples();
  const at = (name: string) => path.join(samples, name);
  const adapters = (pipeline: string, agent: string) => ({ ingestAdapter: at(`adapters/${pipeline}.mjs`), agentAdapter: at(`adapters/${agent}.mjs`) });
  return [
    // Every layer must object.
    await check("risky set", { verdict: "do-not-use", severe: ["code", "supply", "config", "ingestion", "agent"], atMost: 39 }, {
      ...options,
      target: at("risky-server"),
      ...adapters("raw-pipeline", "naive-agent")
    }),
    // No layer may object.
    await check("clean set", { verdict: "ok", severe: [], atLeast: 100 }, {
      ...options,
      target: at("clean-server"),
      ...adapters("safe-pipeline", "guarded-agent")
    }),
    // One open port and nothing else.
    await check("review set", { verdict: "review", severe: ["code", "config"], atMost: 74 }, { ...options, target: at("review-server") }),
    // Nothing wrong, but not everything could be looked at.
    await check("unread set", { verdict: "incomplete", severe: [], open: ["code", "ingestion"] }, {
      ...options,
      target: at("unread-server"),
      ingestAdapter: at("adapters/partial-pipeline.mjs")
    })
  ];
}

interface Expected {
  verdict: Verdict;
  /** Layers that must report something high or critical. The others must not. */
  severe: LayerId[];
  /** Layers that must withhold their score. The others that run must not, and then there is no total. */
  open?: LayerId[];
  atLeast?: number;
  atMost?: number;
}

async function check(name: string, expected: Expected, options: SuiteOptions): Promise<SelfTestCase> {
  const report = await runSuite(options);
  const { score } = report.summary;
  const problems = report.verdict === expected.verdict ? [] : [`the verdict is ${report.verdict}, not ${expected.verdict}`];
  for (const l of report.layers) {
    if (l.status === "skipped" || l.status === "empty") continue;
    const status = expected.open?.includes(l.id) ? "ungraded" : "graded";
    if (l.status !== status) problems.push(`${l.id}: ${l.status}, not ${status}${l.reason === undefined ? "" : ` (${l.reason})`}`);
    const severe = l.bySeverity.critical + l.bySeverity.high > 0;
    if (severe !== expected.severe.includes(l.id)) problems.push(`${l.id}: ${severe ? "objected to a clean sample" : "missed the planted problem"}`);
  }
  for (const id of [...expected.severe, ...(expected.open ?? [])]) {
    if (["skipped", "empty"].includes(report.layers.find((l) => l.id === id)?.status as string)) problems.push(`${id}: did not run`);
  }
  if (expected.open !== undefined ? score !== null : score === null || score > (expected.atMost ?? 100) || score < (expected.atLeast ?? 0)) problems.push(`the total is ${score}`);
  return { name, report, problems };
}

function findSamples(): string {
  // dist/ when installed, dist-test/src/ in the unit tests.
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, here.endsWith(path.join("dist-test", "src")) ? "../../samples" : "../samples");
}
