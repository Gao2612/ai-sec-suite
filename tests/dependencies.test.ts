import assert from "node:assert/strict";
import test from "node:test";
import { whatIsNew } from "../src/compare.js";
import { readDependencies } from "../src/dependencies.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { SuiteOptions, SuiteReport } from "../src/types.js";
import { fakeTools, finding, loader, supply, tgz } from "./helpers.js";

/** Stands in for npm and PyPI. What is not in here does not exist, and nothing else is asked. */
const LISTS: Record<string, object | number> = {
  "https://registry.npmjs.org/flat-stream": { "dist-tags": { latest: "1.0.0" }, versions: { "0.1.0": {}, "0.1.1": {}, "1.0.0": {} } },
  "https://registry.npmjs.org/tidy": { "dist-tags": { latest: "2.0.0" }, versions: { "1.5.0": {}, "1.6.0": { deprecated: "broken" }, "2.0.0": {} } },
  "https://registry.npmjs.org/@some%2fthing": { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } },
  "https://registry.npmjs.org/native": { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } },
  "https://registry.npmjs.org/types": { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } },
  "https://registry.npmjs.org/crashes": { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } },
  "https://registry.npmjs.org/busy": 503,
  "https://pypi.org/pypi/tidy/json": { releases: { "1.0": [{}], "1.1": [{ yanked: true }], "2.0": [{}], "3.0": [] } }
};
let asked: string[] = [];
globalThis.fetch = (async (url: string | URL) => {
  asked.push(String(url));
  const found = Object.hasOwn(LISTS, String(url)) ? LISTS[String(url)] : 404;
  if (String(url).includes("offline")) throw new TypeError("fetch failed");
  return new Response(typeof found === "number" ? "" : JSON.stringify(found), { status: typeof found === "number" ? found : 200 });
}) as typeof fetch;

/** The tool finds something bad in version 0.1.1 of flat-stream only. */
const TOOL = `const a = process.argv, out = a[a.indexOf("--output") + 1];
if (a[2].startsWith("npm:crashes")) { console.error("cannot read it from https://a:secret123@x.example"); process.exit(3); }
const reports = ${JSON.stringify({
  "npm:flat-stream@0.1.1": supply(20, [finding("x", { level: "critical", title: "Runs hidden code", file: "index.min.js", line: 1 }), finding("x", { level: "notice", title: "New" })]),
  "npm:native@1.0.0": supply(null, [], { unread: [{ file: "a.node", reason: "compiled" }] }),
  "npm:types@1.0.0": supply(null, [], { summary: { score: null, filesRead: 0 } }),
  other: supply(100)
})};
require("fs").writeFileSync(out, JSON.stringify(reports[a[2]] ?? reports.other));`;

const toolsWith = (dependencies: object) => fakeTools({ supply: TOOL, loader: loader({ "package.json": JSON.stringify({ name: "some-mcp", dependencies }) }) });
/** A package that installs these, against one that had no dependencies. */
async function update(dependencies: object, options: SuiteOptions = {}): Promise<SuiteReport> {
  asked = [];
  const before = await runSuite({ target: "npm:some-mcp", layers: ["supply"], toolsDir: toolsWith({}) });
  return runSuite({ target: "npm:some-mcp", layers: ["supply"], toolsDir: toolsWith(dependencies), compare: { ...before, dependencies: {} }, ...options });
}
const read = (r: SuiteReport) => (r.comparison?.dependencies?.read ?? []).map((d) => [d.name, d.target, d.status, d.score]);

test("a clean update that pulls in a bad package does not pass as one", async () => {
  const r = await update({ "flat-stream": "^0.1.0", tidy: "^1.0.0" });
  assert.deepEqual(read(r), [["flat-stream", "npm:flat-stream@0.1.1", "graded", 20], ["tidy", "npm:tidy@1.5.0", "graded", 100]]);
  const text = formatText(r);
  assert.match(text, /\n {2}New dependency flat-stream \^0\.1\.0, read in version 0\.1\.1: 20\/100 \(F\), 1 critical, 1 low\n {4}\[CRITICAL\] SA-001 Runs hidden code {2}index\.min\.js:1\n {2}New dependency tidy \^1\.0\.0, read in version 1\.5\.0: 100\/100 \(A\), no findings\n/);
  assert.match(formatSarif(r), /Runs hidden code/);
  // The target itself is as good as before.
  assert.deepEqual([r.verdict, r.summary.score, r.comparison?.added.length], ["ok", 100, 0]);
  assert.deepEqual(whatIsNew(r.comparison!, "high"), ["a new dependency has findings that are high or worse: flat-stream"]);
  const good = await update({ tidy: "^1.0.0" });
  assert.deepEqual(whatIsNew(good.comparison!, "low"), []);
  assert.ok(!formatText(good).includes("CRITICAL"));
});

