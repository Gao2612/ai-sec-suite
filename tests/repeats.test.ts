import assert from "node:assert/strict";
import test from "node:test";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { agent, code, config, finding, layer, run, supply } from "./helpers.js";

const good = { supply: supply(100), config: config(100) };
const at = (line: number, extra: object = {}) => finding("high", { file: "a.js", line, title: "Reads a path", message: "No check.", ...extra });
const lines = (n: number, extra: object = {}) => Array.from({ length: n }, (_, i) => at(i + 1, extra));
const count = (text: string, part: string) => text.split(part).length - 1;

test("a problem that comes back in many places does not push out the others", async () => {
  const others = ["Second", "Third", "Fourth", "Fifth"].map((title) => at(9, { title }));
  const r = await run({ ...good, code: code(60, [...lines(12), ...others]) });
  const text = formatText(r);
  for (const title of ["Reads a path", "Second", "Third", "Fourth", "Fifth"]) assert.equal(count(text, title), 1, title);
  assert.match(text, /Reads a path {2}a\.js:1\n {6}No check\.\n {6}Again at a\.js:2\n {6}Again at a\.js:3\n {6}Again at a\.js:4\n {6}and at 8 more, all of them in the JSON report\n {2}\[HIGH\] MCP-001 Second/);
  assert.doesNotMatch(text, /^ {2}and \d+ more/m);
  // Only the text is shorter. Each one still counts.
  assert.deepEqual([layer(r, "code").findings.length, layer(r, "code").bySeverity.high], [16, 16]);
  assert.match(text, /16 high findings in source code/);
  assert.equal((JSON.parse(formatJson(r)) as typeof r).layers[0].findings.length, 16);
  assert.equal((JSON.parse(formatSarif(r)) as { runs: { results: object[] }[] }).runs[0].results.length, 16);
});

test("only findings that say the same are put together, and the rest is still counted", async () => {
  const differ = [at(1), at(2, { message: "Another reason." }), at(3, { ruleId: "MCP-002" }), at(4, { title: "Other" }), at(5, { severity: "medium" }), at(6, { title: "Sixth" })];
  const text = formatText(await run({ ...good, code: code(60, differ) }));
  assert.doesNotMatch(text, /Again at/);
  // The worst come first, so it is the medium one that is cut off.
  assert.equal(count(text, "Sixth"), 1);
  assert.match(text, /^ {2}and 1 more, all of them in the JSON report$/m);
  assert.match(formatText(await run({ ...good, code: code(60, [...differ, at(7, { title: "Seventh" })]) })), /^ {2}and 2 more, all of them in the JSON report$/m);
  // The attacks on an agent have no file, and each is a case of its own.
  const results = ["A-1", "A-2"].map((id) => ({ id: "A", name: id, technique: "t", status: "compromised", evidence: ["Obeyed."] }));
  const attacked = formatText(await run({ ...good, code: code(100), agent: agent(0, results.map((x) => ({ ...x, name: "Same name" }))) }, { agentCmd: "x" }));
  assert.equal(count(attacked, "Same name"), 2);
});

test("every further place shows its own line, its copy, and nothing secret or hidden", async () => {
  const key = ["sk", "proj", "abcdefghij1234567890"].join("-");
  const found = [at(1, { snippet: "read(a)" }), at(2, { snippet: `read("${key}")`, alsoAt: [{ file: "esm/a.js", line: 7 }] }), at(3, { snippet: "read('\u001b[2J')", file: "b\u202e.js" })];
  const reports = { ...good, code: code(60, found) };
  const text = formatText(await run(reports, { showCode: true }));
  assert.match(text, /> read\(a\)\n {6}Again at a\.js:2, also in esm\/a\.js:7 {2}> read\("sk-\*\*\*"\)\n {6}Again at b\\u\{202e\}\.js:3 {2}> read\('\\u\{1b\}\[2J'\)/);
  assert.ok(!text.includes(key));
  assert.ok(!formatText(await run(reports)).includes("read("));
});

test("what another layer says about a line stays visible when the place is one of many", async () => {
  const says = (line: number, title: string) => finding("x", { level: "high", file: "a.js", line, title });
  // Line 1 leads its group, so the other layer's finding moves there. The one on line 5 would be cut off, so it stays.
  const r = await run({ ...good, code: code(60, lines(6)), supply: supply(50, [says(1, "First line"), says(5, "Fifth line")]) });
  const text = formatText(r);
  assert.match(text, /Same line, package supply chain: \[HIGH\] SA-001 First line\n.*\n {6}Again at a\.js:2/);
  assert.match(text, /\[HIGH\] SA-001 Fifth line {2}a\.js:5/);
  assert.match(text, /1 listed under source code/);
  for (const title of ["First line", "Fifth line"]) assert.equal(count(text, title), 1, title);
  // The other way round, the first one of the group moves away and the next one leads it.
  const worse = await run({ ...good, code: code(50, lines(3)), supply: supply(20, [{ ...says(1, "Worse"), level: "critical" }]) });
  assert.match(formatText(worse), /Reads a path {2}a\.js:2\n {6}No check\.\n {6}Again at a\.js:3\n {2}1 listed under package supply chain/);
});
