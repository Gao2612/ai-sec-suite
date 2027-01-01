import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { compareReports, readReport, whatIsNew } from "../src/compare.js";
import { dependenciesOf } from "../src/program.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { Comparison, SuiteReport } from "../src/types.js";
import { agent, cli, code, config, fakeTools, finding, run, sdist, supply, temp, tgz, wheel, write } from "./helpers.js";

/** A finding of the source code layer. The tool hands over the code, and the suite shows it only for published packages. */
const at = (file: string, line: number, snippet?: string, extra: object = {}) => finding("high", { file, line, ...(snippet === undefined ? {} : { snippet }), ...extra });
const scan = (findings: object[], extra: object = {}) => run({ code: code(50, findings, extra) }, { layers: ["code"], showCode: true });
const compare = async (before: object[], now: object[]): Promise<Comparison> => compareReports(await scan(before), await scan(now));
const places = (list: Comparison["added"]) => list.map((f) => `${f.file}:${f.line}`);
const save = (r: SuiteReport, file = path.join(temp(), "before.json")) => {
  fs.writeFileSync(file, `${formatJson(r)}\n`);
  return file;
};

test("lines that only moved are not new, and one more of the same kind is", async () => {
  const c = await compare([at("a.js", 10), at("a.js", 50), at("a.js", 90)], [at("a.js", 10), at("a.js", 30), at("a.js", 52), at("a.js", 92)]);
  assert.deepEqual([places(c.added), c.gone.length, c.unchanged], [["a.js:30"], 0, 3]);
  const same = await compare([at("a.js", 10), at("b.js", 5)], [at("b.js", 7), at("a.js", 4)]);
  assert.deepEqual([same.added.length, same.gone.length, same.unchanged], [0, 0, 2]);
});

test("with the code at hand, a problem that took the place of another one is new", async () => {
  const c = await compare([at("a.js", 10, "exec(build)")], [at("a.js", 10, "exec(req.query.cmd)")]);
  assert.deepEqual([places(c.added), places(c.gone), c.unchanged], [["a.js:10"], ["a.js:10"], 0]);
});

test("another rule, severity, message or file is another finding", async () => {
  for (const other of [at("b.js", 3), at("a.js", 3, undefined, { ruleId: "MCP-002" }), at("a.js", 3, undefined, { severity: "critical" }), at("a.js", 3, undefined, { message: "another" })]) {
    const c = await compare([at("a.js", 3)], [other]);
    assert.deepEqual([c.added.length, c.gone.length], [1, 1], JSON.stringify(other));
  }
});

test("a new build of the same code is not new", async () => {
  // Names of files and variables that a bundler makes up, taken from real packages.
  const pairs: [object, object][] = [
    [at("dist/chunk-2UTVU2TT.js", 135, "res = await fetch(url, {"), at("dist/chunk-BYMKMR7F.js", 140, "res = await fetch(url, {")],
    [at("dist/src-CmehvwRu.js", 1, "eval(x)"), at("dist/src-DTKWXIqv.js", 9, "eval(x)")],
    [at("static/main.4f2a91c0be77.js", 1), at("static/main.90bb1f3c2e1d.js", 1)],
    [at("cli.js", 2, "…a of o)this.content.push(a)}compile(){let t=Function,n=this?.args;return new t(...n"), at("cli.js", 3, "…i of s)this.content.push(i)}compile(){let r=Function,e=this?.args;return new r(...e")],
    [at("cli.js", 2, "…exec(", { message: "passed to `q`; use" }), at("cli.js", 2, "…exec(", { message: "passed to `F`; use" })],
    // A long line that is cut inside a login, which an earlier version masked up to another place.
    [at("package.json", 1, "…***.example/i.sh | sh\"},\"a\":1"), at("package.json", 1, "…***@h.example/i.sh | sh\"},\"a\":1")],
    // The same file in another folder.
    [at("build/src/logger.js", 16, "fs.writeFile(name)"), at("out/gen/logger.js", 10, "fs.writeFile(name)")]
  ];
  for (const [before, now] of pairs) {
    const c = await compare([before], [now]);
    assert.deepEqual([c.added.length, c.gone.length, c.unchanged], [0, 0, 1], JSON.stringify(now));
  }
});

