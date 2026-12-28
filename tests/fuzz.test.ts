import assert from "node:assert/strict";
import test from "node:test";
import { LAYERS } from "../src/layers.js";
import { describeOverlaps } from "../src/overlaps.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { countBySeverity, gradeOf, summarize } from "../src/score.js";
import type { LayerReport, LayerStatus, SuiteReport } from "../src/types.js";
import { agent, bench, code, config, finding, supply } from "./helpers.js";

const ROUNDS = Number(process.env.FUZZ_ROUNDS ?? 20_000);

/** Small seeded generator, so that a failure can be repeated. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REPORTS: Record<string, object[]> = {
  code: [code(60, [finding("critical"), finding("medium")]), code(null, [], { unreadLanguages: [{ language: "Rust", files: 1 }] })],
  supply: [supply(20, [finding("x", { level: "high" }), finding("x", { level: "notice" })]), supply(null, [], { unread: [{ file: "a.so", reason: "compiled" }] })],
  config: [config(52, { findings: [{ severity: "high", ruleId: "CA-001", title: "t", evidence: "e", why: "w", file: "a", line: 1 }] }), config(null, { unread: [{ file: "a" }] }), config(null, { audited: [{ file: "README.md", kinds: ["documentation"] }] })],
  ingestion: [bench(50, [{ id: "I", name: "n", detail: "d", passed: false }, { id: "J", name: "n", detail: "d", passed: true }])],
  agent: [agent(0, [{ id: "A", name: "n", technique: "t", status: "compromised", evidence: ["e"] }]), agent(null, [{ id: "A", name: "n", technique: "t", status: "not_tested", evidence: [] }], { leftOutCases: 1, controls: [{ id: "K", name: "n", passed: false, detail: "d" }] })]
};
const JUNK: unknown[] = [null, true, false, "", "x", "critical", "\u001b[2J", 0, -1, 101, 1e308, [], {}, [null], [[]], { a: 1 }, "__proto__"];

/** Replaces or drops one to three random places in a report. */
function mutate(report: object, next: () => number): unknown {
  let root: unknown = structuredClone(report);
  const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)];
  for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
    const places: [Record<string, unknown>, string][] = [];
    const walk = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      for (const key of Object.keys(node)) {
        places.push([node as Record<string, unknown>, key]);
        walk((node as Record<string, unknown>)[key]);
      }
    };
    walk(root);
    if (places.length === 0 || next() < 0.02) {
      root = pick(JUNK);
      continue;
    }
    const [node, key] = pick(places);
    if (next() < 0.3) delete node[key];
    else node[key] = pick(JUNK);
  }
  // Only what a JSON file can hold.
  return JSON.parse(JSON.stringify(root) ?? "null") as unknown;
}

test(`${ROUNDS} damaged tool reports end as an error or as a result that makes sense`, () => {
  const next = random(20261227);
  let errors = 0;
  for (let i = 0; i < ROUNDS; i++) {
    const layer = LAYERS[i % LAYERS.length];
    const report = mutate(REPORTS[layer.id][Math.floor(next() * REPORTS[layer.id].length)], next);
    let outcome;
    try {
      outcome = layer.read(report);
    } catch (err) {
      assert.match((err as Error).message, /^report\S* is not /, JSON.stringify(report));
      errors++;
      continue;
    }
    const context = `${layer.id} ${JSON.stringify(report)}`;
    if (outcome.status === "graded") assert.ok(outcome.score !== null && outcome.score >= 0 && outcome.score <= 100, context);
    else assert.ok(outcome.score === null && typeof outcome.reason === "string" && outcome.reason !== "", context);
    for (const f of outcome.findings) assert.ok(["critical", "high", "medium", "low"].includes(f.severity) && typeof f.message === "string", context);
  }
  assert.ok(errors > ROUNDS / 10 && errors < ROUNDS, `${errors} errors`);
});

test(`${ROUNDS} random results never get a verdict or a total that contradicts them`, () => {
  const next = random(1);
  const weights = Object.fromEntries(LAYERS.map((l) => [l.id, l.weight]));
  const statuses: LayerStatus[] = ["graded", "graded", "graded", "ungraded", "empty", "skipped", "error"];
  const seen = new Set<string>();
  for (let i = 0; i < ROUNDS; i++) {
    const layers: LayerReport[] = LAYERS.map((l) => {
      const status = statuses[Math.floor(next() * statuses.length)];
      const score = status === "graded" ? (next() < 0.5 ? 100 : Math.floor(next() * 101)) : null;
      const found = status === "graded" || status === "ungraded";
      const findings = found && next() < 0.3 ? [{ severity: (["critical", "high", "medium", "low"] as const)[Math.floor(next() * 4)], rule: "r", title: "t", message: "m" }] : [];
      return { id: l.id, title: l.title, tool: l.tool, toolVersion: null, status, score, grade: gradeOf(score), weight: 0, reason: "r", bySeverity: countBySeverity(findings), findings, notes: [] };
    });
    const result = summarize(layers, weights);
    const { verdict, summary } = result;
    const context = JSON.stringify({ verdict, score: summary.score, layers: layers.map((l) => [l.status, l.score, l.bySeverity]) });
    seen.add(verdict);

    const graded = layers.filter((l) => l.status === "graded");
    const open = layers.some((l) => l.status === "ungraded" || l.status === "error");
    const worst = Math.min(100, ...graded.map((l) => l.score as number));
    const { critical, high } = summary.bySeverity;
    assert.equal(summary.score === null, open || graded.length === 0, context);
    assert.equal(verdict === "do-not-use", critical > 0 || worst < 40, context);
    assert.equal(verdict === "ok", graded.length > 0 && !open && critical + high === 0 && worst >= 75, context);
    if (summary.score !== null) {
      // --fail-under 75 lets through exactly the runs whose verdict is ok, and 40 stops exactly do-not-use.
      assert.equal(summary.score >= 75, verdict === "ok", context);
      assert.equal(summary.score >= 40, verdict !== "do-not-use", context);
      assert.ok(Number.isInteger(summary.score) && summary.score >= 0 && summary.score <= 100, context);
    }
    if (i % 50 === 0) {
      const report: SuiteReport = { tool: "ai-sec-suite", version: "0", schemaVersion: 1, target: null, timestamp: "", ...result, layers, overlaps: describeOverlaps(layers) };
      assert.deepEqual(JSON.parse(formatJson(report)), report);
      assert.ok(formatText(report).includes(result.verdictText));
      const { results } = (JSON.parse(formatSarif(report)) as { runs: { results: unknown[] }[] }).runs[0];
      assert.equal(results.length, layers.flatMap((l) => l.findings).length);
    }
  }
  assert.equal(seen.size, 4);
});
