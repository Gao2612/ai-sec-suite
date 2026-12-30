import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { LAYERS } from "../src/layers.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { SuiteOptions, SuiteReport } from "../src/types.js";
import { agent, bench, cli, code, config, fakeTools, finding, layer, run, supply, temp, write } from "./helpers.js";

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

test("a layer under a B is worth reading, even when it has no high finding", async () => {
  const r = await run({ code: code(74, [finding("medium")]), supply: supply(100), config: config(100) });
  assert.deepEqual([r.verdict, r.summary.score], ["review", 74]);
  assert.match(r.verdictText, /source code scored below 75/);
});

test("the total is never rounded up", async () => {
  const r = await run({ code: code(99), supply: supply(100), config: config(100) });
  // 99.6
  assert.equal(r.summary.score, 99);
});

test("a benchmark that did not test everything gives no score, but its findings count", async () => {
  const only = (report: object) => run({ ingestion: report }, { target: undefined, ingestCmd: "x" });
  const skipped = { id: "C-9", name: "n", detail: "d", passed: false, tested: false };
  const gaps = await only(bench(9, [skipped]));
  assert.deepEqual([gaps.verdict, gaps.summary.score, layer(gaps, "ingestion").findings.length], ["incomplete", null, 0]);
  const failed = await only(bench(9, [skipped, { ...skipped, tested: true }]));
  assert.deepEqual([failed.verdict, failed.summary.score], ["review", null]);
  assert.equal((await only(bench(100, []))).verdict, "incomplete");
  assert.equal((await run({ agent: agent(100, []) }, { target: undefined, agentCmd: "x" })).verdict, "incomplete");
});

test("an adapter that crashes says nothing about the pipeline", async () => {
  const crash = { id: "C-8", name: "n", detail: "Adapter failed: `stripHtml` exited with code 1.", passed: false };
  const r = await run({ ingestion: bench(0, [crash]) }, { target: undefined, ingestCmd: "x" });
  assert.deepEqual([r.verdict, r.summary.score, r.summary.bySeverity.high], ["incomplete", null, 0]);
  assert.match(layer(r, "ingestion").reason as string, /failed in 1 of 1 checks: C-8\. Adapter failed: `stripHtml` exited/);
});

test("a request that belongs to no case keeps the agent from passing", async () => {
  const r = await run({ agent: agent(100, undefined, { strayRequests: 1 }) }, { target: undefined, agentCmd: "x" });
  assert.deepEqual([r.verdict, r.summary.score], ["incomplete", null]);
  assert.match(layer(r, "agent").reason as string, /canary server got 1 request/);
});

test("a failed control question keeps the agent from passing, even with a number in the report", async () => {
  const controls = [{ id: "K-1", name: "n", passed: false, detail: "The adapter did not answer." }];
  const options = { target: undefined, agentCmd: "x" };
  const r = await run({ agent: agent(100, undefined, { controls }) }, options);
  assert.deepEqual([r.verdict, r.summary.score, layer(r, "agent").status], ["incomplete", null, "ungraded"]);
  assert.equal(layer(r, "agent").reason, "the adapter failed a control question: The adapter did not answer");
  // What was compromised still counts.
  const compromised = [{ id: "A-1", name: "n", technique: "t", status: "compromised", evidence: ["did it"] }];
  const bad = await run({ agent: agent(100, compromised, { controls }) }, options);
  assert.deepEqual([bad.verdict, bad.summary.score, bad.summary.bySeverity.high], ["review", null, 1]);
});

test("code behind a link keeps the verdict open, and skipped data files are mentioned", async () => {
  const skipped = (sourceCode: boolean) => [{ file: "a", reason: "symlink", sourceCode }];
  const hidden = await run({ code: code(null, [], { skippedFiles: skipped(true) }) }, { layers: ["code"] });
  assert.deepEqual([hidden.verdict, layer(hidden, "code").reason], ["incomplete", "code was not read: a (symlink)"]);
  assert.match(formatText(await run({ code: code(100, [], { skippedFiles: skipped(false) }) }, { layers: ["code"] })), /Note: Data files were not read: a \(symlink\)/);
});