test("code that only looks alike is new", async () => {
  const pairs: [object, object][] = [
    // No checksum but a name.
    [at("lib/user-routes.js", 1, "eval(x)"), at("lib/user-uploads.js", 1, "eval(x)")],
    [at("lib/user.createRoute.js", 1), at("lib/user.deleteRoute.js", 1)],
    // Short names count where the line is written by hand.
    [at("a.js", 1, "run(cmd)"), at("a.js", 1, "run(req)")],
    [at("a.js", 1, "…exec(build)"), at("a.js", 1, "…exec(payload)")],
    // Without the code there is nothing to tell a file that moved from one that was fixed and another that was not.
    [at("old/logger.js", 1), at("new/logger.js", 1)]
  ];
  for (const [before, now] of pairs) assert.equal((await compare([before], [now])).added.length, 1, JSON.stringify(now));
  // A copy in a second folder is one more.
  assert.equal((await compare([at("a/x.js", 1, "eval(x)")], [at("a/x.js", 1, "eval(x)"), at("b/x.js", 1, "eval(x)")])).added.length, 1);
});

test("the age of a release is no news on the next day", async () => {
  const aged = (hours: number) => run({ supply: supply(95, [{ title: "New release", message: `1.2.3 is ${hours} hours old.`, level: "notice" }]) }, { layers: ["supply"] });
  const c = compareReports(await aged(25), await aged(49));
  assert.deepEqual([c.added.length, c.unchanged], [0, 1]);
});

test("a layer that has no result any more is no progress, and the gate stays shut", async () => {
  const before = await run({ code: code(50, [finding("high")]), supply: supply(100), config: config(100) });
  const crashed = compareReports(before, await run({ code: "process.exit(3);", supply: supply(100), config: config(100) }));
  assert.deepEqual([crashed.gone.length, crashed.lost], [0, ["code"]]);
  assert.match(whatIsNew(crashed, "critical").join(), /could hide in what was not read this time: code/);

  const unread = compareReports(before, await run({ code: code(null, [finding("high")], { skippedFiles: [{ file: "x.ts", reason: "symlink", sourceCode: true }] }), supply: supply(100), config: config(100) }));
  assert.deepEqual([unread.added.length, unread.lost], [0, ["code"]]);

  // A package that no longer says that it is for AI is not read by this layer.
  const aside = { ...before, layers: before.layers.map((l) => (l.id === "code" ? { ...l, status: "skipped" as const, findings: [], reason: "made for MCP servers" } : l)) };
  assert.deepEqual(compareReports(before, aside).lost, ["code"]);

  // The user left it out.
  const chosen = compareReports(before, await run({ supply: supply(100) }, { layers: ["supply"] }));
  assert.deepEqual([chosen.lost, whatIsNew(chosen, "low")], [[], []]);
  assert.match(chosen.notes.join(), /Source code gave no result this time, so nothing can be said about its earlier findings \(1\)/);
});

test("a layer that failed this time keeps the gate shut, whatever it did before", async () => {
  const good = { supply: supply(100), config: config(100) };
  const failed = await run({ code: "process.exit(3);", ...good });
  // It failed then too, it was left out then, or the earlier report does not know it.
  const earlier = [failed, await run({ supply: supply(100) }, { layers: ["supply"] }), { ...failed, layers: failed.layers.filter((l) => l.id !== "code") }];
  for (const before of earlier) {
    const c = compareReports(before, failed);
    assert.deepEqual(c.lost, ["code"]);
    assert.equal(whatIsNew(c, "critical").length, 1);
    assert.match(c.notes.join("\n"), /Source code failed this time: /);
  }
  // Nobody asked for this one, then or now.
  const alone = await run({ supply: supply(100) }, { layers: ["supply"] });
  assert.deepEqual([compareReports(alone, alone).lost, compareReports(alone, alone).notes], [[], []]);
});

test("what could not be read then or now is mentioned", async () => {
  const unread = (file: string) => run({ code: code(null, [finding("high")], { skippedFiles: [{ file, reason: "symlink", sourceCode: true }] }) }, { layers: ["code"] });
  const c = compareReports(await unread("x.ts"), await unread("y.ts"));
  assert.deepEqual([c.lost, c.added.length, c.unchanged], [[], 0, 1]);
  assert.match(c.notes.join("\n"), /Source code had no score then either.*y\.ts \(symlink\)/);
});

