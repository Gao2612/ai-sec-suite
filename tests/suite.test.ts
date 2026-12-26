import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LAYERS } from "../src/layers.js";
import { formatText } from "../src/report.js";
import { runSuite } from "../src/suite.js";
import type { LayerReport, SuiteOptions, SuiteReport } from "../src/types.js";

const cli = path.resolve("dist-test/src/cli.js");
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "suite-test-"));
const write = (dir: string, name: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

const finding = (severity: string, extra: object = {}) => ({ title: "t", message: "m", file: "a.js", line: 3, severity, ...extra });
const code = (score: number | null, findings: object[] = [], extra: object = {}) => ({
  toolVersion: "9.9.9",
  skippedFiles: [],
  unreadLanguages: [],
  summary: { securityScore: score, totalFilesScanned: 4 },
  findings: findings.map((f) => ({ ruleId: "MCP-001", ...f })),
  ...extra
});
const supply = (score: number | null, findings: object[] = [], extra: object = {}) => ({
  toolVersion: "9.9.9",
  summary: { score, filesRead: 4 },
  findings: findings.map((f) => ({ rule: "SA-001", ...f })),
  unread: [],
  notes: [],
  ...extra
});
const config = (score: number | null, extra: object = {}) => ({ version: "9.9.9", summary: { score, files: 1 }, findings: [], unread: [], ...extra });

/** Stand-ins for the five tools. A string is code to run; an object is the report to write. */
function fakeTools(reports: Record<string, object | string>): string {
  const dir = temp();
  for (const { id, tool } of LAYERS) {
    const report = reports[id];
    const script =
      typeof report === "string"
        ? report
        : `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(report ?? {}))}); process.exit(1);`;
    write(dir, `${tool}/package.json`, JSON.stringify({ bin: { [tool]: "./cli.cjs" } }));
    write(dir, `${tool}/cli.cjs`, script);
  }
  return dir;
}

const run = (reports: Record<string, object | string>, options: SuiteOptions = {}): Promise<SuiteReport> => runSuite({ target: temp(), toolsDir: fakeTools(reports), ...options });
const layer = (r: SuiteReport, id: string) => r.layers.find((l) => l.id === id) as LayerReport;

test("the weights add up to 100", () => {
  assert.equal(LAYERS.reduce((sum, l) => sum + l.weight, 0), 100);
});

test("the total is a weighted average of the layers that have a score", async () => {
  const r = await run({ code: code(80), supply: supply(100), config: config(90) });
  // (80 * 25 + 100 * 25 + 90 * 20) / 70
  assert.equal(r.summary.score, 90);
  assert.equal(r.summary.grade, "A");
  assert.equal(r.verdict, "ok");
  assert.match(r.verdictText, /Not tested: document ingestion, agent prompt injection/);
  assert.equal(Math.round(r.layers.reduce((sum, l) => sum + l.weight, 0)), 100);
});

test("a severe finding holds the total down, whatever the average is", async () => {
  const high = await run({ code: code(90, [finding("low"), finding("high")]), supply: supply(100), config: config(100) });
  assert.deepEqual([high.verdict, high.summary.score, high.summary.cappedFrom], ["review", 74, 96]);
  assert.deepEqual(layer(high, "code").findings.map((f) => f.severity), ["high", "low"]);

  const critical = await run({ code: code(100), supply: supply(60, [finding("x", { level: "critical" })]), config: config(100) });
  assert.deepEqual([critical.verdict, critical.summary.score], ["do-not-use", 39]);
});

test("a layer below 40 is a no even without a critical finding", async () => {
  const r = await run({ code: code(30), supply: supply(100), config: config(100) });
  assert.equal(r.verdict, "do-not-use");
  assert.match(r.verdictText, /source code scored below 40/);
});

test("there is no total when a tool withheld its score, and the reason is shown", async () => {
  const unread = { unreadLanguages: [{ language: "Rust", files: 2 }] };
  const r = await run({ code: code(null, [], unread), supply: supply(100), config: config(100) });
  assert.deepEqual([r.verdict, r.summary.score, layer(r, "code").status], ["incomplete", null, "ungraded"]);
  assert.match(formatText(r), /Source code +no score: code was not read: Rust \(2 files\)/);
});

test("a layer with nothing to read neither counts nor blocks", async () => {
  const r = await run({ code: code(80), supply: supply(null, [], { summary: { score: null, filesRead: 0 } }), config: config(null, { summary: { score: null, files: 0 } }) });
  assert.deepEqual([r.verdict, r.summary.score, layer(r, "config").status], ["ok", 80, "empty"]);
});

test("nothing scored at all is not a pass", async () => {
  const none = { score: null, securityScore: null, totalFilesScanned: 0, filesRead: 0, files: 0 };
  const r = await run({ code: code(null, [], { summary: none }), supply: supply(null, [], { summary: none }), config: config(null, { summary: none }) });
  assert.deepEqual([r.verdict, r.summary.score], ["incomplete", null]);
});

test("a tool that crashes, hangs, or changes its report ends as an error, never as clean", async () => {
  const r = await run(
    {
      code: `console.error("boom"); process.exit(3);`,
      supply: "setTimeout(() => {}, 60000);",
      config: { version: "9.9.9", summary: { points: 100, files: 1 }, findings: [], unread: [] }
    },
    { timeoutMs: 1500 }
  );
  assert.deepEqual(r.layers.slice(0, 3).map((l) => [l.status, l.reason]), [
    ["error", "boom"],
    ["error", "no result within 1.5 seconds"],
    ["error", "report.summary.score is not a number"]
  ]);
  assert.deepEqual([r.verdict, r.summary.score], ["incomplete", null]);
});

test("a severe finding still decides when another layer failed", async () => {
  const r = await run({ code: code(40, [finding("critical")]), supply: "process.exit(3);", config: config(100) });
  assert.deepEqual([r.verdict, r.summary.score], ["do-not-use", null]);
});

test("the target decides which layers run", async () => {
  const file = path.join(temp(), "mcp.json");
  fs.writeFileSync(file, "{}");
  const ran = async (options: SuiteOptions) => (await run({ code: code(100), supply: supply(100), config: config(100) }, options)).layers.filter((l) => l.status !== "skipped").map((l) => l.id);
  assert.deepEqual(await ran({}), ["code", "supply", "config"]);
  assert.deepEqual(await ran({ target: file }), ["config"]);
  assert.deepEqual(await ran({ target: "npm:left-pad" }), ["supply"]);
  assert.deepEqual(await ran({ target: undefined, agentCmd: "x" }), ["agent"]);
  assert.deepEqual(await ran({ layers: ["code"] }), ["code"]);
  await assert.rejects(ran({ layers: ["agent"] }), /agent layer cannot run: needs your agent/);
  await assert.rejects(ran({ target: "/no/such/folder" }), /No such file or folder/);
});

test("--exclude reaches the static tools as separate arguments", async () => {
  const echo = `const a = process.argv.slice(2); require("fs").writeFileSync(a[a.indexOf("--output") + 1], JSON.stringify(${JSON.stringify(config(100))}).replace('"9.9.9"', JSON.stringify(JSON.stringify(a.slice(1, 5)))));`;
  const r = await run({ config: echo }, { layers: ["config"], exclude: ["tests", "a b; echo x"] });
  assert.equal(layer(r, "config").toolVersion, JSON.stringify(["--exclude", "tests", "--exclude", "a b; echo x"]));
});

test("text from the target cannot repaint the terminal or forge a workflow command", async () => {
  const r = await run({ code: code(50, [finding("high", { message: "a\u001b[2J\n::error::x\u202e" })]), supply: supply(100), config: config(100) });
  const text = formatText(r);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u202e]/.test(text));
  assert.ok(!/^::/m.test(text));
});