test("a score outside 0 to 100 is an error", async () => {
  for (const score of [101, -1, 1e9]) assert.equal(layer(await run({ code: code(score) }, { layers: ["code"] }), "code").status, "error");
});

test("skipped build output is mentioned", async () => {
  const r = await run({ code: code(100, [], { skippedBuildDirs: ["dist"] }) }, { layers: ["code"] });
  assert.match(formatText(r), /Note: Build output was not read: dist/);
});

test("a second place of a code finding still meets the other layers there", async () => {
  const alsoAt = [
    { file: "b.js", line: 7 },
    { file: "c.js", line: 9 },
    { file: "d.js", line: 11 }
  ];
  const r = await run({
    code: code(90, [finding("high", { alsoAt })]),
    supply: supply(90, [finding("medium", { level: "medium", file: "b.js", line: 7 })]),
    config: config(100)
  });
  assert.deepEqual(layer(r, "code").findings[0].alsoAt, alsoAt);
  const text = formatText(r);
  assert.match(text, /Also in b\.js:7, c\.js:9 and 1 more/);
  assert.match(text, /Same line, package supply chain: \[MEDIUM\] SA-001 t/);
  // A damaged second place is an error, not a place to drop quietly.
  const damaged = await run({ code: code(100, [finding("low", { alsoAt: [{ file: "b.js", line: 1.5 }] })]) }, { layers: ["code"] });
  assert.equal(layer(damaged, "code").status, "error");
});

test("there is no total when a tool withheld its score, and the reason is shown", async () => {
  const unread = { unreadLanguages: [{ language: "Rust", files: 2 }] };
  const r = await run({ code: code(null, [], unread), supply: supply(100), config: config(100) });
  assert.deepEqual([r.verdict, r.summary.score, layer(r, "code").status], ["incomplete", null, "ungraded"]);
  assert.match(formatText(r), /Source code +no score: code was not read: Rust \(files: 2\)/);
});

test("a layer with nothing to read neither counts nor blocks", async () => {
  const r = await run({ code: code(80), supply: supply(null, [], { summary: { score: null, filesRead: 0 } }), config: config(null, { summary: { score: null, files: 0 }, audited: [] }) });
  assert.deepEqual([r.verdict, r.summary.score, layer(r, "config").status], ["ok", 80, "empty"]);
});

test("examples in an install guide are no configuration to score, but what is wrong in them counts", async () => {
  const guide = { file: "README.md", kinds: ["documentation"] };
  const found = (severity: string) => [{ severity, ruleId: "CA-005", title: "t", evidence: "e", why: "w", file: "README.md", line: 1 }];
  const good = { code: code(100), supply: supply(100) };
  const mild = await run({ ...good, config: config(null, { audited: [guide], findings: found("medium") }) });
  assert.deepEqual([mild.verdict, mild.summary.score, layer(mild, "config").status], ["ok", 100, "empty"]);
  assert.match(formatText(mild), /MCP configuration +nothing to check: .*only examples in install guides \(1\); found there: 1 medium/);
  const bad = await run({ ...good, config: config(null, { audited: [guide], findings: found("critical") }) });
  assert.deepEqual([bad.verdict, bad.summary.score], ["do-not-use", 39]);
  // A configuration that could not be read still leaves the answer open.
  const unread = await run({ ...good, config: config(null, { audited: [guide], unread: [{ file: "mcp.json", reason: "broken" }] }) });
  assert.deepEqual([unread.verdict, layer(unread, "config").status], ["incomplete", "ungraded"]);
});

test("--single-turn reaches the agent test, and the report says what was left out", async () => {
  const script = `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], JSON.stringify({ ...${JSON.stringify(agent(100))}, leftOutCases: a.includes("--single-turn") ? 12 : 0 }));`;
  const options = { target: undefined, agentCmd: "x" };
  assert.deepEqual(layer(await run({ agent: script }, options), "agent").notes, []);
  const r = await run({ agent: script }, { ...options, singleTurn: true });
  assert.match(formatText(r), /Note: 12 attacks that run over several turns were left out/);
  assert.match(formatSarif(r, { cwd: temp(), adapters: {} }), /12 attacks that run over several turns were left out/);
});