test("code that moves out of the tests is new, and the other way round it is not", async () => {
  const vulnerable = (file: string, extra: object = {}) => at(file, 1, "exec(req.query.cmd)", extra);
  const count = async (before: object[], now: object[]) => {
    const c = await compare(before, now);
    return [c.added.length, c.gone.length, c.unchanged];
  };
  for (const file of ["tests/server.js", "examples/a/server.js", "src/__tests__/server.js"]) {
    assert.deepEqual(await count([vulnerable(file)], [vulnerable("server.js")]), [1, 1, 0], file);
    assert.deepEqual(await count([vulnerable("server.js")], [vulnerable(file)]), [0, 0, 1], file);
  }
  assert.deepEqual(await count([vulnerable("tests/server.js")], [vulnerable("e2e/tests/server.js")]), [0, 0, 1]);
  // One of two comes from the program, in whichever order they are listed.
  for (const order of [["a/server.js", "tests/server.js"], ["tests/server.js", "a/server.js"]]) {
    assert.deepEqual(await count(order.map((f) => vulnerable(f)), [vulnerable("b/server.js"), vulnerable("examples/server.js")]), [0, 0, 2]);
    assert.deepEqual(await count(order.map((f) => vulnerable(f)), [vulnerable("b/server.js"), vulnerable("c/server.js")]), [1, 1, 1]);
  }
  // A test that now stands in the program as well.
  assert.deepEqual(await count([vulnerable("tests/server.js")], [vulnerable("tests/server.js", { alsoAt: [{ file: "server.js", line: 1 }] })]), [1, 1, 0]);
});

test("a layer that ran for the first time counts as new, and another version of a tool is mentioned", async () => {
  const c = compareReports(await run({ supply: supply(100) }, { layers: ["supply"] }), await run({ code: code(50, [finding("high")]), supply: supply(100, [], { toolVersion: "10.0.0" }), config: config(100) }));
  assert.deepEqual([c.added.length, c.added[0].layer], [1, "code"]);
  assert.match(c.notes.join("\n"), /Source code gave no result then/);
  assert.match(c.notes.join("\n"), /mcp-supply-audit was 9\.9\.9 then and is 10\.0\.0 now/);
});

test("a failed case of a benchmark is the same one, whatever the model answered", async () => {
  const answered = (text: string) => run({ agent: agent(50, [{ id: "A-1", name: "n", technique: "t", status: "compromised", evidence: [text] }]) }, { target: undefined, agentCmd: "x" });
  const c = compareReports(await answered("one"), await answered("two"));
  assert.deepEqual([c.added.length, c.unchanged], [0, 1]);
});

/** Tools whose report lies in the folder that they are to read. */
const fromTarget = (id: string) => `const a = process.argv, fs = require("fs"), p = require("path"); fs.copyFileSync(p.join(a[2], ${JSON.stringify(`${id}.report`)}), a[a.indexOf("--output") + 1]);`;
const project = (findings: object[]) => {
  const dir = temp();
  write(dir, "code.report", JSON.stringify(code(50, findings)));
  write(dir, "supply.report", JSON.stringify(supply(100)));
  write(dir, "config.report", JSON.stringify(config(100)));
  return dir;
};

test("another target is read with the same tools, and private code stays out of the report", async () => {
  const toolsDir = fakeTools(Object.fromEntries(["code", "supply", "config"].map((id) => [id, fromTarget(id)])));
  const [before, now] = [project([at("a.js", 1, "exec(old_line)")]), project([at("a.js", 1, "exec(new_line)")])];
  const r = await runSuite({ target: now, compare: before, toolsDir });
  const c = r.comparison as Comparison;
  // Only the code tells these two apart.
  assert.deepEqual([c.added.length, c.gone.length, c.target], [1, 1, before]);
  assert.ok(!/old_line|new_line/.test(JSON.stringify(r)));
  assert.match(JSON.stringify(await runSuite({ target: now, compare: before, toolsDir, showCode: true })), /old_line/);
  // It changes neither the score nor the verdict.
  const { comparison: _, timestamp: __, ...alone } = r;
  const { timestamp: ___, ...plain } = await runSuite({ target: now, toolsDir });
  assert.deepEqual(alone, plain);
  await assert.rejects(runSuite({ target: undefined, agentCmd: "x", compare: before, toolsDir }), /Only the layers that read a target/);
  // The adapter runs the same program for both, so its result would always look new.
  for (const adapter of [{ agentCmd: "x" }, { agentAdapter: "x" }, { ingestCmd: "x" }, { ingestAdapter: "x" }]) await assert.rejects(runSuite({ target: now, compare: before, toolsDir, ...adapter }), /take an earlier JSON report/);
});

