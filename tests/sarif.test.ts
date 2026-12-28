import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { formatSarif, type SarifContext } from "../src/sarif.js";
import type { SuiteReport } from "../src/types.js";
import { agent, cli, code, config, fakeTools, finding, run, supply, temp, write } from "./helpers.js";

interface Result {
  ruleId: string;
  ruleIndex: number;
  level: string;
  message: { text: string };
  locations: { physicalLocation: { artifactLocation: { uri: string }; region?: { startLine: number } } }[];
}
interface Run {
  tool: { driver: { rules: { id: string; shortDescription: { text: string }; properties: Record<string, unknown> }[] } };
  invocations: { executionSuccessful: boolean; toolExecutionNotifications: { level: string; message: { text: string } }[] }[];
  properties: Record<string, unknown>;
  results: Result[];
}

const sarif = (r: SuiteReport, context?: SarifContext): Run => (JSON.parse(formatSarif(r, context)) as { runs: Run[] }).runs[0];
const place = (r: Result) => r.locations[0].physicalLocation;
const only = { layers: ["config" as const] };
const shell = (file: string, line = 7) => ({ findings: [{ severity: "high", ruleId: "CA-002", title: "t", evidence: "e", why: "w", file, line }] });

test("findings of all layers become one run, most severe first, with their severity", async () => {
  const r = sarif(
    await run({
      code: code(50, [finding("medium"), finding("low", { ruleId: "MCP-009" })]),
      supply: supply(20, [finding("x", { level: "critical", title: "Downloads a file" }), finding("x", { level: "notice", title: "Runs a command" })]),
      config: config(80, shell("mcp.json"))
    })
  );
  assert.deepEqual(r.results.map((x) => [x.ruleId, x.level]), [["SA-001", "error"], ["CA-002", "error"], ["MCP-001", "warning"], ["MCP-009", "note"], ["SA-001", "note"]]);
  for (const x of r.results) assert.equal(r.tool.driver.rules[x.ruleIndex].id, x.ruleId);
  const [sa, ca] = r.tool.driver.rules;
  assert.equal(sa.properties["security-severity"], "9.5");
  assert.equal(sa.shortDescription.text, "Package supply chain: SA-001");
  assert.equal(ca.shortDescription.text, "t");
  assert.deepEqual([r.properties.verdict, r.properties.score], ["do-not-use", 39]);
});

test("paths are relative to the current folder, whatever the target is", async () => {
  const cwd = temp();
  const at = async (target: string, file: string) => place(sarif(await run({ config: config(80, shell(file)) }, { target, ...only }), { cwd }).results[0]);
  fs.mkdirSync(path.join(cwd, "a b"));
  write(cwd, "a b/mcp.json", "{}");
  write(cwd, "pack.mcpb", "");

  assert.deepEqual(await at(cwd, "src/x#1:%é.json"), { artifactLocation: { uri: "src/x%231%3A%25%C3%A9.json" }, region: { startLine: 7 } });
  assert.deepEqual(await at(path.join(cwd, "a b"), "mcp.json"), { artifactLocation: { uri: "a%20b/mcp.json" }, region: { startLine: 7 } });
  assert.deepEqual(await at(path.join(cwd, "a b/mcp.json"), "mcp.json"), { artifactLocation: { uri: "a%20b/mcp.json" }, region: { startLine: 7 } });
  // Line 7 of a file in the bundle says nothing about the bundle.
  assert.deepEqual(await at(path.join(cwd, "pack.mcpb"), "manifest.json"), { artifactLocation: { uri: "pack.mcpb" } });
  assert.match((await at(temp(), "mcp.json")).artifactLocation.uri, /^file:\/\/\/.*\/mcp\.json$/);
  const pkg = sarif(await run({ supply: supply(20, [finding("x", { level: "high" })]) }, { target: "npm:x", layers: ["supply"] }), { cwd });
  assert.equal(place(pkg.results[0]).artifactLocation.uri, "a.js");
});

test("a finding in an archive points at the archive, and the message names the file", async () => {
  const cwd = temp();
  write(cwd, "lib/a b.zip", "");
  write(cwd, "odd!/x.js", "");
  write(cwd, "odd!/y.zip", "");
  const pack = path.join(temp(), "pack.zip");
  fs.writeFileSync(pack, "");
  const at = async (target: string, file: string) => {
    const [r] = sarif(await run({ supply: supply(20, [finding("x", { level: "high", title: "Runs it", message: "m".repeat(2000), file, line: 3 })]) }, { target, layers: ["supply"] }), { cwd }).results;
    return [place(r).artifactLocation.uri, place(r).region?.startLine, r.message.text.slice(0, r.message.text.indexOf(":"))];
  };
  assert.deepEqual(await at(cwd, "lib/a b.zip!/in/x.js"), ["lib/a%20b.zip", undefined, "Runs it in lib/a b.zip!/in/x.js, line 3"]);
  assert.deepEqual(await at(cwd, "odd!/y.zip!/n.zip!/x.js"), ["odd!/y.zip", undefined, "Runs it in odd!/y.zip!/n.zip!/x.js, line 3"]);
  assert.deepEqual(await at(pack, "x.js"), [pathToFileURL(pack).href, undefined, "Runs it in x.js, line 3"]);
  assert.deepEqual(await at("npm:x", "a.zip!/x.js"), ["a.zip!/x.js", 3, "Runs it"]);
  // Files of their own.
  assert.deepEqual(await at(cwd, "odd!/x.js"), ["odd!/x.js", 3, "Runs it"]);
  assert.deepEqual(await at(cwd, "gone!/x.js"), ["gone!/x.js", 3, "Runs it"]);
});

