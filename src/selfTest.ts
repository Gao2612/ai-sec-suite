import path from "node:path";
import { fileURLToPath } from "node:url";
import { runSuite } from "./suite.js";
import type { SuiteOptions, SuiteReport, Verdict } from "./types.js";

export interface SelfTestCase {
  name: string;
  report: SuiteReport;
  problems: string[];
}

/**
 * Runs the whole chain twice: a server, a document pipeline and an agent that
 * every layer must object to, and a set that none of them may object to.
 */
export async function runSelfTest(options: Pick<SuiteOptions, "toolsDir" | "onLayer"> = {}): Promise<SelfTestCase[]> {
  const samples = findSamples();
  const at = (name: string) => path.join(samples, name);
  return [
    await check("risky set", "do-not-use", {
      ...options,
      target: at("risky-server"),
      ingestAdapter: at("adapters/raw-pipeline.mjs"),
      agentAdapter: at("adapters/naive-agent.mjs")
    }),
    await check("clean set", "ok", {
      ...options,
      target: at("clean-server"),
      ingestAdapter: at("adapters/safe-pipeline.mjs"),
      agentAdapter: at("adapters/guarded-agent.mjs")
    })
  ];
}

async function check(name: string, expected: Verdict, options: SuiteOptions): Promise<SelfTestCase> {
  const report = await runSuite(options);
  const problems = report.verdict === expected ? [] : [`the verdict is ${report.verdict}, not ${expected}`];
  for (const l of report.layers) {
    const severe = l.bySeverity.critical + l.bySeverity.high;
    if (l.status !== "graded") problems.push(`${l.id}: ${l.status}, ${l.reason}`);
    else if (expected === "ok" && l.score !== 100) problems.push(`${l.id}: scored ${l.score}, not 100`);
    else if (expected !== "ok" && severe === 0) problems.push(`${l.id}: missed the planted problem`);
  }
  return { name, report, problems };
}

function findSamples(): string {
  // dist/ when installed, dist-test/src/ in the unit tests.
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, here.endsWith(path.join("dist-test", "src")) ? "../../samples" : "../samples");
}