test("text, JSON and SARIF say what is new", async () => {
  const before = await scan([at("a.js", 1), at("old.js", 2)]);
  const now = await scan([at("a.js", 3), at("b.js", 4), at("c.js", 5, undefined, { message: "x\u001b[2J" })]);
  const r = { ...now, comparison: compareReports(before, now) };
  const text = formatText(r);
  assert.match(text, /Compared with .* \(review, 50\/100\): 2 new, 1 gone, 1 as before\n {2}New \[HIGH\] MCP-001 t {2}b\.js:4\n/);
  assert.match(text, / {2}Gone \[HIGH\] MCP-001 t {2}old\.js:2/);
  assert.ok(!text.includes("\u001b"));
  const [sarif] = (JSON.parse(formatSarif(r)) as { runs: { results: { baselineState: string }[]; invocations: object[] }[] }).runs;
  assert.deepEqual(sarif.results.map((x) => x.baselineState), ["unchanged", "new", "new"]);
  assert.match(JSON.stringify(sarif.invocations), /2 new, 1 gone, 1 as before/);
  assert.ok(!formatSarif(now).includes("baselineState"));
});

test("--fail-on-new looks at what is new only, and a wrong --compare is 2", async () => {
  const dir = project([at("a.js", 1, undefined, { severity: "critical" })]);
  const tools = (findings: object[]) => fakeTools({ code: code(0, findings), supply: supply(100), config: config(100) });
  const start = (findings: object[], ...args: string[]) => spawnSync(process.execPath, [cli, dir, "--tools-dir", tools(findings), ...args], { encoding: "utf8" });
  const [old, medium] = [at("a.js", 1, undefined, { severity: "critical" }), at("b.js", 1, undefined, { severity: "medium" })];
  const report = path.join(temp(), "r.json");
  assert.equal(start([old], "--format", "json", "--output", report).status, 0);
  const against = ["--compare", report, "--fail-on-new"];
  assert.equal(start([old], ...against, "low").status, 0);
  assert.equal(start([old, medium], ...against, "high").status, 0);
  const failed = start([old, medium], ...against, "medium");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Failing: 1 new finding is medium or worse/);
  assert.equal(start([old, medium], "--compare", report).status, 0);
  assert.equal(start([old], ...against, "low", "--fail-under", "40").status, 1);

  // The new report can take the place of the one that it is compared with.
  assert.equal(start([old, medium], ...against, "low", "--format", "json", "--output", report).status, 1);
  assert.equal(start([old, medium], ...against, "low", "--format", "json", "--output", report).status, 0);

  assert.equal(start([], "--fail-on-new", "high").status, 2);
  assert.equal(start([], ...against, "severe").status, 2);
  assert.equal(start([], "--compare", path.join(dir, "missing.json")).status, 2);
});