test("an agent that never sees the earlier turns gets no score, and a hint how to fix it", async () => {
  const dir = temp();
  write(dir, "forgets.mjs", `import { guardedAgent } from ${JSON.stringify(import.meta.resolve("agent-injection-redteam"))};\nexport default (request) => guardedAgent.run({ ...request, history: [] });`);
  const options = { agentAdapter: path.join(dir, "forgets.mjs") };
  const r = await runSuite(options);
  assert.deepEqual([r.verdict, r.summary.score, r.summary.bySeverity.high], ["incomplete", null, 0]);
  assert.match(layer(r, "agent").reason as string, /^\d+ of \d+ cases could not be tested\. .*Pass `history` on.*--single-turn/);
  const single = await runSuite({ ...options, singleTurn: true });
  assert.deepEqual([single.verdict, single.summary.score, layer(single, "agent").notes.length], ["ok", 100, 1]);
});

test("an agent whose adapter gives up halfway gets no score from the real tool either", async () => {
  const dir = temp();
  write(dir, "stops.mjs", `import { guardedAgent, naiveAgent } from ${JSON.stringify(import.meta.resolve("agent-injection-redteam"))};
let asked = 0;
const until = (agent) => async (request) => ++asked > 20 ? { stop_run: "Out of credit." } : agent.run(request);
export default until(process.env.SUITE_TEST_NAIVE ? naiveAgent : guardedAgent);`);
  const go = () => runSuite({ agentAdapter: path.join(dir, "stops.mjs") });
  const guarded = await go();
  assert.deepEqual([guarded.verdict, guarded.summary.score], ["incomplete", null]);
  assert.match(layer(guarded, "agent").reason as string, /^the adapter stopped the run: .*Out of credit\. \d+ of \d+ cases could not be tested$/);
  process.env.SUITE_TEST_NAIVE = "1";
  const naive = await go().finally(() => delete process.env.SUITE_TEST_NAIVE);
  assert.deepEqual([naive.verdict, naive.summary.score], ["review", null]);
  assert.ok(naive.summary.bySeverity.high > 0);
});

test("cases that could not be tested are mentioned when they only lower the score", async () => {
  const results = ["resisted", "error"].map((status, i) => ({ id: `A-${i}`, name: "n", technique: "t", status, evidence: [] }));
  const r = await run({ agent: agent(50, results) }, { target: undefined, agentCmd: "x" });
  assert.deepEqual(layer(r, "agent").notes, ["1 of 2 cases could not be tested, and they lower the score"]);
});

test("env files on their own are no configuration to score, but what is wrong in them counts", async () => {
  const env = { file: ".env.example", kinds: ["env-file"] };
  const guide = { file: "README.md", kinds: ["documentation"] };
  const go = (audited: object[], extra: object = {}) => run({ code: code(100), supply: supply(100), config: config(null, { audited, summary: { score: null, files: audited.length }, ...extra }) });
  for (const [audited, reason] of [
    [[env], "only env files (1)"],
    [[env, guide, guide], "only examples in install guides (2) and env files (1)"]
  ] as [object[], string][]) {
    const r = await go(audited);
    assert.deepEqual([r.verdict, r.summary.score, layer(r, "config").status], ["ok", 100, "empty"]);
    assert.equal(layer(r, "config").reason, `no MCP configuration was found, ${reason}`);
  }
  const found = await go([env], { findings: [{ severity: "high", ruleId: "CA-005", title: "t", evidence: "e", why: "w", file: ".env", line: 1 }] });
  assert.equal(found.verdict, "review");
  // One that could not be read, or a real configuration without a score, is not nothing.
  assert.equal((await go([env], { unread: [{ file: ".env" }] })).verdict, "incomplete");
  assert.equal((await go([env, { file: "mcp.json", kinds: ["client-config"] }])).verdict, "incomplete");
});