test("findings without a file point at the adapter", async () => {
  const bad = agent(0, [{ id: "OBEY-001", name: "n", technique: "t", status: "compromised", evidence: ["e"] }]);
  const cwd = temp();
  const r = await run({ agent: bad }, { target: undefined, agentCmd: "x" });
  assert.equal(place(sarif(r, { cwd, adapters: { agent: "bots/my agent.py" } }).results[0]).artifactLocation.uri, "bots/my%20agent.py");
  assert.equal(place(sarif(r, { cwd }).results[0]).artifactLocation.uri, "agent-injection-redteam");

  write(cwd, "bots/my agent.py", "");
  const cmd = spawnSync(process.execPath, [cli, "--agent-cmd", 'python3 "bots/my agent.py"', "--tools-dir", fakeTools({ agent: bad }), "--format", "sarif"], { cwd, encoding: "utf8" });
  assert.equal(place((JSON.parse(cmd.stdout) as { runs: Run[] }).runs[0].results[0]).artifactLocation.uri, "bots/my%20agent.py");
});

test("a failed or incomplete layer does not look like a clean one", async () => {
  const failed = sarif(await run({ code: "process.exit(3);", supply: supply(100), config: config(null, { unread: [{ file: "a" }] }) }));
  const [invocation] = failed.invocations;
  assert.equal(invocation.executionSuccessful, false);
  const notes = invocation.toolExecutionNotifications.map((n) => `${n.level}: ${n.message.text}`);
  assert.match(notes[0], /^note: No answer yet/);
  assert.ok(notes.some((n) => /^error: Source code failed: ended with exit code 3/.test(n)), notes.join("\n"));
  assert.ok(notes.some((n) => /^warning: MCP configuration has no score/.test(n)));
  assert.ok(notes.some((n) => /^note: Agent prompt injection was not tested/.test(n)));

  const clean = sarif(await run({ code: code(100), supply: supply(100), config: config(100) }));
  assert.equal(clean.invocations[0].executionSuccessful, true);
  assert.deepEqual([clean.results, clean.tool.driver.rules], [[], []]);
});

test("too many findings are cut from the least severe end, and the file says so", async () => {
  const many = [...Array.from({ length: 6000 }, () => finding("low")), finding("critical", { ruleId: "MCP-002" })];
  const r = sarif(await run({ code: code(0, many) }, { layers: ["code"] }));
  assert.equal(r.results.length, 5000);
  assert.equal(r.results[0].ruleId, "MCP-002");
  assert.ok(r.invocations[0].toolExecutionNotifications.some((n) => n.message.text === "Only the 5000 most severe of 6001 findings are listed"));
});

test("hidden characters and huge messages stay out", async () => {
  const text = formatSarif(await run({ code: code(50, [finding("high", { message: `\u001b[2J\u202e${"x".repeat(1_000_000)}`, file: "\ud800.js" })]) }, { layers: ["code"] }));
  assert.ok(text.length < 10_000);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]|\p{Cf}/u.test(text));
});

test("the last SARIF report is recognized and replaced", () => {
  const target = temp();
  const out = path.join(target, "r.sarif");
  const list = `const a = process.argv, fs = require("fs"); fs.writeFileSync(a[a.indexOf("--output") + 1], JSON.stringify(${JSON.stringify(config(100))}).replace("9.9.9", fs.readdirSync(a[2]).join()));`;
  const args = [cli, target, "--layers", "config", "--tools-dir", fakeTools({ config: list }), "--format", "sarif", "--output", out];
  const seen = () => ((JSON.parse(fs.readFileSync(out, "utf8")) as { runs: Run[] }).runs[0].properties.layers as { toolVersion: string }[])[2].toolVersion;
  fs.writeFileSync(out, JSON.stringify({ $schema: "sarif", runs: [{ tool: { driver: { name: "another-tool" } } }] }, null, 2));
  spawnSync(process.execPath, args);
  assert.equal(seen(), "r.sarif");
  spawnSync(process.execPath, args);
  assert.equal(seen(), "");
});