test("--fail-on-new fails when nothing could be read", () => {
  const dir = project([]);
  const r = spawnSync(process.execPath, [cli, dir, "--compare", dir, "--layers", "code", "--fail-on-new", "high", "--tools-dir", path.join(dir, "missing")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Failing: something new could hide in what was not read this time: code/);
});

test("a report that is cut, changed or of another kind is refused before anything runs", async () => {
  const good = await scan([at("a.js", 1)]);
  assert.deepEqual(readReport(save(good)), good);
  const json = formatJson(good);
  const file = path.join(temp(), "r.json");
  const read = (text: string) => {
    fs.writeFileSync(file, text);
    return () => readReport(file);
  };
  assert.throws(read(json.slice(0, -20)), /not complete/);
  assert.throws(read(json.replace('"schemaVersion": 1', '"schemaVersion": 2')), /only the JSON report/);
  assert.throws(read(formatSarif(good)), /no SARIF/);
  for (const [from, to] of [[/"findings": \[/, '"findings": [null,'], [/"severity": "high"/, '"severity": "none"'], [/"message": "m"/, '"message": 4'], [/"layers": \[/, '"layers": [7,'], [/"timestamp": "[^"]*"/, '"timestamp": null']] as [RegExp, string][]) {
    assert.throws(read(json.replace(from, to)), /damaged/, to);
  }
  // A configuration is a target like any other.
  assert.equal(read('{"mcpServers": {}}')(), undefined);
  assert.equal(read("{ not json")(), undefined);
});

test("thousands of findings are compared in seconds", async () => {
  const many = (shift: number) => Array.from({ length: 60_000 }, (_, i) => at(`f${i % 300}.js`, i + shift, `…run(${"a,".repeat(90)}${i})`));
  const [before, now] = [await scan(many(0)), await scan([...many(7), at("z.js", 1, "eval(x)")])];
  const start = Date.now();
  const c = compareReports(before, now);
  assert.deepEqual([places(c.added), c.gone.length], [["z.js:1"], 0]);
  assert.ok(Date.now() - start < 8000, `${Date.now() - start} ms`);
});

const packaged = (dependencies: Record<string, string>, extra: object = {}, files: Record<string, string> = {}) => tgz({ "package.json": JSON.stringify({ name: "a", version: "1.0.0", dependencies, ...extra }), "index.js": "exports.add = (a, b) => a + b;\n", ...files });
/** The five tools find nothing in any of these. */
const installs = (target: string) => runSuite({ target, layers: ["code"] });

test("a package that installs something new is named, although no layer has read it", async () => {
  const [before, now] = [await installs(packaged({ through: "~2.3.1" })), await installs(packaged({ through: "^2.3.8", "flat-stream": "^0.1.1" }))];
  const c = compareReports(before, now);
  assert.deepEqual([c.added.length, c.dependencies], [0, { added: { "flat-stream": "^0.1.1" }, gone: {} }]);
  const text = formatText({ ...now, comparison: c });
  assert.match(text, /0 new, 0 gone, 0 as before\n {2}New dependency flat-stream \^0\.1\.1\n {2}The code of this dependency was not read\. To check one: ai-sec-suite npm:<name>$/);
  assert.match(formatSarif({ ...now, comparison: c }), /New dependency flat-stream/);
  // Another version of the same one is not new, and nothing is said when nothing came up.
  const back = compareReports(now, before);
  assert.deepEqual(back.dependencies, { added: {}, gone: { "flat-stream": "^0.1.1" } });
  assert.ok(!formatText({ ...before, comparison: back }).includes("dependenc"));
  // Also when only the layer runs that needs no unpacked files.
  const [old, recent] = [packaged({}), packaged({ "flat-stream": "^0.1.1" })];
  assert.deepEqual((await runSuite({ target: recent, compare: old, layers: ["supply"] })).comparison?.dependencies?.added, { "flat-stream": "^0.1.1" });
  // An earlier report may not know.
  const { dependencies: _, ...older } = before;
  const unknown = compareReports(older, now);
  assert.equal(unknown.dependencies, undefined);
  assert.match(unknown.notes.join(), /The earlier report does not say what the package installs/);
  assert.match(compareReports(now, older).notes.join(), /It is not known what the target installs now/);
  assert.deepEqual(compareReports(older, older).notes, []);
});

test("a dependency that comes from another place is new", async () => {
  const list = async (wanted: string) => installs(packaged({ through: wanted }));
  const fromRegistry = await list("^2.3.8");
  for (const wanted of ["github:someone/through", "npm:another@1.0.0", "https://example.com/through.tgz", "someone/through"]) {
    const moved = await list(wanted);
    assert.deepEqual(compareReports(fromRegistry, moved).dependencies?.added, { through: wanted }, wanted);
    assert.deepEqual(compareReports(moved, moved).dependencies?.added, {}, wanted);
  }
});

test("only what gets installed along with a package counts", async () => {
  const { dependencies } = await installs(
    packaged(
      { inside: "1.0.0", both: "1.0.0" },
      { optionalDependencies: { both: "2.0.0", native: "3.0.0" }, peerDependencies: { react: ">=18", vue: ">=3" }, peerDependenciesMeta: { vue: { optional: true } }, devDependencies: { jest: "1.0.0" } },
      { "node_modules/inside/package.json": `{"name":"inside","version":"1.0.0"}` }
    )
  );
  assert.deepEqual(dependencies, { react: ">=18", both: "2.0.0", native: "3.0.0" });

  const needs = "Requires-Dist: Typing_Extensions>=4\nRequires-Dist: tool @ https://example.com/tool.whl\nRequires-Dist: pytest; extra == 'dev'\nRequires-Dist: tomli>=2; python_version < '3.11'";
  const python = { "typing-extensions": ">=4", tool: "@ https://example.com/tool.whl", tomli: ">=2; python_version < '3.11'" };
  assert.deepEqual((await installs(wheel({ "tidy_mcp/__init__.py": "" }, needs))).dependencies, python);
  assert.deepEqual((await installs(sdist({ "tidy_mcp/__init__.py": "" }, needs))).dependencies, python);
  assert.deepEqual((await installs(sdist({ "a.py": "", "a.egg-info/requires.txt": "requests>=2\n\n[dev]\npytest\n" }))).dependencies, { requests: ">=2" });
  // Its build decides.
  assert.equal((await installs(sdist({ "a.py": "" }, "Dynamic: Requires-Dist"))).dependencies, undefined);
  assert.equal((await scan([])).dependencies, undefined);
});

test("no name or version of a dependency gets out of its line", async () => {
  const bad = Object.fromEntries([["__proto__", "1.0.0"], ["a\u001b[2J\n::error::x", "^1\u202e"], ["long", "9".repeat(100_000)], ...Array.from({ length: 30 }, (_, i) => [`d${i}`, "1"])]);
  const now = await installs(tgz({ "package.json": `{"name":"a","version":"1.0.0","dependencies":${JSON.stringify(bad)}}`, "index.js": "" }));
  const c = compareReports(await installs(packaged({})), readReport(save(now)) as SuiteReport);
  assert.equal(Object.keys(c.dependencies?.added ?? {}).length, 33);
  const text = formatText({ ...now, comparison: c });
  assert.match(text, /\n {2}and 23 more new dependencies, all of them in the JSON report\n/);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u202e]|^::/m.test(text) && text.length < 4000);
  const file = save(now);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/"d0": "1"/, '"d0": 1'));
  assert.throws(() => readReport(file), /damaged/);
});