test("a dependency that could not be read keeps the gate shut, and one without code does not", async () => {
  const cases: [string, string, RegExp][] = [
    ["native", "1", /no score: files were not read: a\.node \(compiled\)/],
    ["crashes", "1", /NOT READ: .*cannot read it/],
    ["busy", "1", /NOT READ: registry\.npmjs\.org answered 503/],
    ["offline", "1", /NOT READ: registry\.npmjs\.org could not be reached/],
    ["private", "1", /NOT READ: registry\.npmjs\.org has no such package/],
    ["tidy", "^9", /NOT READ: no version on npm fits/],
    ["tidy", "git+https://a:secret123@github.com/x/y.git", /git\+https:\/\/\*\*\*@github\.com\/x\/y\.git: NOT READ: it does not come from the registry/],
    ["tidy", "someone/tidy", /NOT READ: it does not come from the registry/],
    ["../../tidy", "1", /NOT READ: its name cannot be looked up/]
  ];
  for (const [name, wanted, says] of cases) {
    const r = await update({ [name]: wanted });
    assert.match(formatText(r), says, name);
    assert.ok(!formatJson(r).includes("secret123"));
    assert.match(whatIsNew(r.comparison!, "critical").join(), /something new could hide in new dependencies that were not read in full: /, name);
  }
  const types = await update({ types: "1" });
  assert.match(formatText(types), /New dependency types 1, read in version 1\.0\.0: nothing to check: no package code was found/);
  assert.deepEqual(whatIsNew(types.comparison!, "low"), []);
});

test("under an alias, the package that really gets installed is read", async () => {
  const r = await update({ tidy: "npm:flat-stream@^0.1.0", other: "npm:@some/thing" });
  assert.deepEqual(read(r), [["tidy", "npm:flat-stream@0.1.1", "graded", 20], ["other", "npm:@some/thing@1.0.0", "graded", 100]]);
  assert.match(formatText(r), /New dependency tidy npm:flat-stream@\^0\.1\.0, read in version flat-stream@0\.1\.1: 20/);
});

test("nothing is looked up for an archive on this computer, without the layer, or when nothing is new", async () => {
  asked = [];
  const pack = (dependencies: object) => tgz({ "package.json": JSON.stringify({ name: "a", version: "1.0.0", dependencies }), "index.js": "" });
  const local = await runSuite({ target: pack({ "our-secret-project": "1" }), compare: pack({}), layers: ["supply"] });
  assert.match(formatText(local), /New dependency our-secret-project 1\n {2}The code of this dependency was not read/);
  assert.deepEqual(whatIsNew(local.comparison!, "low"), []);
  const without = await update({ tidy: "1" }, { layers: ["config"] });
  assert.deepEqual(without.comparison?.dependencies, { added: { tidy: "1" }, gone: {} });
  assert.equal((await update({})).comparison?.dependencies?.read, undefined);
  assert.deepEqual(asked, []);
});

test("Python dependencies are read in the version that pip takes, once for each", async () => {
  let runs = 0;
  const go = (added: Record<string, string>) => readDependencies("pypi", added, { toolsDir: fakeTools({ supply: TOOL }), timeoutMs: 20_000, onLayer: () => runs++ });
  const targets = async (wanted: string) => (await go({ tidy: wanted })).map((d) => d.target ?? d.reason);
  assert.deepEqual(await targets(">=1,<2"), ["pypi:tidy==1.0"]);
  assert.deepEqual(await targets(`[extra]>=1; python_version < "3"`), ["pypi:tidy==2.0"]);
  assert.deepEqual(await targets(`==1.1; python_version < "3" | >=2; python_version >= "3"`), ["pypi:tidy==1.1", "pypi:tidy==2.0"]);
  runs = 0;
  assert.deepEqual(await targets(`>=1; os_name == "nt" | >=2; os_name != "nt"`), ["pypi:tidy==2.0"]);
  assert.equal(runs, 1);
  assert.deepEqual(await targets("@ https://example.com/y.whl"), ["it does not come from the registry"]);
  assert.deepEqual(await targets(">=3"), ["no version on PyPI fits"]);
});

test("an update with very many dependencies is read up to a limit, and says so", async () => {
  // The worst is not behind "and 2 more".
  const worst = await update({ ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`y${i}`, "npm:types@1"])), "flat-stream": "^0.1.0" });
  assert.match(formatText(worst), /as before\n {2}New dependency flat-stream /);
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`x${i}`, "1"]));
  const r = await update({ ...many, tidy: "1" });
  assert.equal(asked.length, 40);
  assert.equal(r.comparison?.dependencies?.read?.length, 61);
  assert.match(formatJson(r), /only the first 40 are read/);
  const text = formatText(r);
  assert.match(text, /and 51 more new dependencies, all of them in the JSON report/);
  assert.ok(text.length < 5000);
});