test("--fail-under decides the exit code, and wrong usage is 2", () => {
  const target = temp();
  const status = (reports: Record<string, object | string>, ...args: string[]) => spawnSync(process.execPath, [cli, target, "--tools-dir", fakeTools(reports), ...args]).status;
  const good = { code: code(80), supply: supply(80), config: config(80) };
  assert.equal(status(good), 0);
  assert.equal(status(good, "--fail-under", "80"), 0);
  assert.equal(status(good, "--fail-under", "81"), 1);
  assert.equal(status({ ...good, code: "process.exit(3);" }, "--fail-under", "0"), 1);
  assert.equal(status(good, "--fail-under", "x"), 2);
  assert.equal(status(good, "--layers", "nope"), 2);
});

test("--output writes the JSON and still prints the text", () => {
  const out = path.join(temp(), "deep", "report.json");
  const tools = fakeTools({ code: code(80), supply: supply(80), config: config(80) });
  const r = spawnSync(process.execPath, [cli, temp(), "--tools-dir", tools, "--format", "json", "--output", out], { encoding: "utf8" });
  assert.match(r.stdout, /Total: 80\/100 \(B\)/);
  assert.equal((JSON.parse(fs.readFileSync(out, "utf8")) as SuiteReport).schemaVersion, 1);
});