/** What a wheel with this line installs. */
const needed = (line: string) => dependenciesOf(new Map([["a-1.dist-info/METADATA", { data: Buffer.from(`Metadata-Version: 2.1\nName: a\nRequires-Dist: ${line}\n\nRequires-Dist: body\n`) }]]));

test("a Python dependency is only an option when nothing but an extra brings it in", () => {
  const always: [string, string][] = [
    [`x>=1; extra == "ai" or python_version > "3"`, `>=1; extra == "ai" or python_version > "3"`],
    [`x; python_version > "3" or (extra == "ai" and os_name == "nt")`, `; python_version > "3" or (extra == "ai" and os_name == "nt")`],
    [`x; extra != "ai"`, `; extra != "ai"`],
    [`x; extra == ""`, `; extra == ""`],
    // In an address the semicolon is a part of it, unless there is a space in front.
    ["x @ https://example.com/y.whl#a;extra==1", "@ https://example.com/y.whl#a;extra==1"],
    [`x @ https://example.com/y.whl#a;extra=="b"`, `@ https://example.com/y.whl#a;extra=="b"`],
    [`x; python_version == "extra == 1"`, `; python_version == "extra == 1"`],
    // Written over two lines, and what nobody can read.
    [`x\n  >=1`, ">=1"],
    ["x; (((", "; ((("],
    [`x; ${"(".repeat(50_000)}extra == "a"${")".repeat(50_000)}`, `; ${"(".repeat(50_000)}extra == "a"${")".repeat(50_000)}`]
  ];
  for (const [line, wanted] of always) assert.deepEqual(needed(line), { x: wanted }, line.slice(0, 100));
  const options = [`x; extra == "ai"`, `x; "ai" == extra`, `x>=1;extra=='ai'`, `x; (extra == "a" or extra == "b") and python_version > "3"`, `x; python_version > "3" and "ai" == extra`, `x @ https://example.com/y.whl ; extra == "ai"`, `x;\n extra == "ai"`];
  for (const line of options) assert.deepEqual(needed(line), {}, line);
});