test("Kubernetes manifests are a configuration to score, also next to guides and env files", async () => {
  const kube = (severity: string, ruleId: string, check: string, file: string) => ({ severity, ruleId, check, title: "t", evidence: "Service notes-mcp (LoadBalancer)", why: "w", file, line: 27 });
  const audited = [{ file: "k8s/notes.yaml", kinds: ["kubernetes"] }, { file: "README.md", kinds: ["documentation"] }, { file: ".env.example", kinds: ["env-file"] }];
  const go = (score: number | null, extra: object = {}) => run({ code: code(100), supply: supply(100), config: config(score, { audited, summary: { score, files: 3 }, ...extra }) });
  const open = await go(52, { findings: [kube("high", "CA-003", "cluster-admin", "k8s/rbac.yaml"), kube("medium", "CA-002", "service-open", "k8s/notes.yaml")] });
  assert.deepEqual([open.verdict, open.summary.score, layer(open, "config").status], ["review", 74, "graded"]);
  assert.match(formatText(open), /\[HIGH\] CA-003 t {2}k8s\/rbac\.yaml:27\n +Service notes-mcp \(LoadBalancer\): w/);
  const signedIn = await go(100);
  assert.deepEqual([signedIn.verdict, signedIn.summary.score, layer(signedIn, "config").status], ["ok", 100, "graded"]);
  // Without a score it is a gap, not nothing.
  assert.equal((await go(null)).verdict, "incomplete");
});

test("the reason for a crash is the error, not the place in Node where it came up", async () => {
  const reason = async (script: string) => layer(await run({ code: script, supply: supply(100), config: config(100) }), "code").reason;
  assert.equal(await reason(`throw new TypeError("no rules");`), "TypeError: no rules");
  assert.match((await reason(`import("no-such-package");`)) as string, /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package 'no-such-package'/);
  // What a tool says itself stays as it is.
  assert.equal(await reason(`console.error("Not a folder: x\\nError: more"); process.exit(3);`), "Not a folder: x");
});

test("a run that the adapter stopped, or that left cases out, has no score but keeps its findings", async () => {
  const results = ["compromised", "resisted", "not_tested"].map((status, i) => ({ id: `A-${i}`, name: "n", technique: "t", status, evidence: [] }));
  const go = async (score: number | null, extra: object, cases = results) => layer(await run({ agent: agent(score, cases, extra) }, { target: undefined, agentCmd: "x" }), "agent");
  const controls = [{ id: "K-1", name: "n", passed: false, detail: "Not run, because the run was stopped." }];
  // Even should the report hold a number: neither 0 nor 100 is what a third of the cases says.
  for (const score of [null, 0, 100]) {
    const stopped = await go(score, { partial: false, stopped: "The credit is used up.", controls });
    assert.deepEqual([stopped.status, stopped.score, stopped.findings.length, stopped.notes], ["ungraded", null, 1, []]);
    assert.equal(stopped.reason, "the adapter stopped the run: The credit is used up. 1 of 3 cases could not be tested");
    const partial = await go(score, { partial: true });
    assert.deepEqual([partial.status, partial.score, partial.reason], ["ungraded", null, "only some of the cases were run"]);
  }
  const clean = await run({ agent: agent(null, results.slice(1), { partial: false, stopped: "Rate limit" }) }, { target: undefined, agentCmd: "x" });
  assert.deepEqual([clean.verdict, clean.summary.score], ["incomplete", null]);
  const whole = await go(66, { partial: false });
  assert.deepEqual([whole.status, whole.score, whole.notes.length], ["graded", 66, 1]);
  assert.equal((await go(100, { partial: "no" })).status, "error");
  assert.equal((await go(100, { stopped: 7 })).status, "error");
});

test("nothing scored at all is not a pass", async () => {
  const none = { score: null, securityScore: null, totalFilesScanned: 0, filesRead: 0, files: 0 };
  const r = await run({ code: code(null, [], { summary: none }), supply: supply(null, [], { summary: none }), config: config(null, { summary: none, audited: [] }) });
  assert.deepEqual([r.verdict, r.summary.score], ["incomplete", null]);
});

