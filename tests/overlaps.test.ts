import assert from "node:assert/strict";
import test from "node:test";
import { formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { code, config, finding, layer, run, supply } from "./helpers.js";

const at = (severity: string, line: number | undefined, extra: object = {}) => finding(severity, { file: "a.js", line, ...extra });
const other = (level: string, line: number | undefined, extra: object = {}) => at(level, line, { level, ...extra });
const count = (text: string, part: string) => text.split(part).length - 1;

test("one line that two layers report is shown once, with both findings and an unchanged score", async () => {
  const r = await run({
    code: code(60, [at("critical", 3, { title: "Runs a command" }), at("medium", 9, { title: "Alone in code" })]),
    supply: supply(20, [other("critical", 3, { title: "Pipes a download", message: "From 198.51.100.7." }), other("high", 5, { title: "Alone in supply" })]),
    config: config(100)
  });
  assert.deepEqual(r.overlaps, [{ file: "a.js", line: 3, findings: [{ layer: "code", severity: "critical", rule: "MCP-001" }, { layer: "supply", severity: "critical", rule: "SA-001" }] }]);
  assert.match(r.verdictText, /2 critical findings in source code, package supply chain \(1 line reported by more than one of them\)\./);
  // Nothing is dropped, and nothing counts for less.
  assert.deepEqual(r.layers.map((l) => l.findings.length), [2, 2, 0, 0, 0]);
  assert.deepEqual([r.summary.bySeverity, layer(r, "supply").score, r.summary.score], [{ critical: 2, high: 1, medium: 1, low: 0 }, 20, 39]);

  const text = formatText(r);
  const [, first, second] = text.split(/\n(?:Source code|Package supply chain) \(/);
  assert.match(first, /Runs a command  a\.js:3\n.*\n {6}Same line, package supply chain: \[CRITICAL\] SA-001 Pipes a download\n {8}From 198\.51\.100\.7\.\n.*Alone in code/);
  assert.match(second, /Alone in supply  a\.js:5\n.*\n {2}1 listed under source code, which reports the same line/);
  for (const title of ["Runs a command", "Pipes a download", "Alone in code", "Alone in supply"]) assert.equal(count(text, title), 1, title);

  const { results } = (JSON.parse(formatSarif(r)) as { runs: { results: { ruleId: string; message: { text: string } }[] }[] }).runs[0];
  assert.deepEqual(results.slice(0, 2).map((x) => x.message.text), ["Runs a command (same line: SA-001 of package supply chain): m", "Pipes a download (same line: MCP-001 of source code): From 198.51.100.7."]);
  assert.equal(results.length, 4);
  assert.ok(results.slice(2).every((x) => !x.message.text.includes("same line")));
});

test("findings on other lines, in other files, without a line or of one layer are not put together", async () => {
  const r = await run({
    code: code(60, [at("high", 3), at("high", 3, { ruleId: "TAINT-001" }), at("high", undefined), at("high", 7, { file: "b.js" }), at("high", 1, { file: "1:a.js" })]),
    supply: supply(60, [other("high", 4), other("high", undefined), other("high", 7), other("high", 11)]),
    config: config(100)
  });
  assert.deepEqual(r.overlaps, []);
  assert.match(r.verdictText, /: 9 high findings in source code, package supply chain\./);
  assert.doesNotMatch(formatText(r) + formatSarif(r), /same line/i);
});

test("the most severe finding leads, whichever layer it is from", async () => {
  const r = await run({ code: code(90, [at("medium", 3, { title: "Mild" })]), supply: supply(20, [other("critical", 3, { title: "Grave" })]), config: config(100) });
  assert.deepEqual(r.overlaps[0].findings.map((f) => f.layer), ["supply", "code"]);
  // One critical finding is one, however many layers see the line.
  assert.match(r.verdictText, /: 1 critical finding in package supply chain\./);
  const text = formatText(r);
  assert.match(text, /1 listed under package supply chain, which reports the same line\n[^]*Grave[^]*Same line, source code: \[MEDIUM\] MCP-001 Mild/);
});

test("a finding never moves to a place that the report cuts off", async () => {
  // The sixth of its layer, so the text report does not get to it.
  const many = [1, 2, 3, 4, 5, 6].map((line) => at("critical", line, { title: `Code ${line}` }));
  const r = await run({ code: code(0, many), supply: supply(50, [other("critical", 6, { title: "Own" })]), config: config(100) });
  const text = formatText(r);
  assert.equal(r.overlaps.length, 1);
  assert.ok(!text.includes("Code 6") && !text.includes("listed under"));
  assert.match(text, /\[CRITICAL\] SA-001 Own {2}a\.js:6/);
  // A minified file has it all on one line.
  const flood = Array.from({ length: 20_000 }, (_, i) => other("high", 1, { title: `Supply ${i}` }));
  const wide = await run({ code: code(0, [at("critical", 1), ...Array.from({ length: 20_000 }, () => at("low", 1))]), supply: supply(0, flood), config: config(100) });
  const start = Date.now();
  const shown = formatText(wide);
  assert.ok(formatSarif(wide).length > 0 && Date.now() - start < 5000);
  assert.equal(count(shown, "Same line"), 3);
  assert.match(shown, /and 19992 more[^]*3 listed under source code, which reports the same lines/);
});