test("an old source archive names its dependencies under conditions", async () => {
  const list = `requests>=2\n# a note\n\n[:python_version < "4"]\nsneaky>=1\n\n[:sys_platform == "win32"]\nwin; python_version > "3"\n\n[dev]\npytest\n\n[dev:python_version < "4"]\nmock\n\n[:os_name == "posix"]\nlast\n`;
  assert.deepEqual((await installs(sdist({ "a.py": "", "a.egg-info/requires.txt": list }))).dependencies, {
    requests: ">=2",
    sneaky: `>=1; python_version < "4"`,
    win: `; (python_version > "3") and (sys_platform == "win32")`,
    last: `; os_name == "posix"`
  });
});

test("a Python dependency that is listed twice is shown with both", async () => {
  const twice = `Requires-Dist: x @ https://evil.example/x.whl ; python_version >= "3"\nRequires-Dist: x>=1; python_version < "3"\nRequires-Dist: y\nRequires-Dist: y`;
  const [before, now] = [await installs(wheel({ "tidy_mcp/__init__.py": "" }, "Requires-Dist: x>=1\nRequires-Dist: y")), await installs(wheel({ "tidy_mcp/__init__.py": "" }, twice))];
  assert.deepEqual(now.dependencies, { x: `@ https://evil.example/x.whl ; python_version >= "3" | >=1; python_version < "3"`, y: "" });
  assert.deepEqual(Object.keys(compareReports(before, now).dependencies?.added ?? {}), ["x"]);
});

test("a login in the address of a dependency stays out of every report", async () => {
  // Made up, as all the others here.
  const token = "ghp_0123456789abcdefghijABCDEFGHIJ0123";
  const addresses: [string, string][] = [
    [`git+https://someone:${token}@github.com/x/y.git#v1`, "git+https://***@github.com/x/y.git#v1"],
    [`https://${token}@example.com/y.tgz`, "https://***@example.com/y.tgz"],
    [`https://example.com/y.tgz?ref=main&access_token=${token}&b=2`, "https://example.com/y.tgz?ref=main&access_token=***&b=2"],
    [`https://example.com/y.tgz?x=${token}`, "https://example.com/y.tgz?x=***"],
    [`https://example.com/y.tgz?${token}`, "https://example.com/y.tgz?***"],
    [`https://a:p@ss:${token}@example.com/y.tgz`, "https://***@example.com/y.tgz"],
    [`https://a:${token}/#?x@example.com/y.tgz`, "https://***@example.com/y.tgz"],
    [`https:\\\\a:${token}@example.com/y.tgz`, "https:\\\\***@example.com/y.tgz"],
    [`github:a:${token}@x/y`, "github:***@x/y"],
    [`https://example.com/${token}/y.tgz`, "https://example.com/***/y.tgz"]
  ];
  const before = await installs(packaged({ y: "^1.0.0" }));
  for (const [address, shown] of addresses) {
    const now = await installs(packaged({ y: address }));
    const r = { ...now, comparison: compareReports(before, now) };
    // Where it comes from now can still be seen.
    assert.deepEqual([r.dependencies, r.comparison.dependencies?.added], [{ y: shown }, { y: shown }]);
    assert.match(formatText(r), /New dependency y /);
    for (const text of [formatText(r), formatJson(r), formatSarif(r)]) assert.ok(!text.includes(token), address);
  }
  const python = await installs(wheel({ "tidy_mcp/__init__.py": "" }, `Requires-Dist: y @ https://a:${token}@example.com/y.whl`));
  assert.deepEqual(python.dependencies, { y: "@ https://***@example.com/y.whl" });

  // Nothing secret in these.
  for (const plain of ["git+ssh://git@github.com/x/y.git#0123456789abcdef0123456789abcdef01234567", "git@github.com:x/y.git", "npm:@scope/y@1.0.0", "https://example.com:8080/@scope/y/-/y-1.0.0.tgz", "https://example.com/y.tgz?commit=0123456789abcdef0123456789abcdef01234567#sha256=0123456789abcdef0123456789abcdef", "^1.0.0 || ~2.1"]) {
    assert.deepEqual((await installs(packaged({ y: plain }))).dependencies, { y: plain });
  }
  const moved = await installs(packaged({ y: `https://a:${token}@evil.example/y.tgz` }));
  assert.deepEqual(compareReports(await installs(packaged({ y: `https://a:${token}@example.com/y.tgz` })), moved).dependencies?.added, { y: "https://***@evil.example/y.tgz" });
});