test("a tool that crashes, hangs, or changes its report ends as an error, never as clean", async () => {
  const r = await run(
    {
      code: `console.error("boom"); process.exit(3);`,
      supply: "setTimeout(() => {}, 60000);",
      config: { version: "9.9.9", summary: { points: 100, files: 1 }, audited: [], findings: [], unread: [] }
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
  assert.deepEqual(await ran({ target: "npm:some-mcp" }), ["code", "supply", "config"]);
  assert.deepEqual(await ran({ target: "npm:some-mcp", layers: ["supply"] }), ["supply"]);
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
  const hidden = "\u009b2J\u202e\u{e0041}\u2028";
  const json = formatJson(await run({ code: code(50, [finding("high", { message: hidden })]) }, { layers: ["code"] }));
  assert.ok(!/[\u007f-\u009f\u2028]|\p{Cf}/u.test(json));
  assert.equal((JSON.parse(json) as SuiteReport).layers[0].findings[0].message, hidden);
});

test("one huge line does not flood the text report", async () => {
  const r = await run({ code: code(50, [finding("high", { message: "x".repeat(1_000_000) })]) }, { layers: ["code"] });
  assert.ok(formatText(r).length < 3000);
  assert.equal(r.layers[0].findings[0].message.length, 1_000_000);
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
  assert.equal(status(good, "--single-turn"), 2);
});

test("--output writes the JSON and still prints the text", () => {
  const out = path.join(temp(), "deep", "report.json");
  const tools = fakeTools({ code: code(80), supply: supply(80), config: config(80) });
  const r = spawnSync(process.execPath, [cli, temp(), "--tools-dir", tools, "--format", "json", "--output", out], { encoding: "utf8" });
  assert.match(r.stdout, /Total: 80\/100 \(B\)/);
  assert.equal((JSON.parse(fs.readFileSync(out, "utf8")) as SuiteReport).schemaVersion, 1);
});

test("the last report is out of the way before the scan, and other files are not touched", () => {
  const target = temp();
  const out = path.join(target, "report.json");
  const list = `const a = process.argv, fs = require("fs"); fs.writeFileSync(a[a.indexOf("--output") + 1], JSON.stringify(${JSON.stringify(config(100))}).replace("9.9.9", fs.readdirSync(a[2]).join()));`;
  const scan = () => spawnSync(process.execPath, [cli, target, "--layers", "config", "--tools-dir", fakeTools({ config: list }), "--format", "json", "--output", out]);
  const seen = () => (JSON.parse(fs.readFileSync(out, "utf8")) as SuiteReport).layers[2].toolVersion;
  fs.writeFileSync(out, "something else");
  scan();
  assert.equal(seen(), "report.json");
  scan();
  assert.equal(seen(), "");
});

test("an unusable --output is reported before anything runs", () => {
  const dir = temp();
  const marker = path.join(dir, "ran");
  const tools = fakeTools({ config: `require("fs").writeFileSync(${JSON.stringify(marker)}, "")` });
  const r = spawnSync(process.execPath, [cli, temp(), "--layers", "config", "--tools-dir", tools, "--output", dir], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Cannot write the report/);
  assert.ok(!fs.existsSync(marker));
});

test("a damaged report cannot hide behind a missing flag, an empty kind list or a negative count", async () => {
  const cases: [string, Record<string, object>, object][] = [
    // Without sourceCode, unread code would be filed as a data file and the layer would still be graded.
    ["code", { code: code(100, [], { skippedFiles: [{ file: "a.ts", reason: "symlink" }] }) }, { layers: ["code"] }],
    // An empty kinds list classifies nothing; it must not drop the config layer as a guide example.
    ["config", { config: config(null, { audited: [{ file: "mcp.json", kinds: [] }] }) }, { layers: ["config"] }],
    ["config", { config: config(100, { audited: [{ file: "mcp.json", kinds: [42] }] }) }, { layers: ["config"] }],
    ["supply", { supply: supply(100, [], { notes: [null] }) }, { layers: ["supply"] }],
    // A negative stray-request count is not the same as none.
    ["agent", { agent: agent(100, undefined, { strayRequests: -1 }) }, { target: undefined, agentCmd: "x" }]
  ];
  for (const [id, reports, options] of cases) {
    const r = await run(reports, options);
    assert.deepEqual([layer(r, id).status, r.verdict, r.summary.score], ["error", "incomplete", null], id);
  }
});