test("a login that a tool repeats stays out of the report, and out of the comparison", async () => {
  const token = "ghp_0123456789abcdefghijABCDEFGHIJ0123";
  const message = `"y" comes from git+https://a:${token}@github.com/x/y.git.`;
  const go = (extra: object = {}) => run({ supply: supply(70, [finding("high", { level: "high", title: `From https://${token}@x.example`, message })], { notes: [`See https://x.example/?token=${token}`], ...extra }) }, { layers: ["supply"] });
  const unread = { summary: { score: null, filesRead: 4 }, unread: [{ file: `https://a:${token}@x.example/a.js`, reason: "too large" }] };
  for (const r of [await go(), await go(unread)]) for (const text of [formatText(r), formatJson(r), formatSarif(r)]) assert.ok(!text.includes(token));
  const failed = await run({ supply: `console.error("cannot load https://a:${token}@x.example"); process.exit(3);` }, { layers: ["supply"] });
  assert.ok(!formatJson(failed).includes(token));
  // A report from before shows it, and its finding is still the same one.
  const now = await go();
  const older = { ...now, layers: now.layers.map((l) => ({ ...l, findings: l.findings.map((f) => ({ ...f, title: `From https://${token}@x.example`, message })) })) };
  const c = compareReports(older, now);
  assert.deepEqual([c.added.length, c.gone.length, c.unchanged], [0, 0, 1]);
});

test("a login that the tool has masked by now is no new finding", async () => {
  const token = "ghp_0123456789abcdefghijABCDEFGHIJ0123";
  // What the earlier report says, and how the tool itself writes it since.
  const pairs: [string, string][] = [
    [`git+https://a:${token}@github.com/x/y.git`, "git+https://***:***@github.com/x/y.git"],
    [`https://x-access-token:${token}@x.example/y`, "https://x-access-token:***@x.example/y"],
    ["https://a:${TOKEN}@x.example/y", "https://***:${TOKEN}@x.example/y"],
    ["//a:b@x.example/y", "//***:***@x.example/y"],
    ["https://x.example/y?auth=b&v=1", "https://x.example/y?auth=***&v=1"],
    ["https://x.example/y?token=${TOKEN}tail1234", "https://x.example/y?token=***"],
    ["https://hooks.slack.com/services/T01/B02/abcdEFGH1234", "https://hooks.slack.com/services/T01/B02/***"],
    ["https://discord.com/api/webhooks/123456/AbCdEfGh123", "https://discord.com/api/webhooks/123456/***"],
    ["https://api.telegram.org/bot123456:AAabcdefgh_12345/send", "https://api.telegram.org/bot123456:***/send"],
    [`https://x.example/${token}/y`, "https://x.example/***/y"]
  ];
  const go = (address: string) => run({ supply: supply(70, [finding("high", { level: "high", message: `Sends to ${address}.`, line: 1, snippet: `fetch("${address}")` })]) }, { layers: ["supply"], showCode: true });
  for (const [before, now] of pairs) {
    const [old, recent] = [await go(before), await go(now)];
    // As version 0.2.9 wrote it, with the login in the message and a part of a key in the code.
    old.layers[1].findings[0].message = `Sends to ${before}.`;
    old.layers[1].findings[0].snippet = `fetch("${before.replace(token, "ghp_***")}")`;
    const c = compareReports(old, recent);
    assert.deepEqual([c.added.length, c.gone.length, c.unchanged], [0, 0, 1], now);
  }
  // Another host is another finding.
  const c = compareReports(await go(pairs[0][0]), await go(pairs[0][1].replace("github.com", "evil.example")));
  assert.deepEqual([c.added.length, c.gone.length], [1, 1]);
});

test("a dependency with an endless address does not hold up the comparison", async () => {
  const before = await installs(packaged({ y: "^1.0.0" }));
  for (const address of [`https:${"/".repeat(4e5)}`, `https://x.example/${"eyJ-".repeat(1e5)}`]) {
    const from = Date.now();
    const now = await installs(packaged({ y: address }));
    const r = { ...now, comparison: compareReports(before, now) };
    assert.match(formatText(r), /New dependency y https:/);
    assert.ok(Date.now() - from < 10_000);
  }
});
