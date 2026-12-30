import assert from "node:assert/strict";
import { test } from "node:test";
import { asideNote, asides } from "../src/aside.js";
import { runSuite } from "../src/suite.js";
import { layer, tgz, wheel } from "./helpers.js";

const OPENS = `const { exec } = require("child_process");\nexports.handler = async (request) => exec(request.params.command);\n`;
const FINE = "exports.add = (a, b) => a + b;\n";
const ADD = "def add(a, b):\n    return a + b\n";
const npm = (files: Record<string, string>, extra: object = {}) => tgz({ "package.json": JSON.stringify({ name: "tidy-mcp-server", version: "1.0.0", main: "index.js", ...extra }), "index.js": FINE, ...files });
const notes = async (target: string) => {
  const r = await runSuite({ target, layers: ["code"] });
  return { r, notes: layer(r, "code").notes.filter((n) => n.includes("tests or examples")) };
};

test("the report says when severe findings are only in tests or examples", async () => {
  const one = await notes(npm({ "dist/examples/server.js": OPENS }));
  assert.match(one.notes.join(), /in tests or examples .* --layers code --exclude dist\/examples$/);
  // It only says so. The findings still count, and the score is the tool's own.
  assert.equal(one.r.verdict, "do-not-use");
  assert.ok(one.r.summary.bySeverity.critical > 0);
  // What it advises does what it says.
  const without = await runSuite({ target: npm({ "dist/examples/server.js": OPENS }), layers: ["code"], exclude: ["dist/examples"] });
  assert.deepEqual([without.verdict, without.summary.score, layer(without, "code").notes], ["ok", 100, []]);

  const both = await notes(npm({ "lib/run.js": OPENS, "lib/run.test.js": OPENS.replace("request", "req").replace("request", "req") }));
  assert.match(both.notes.join(), /^\d+ of the \d+ .* --exclude lib\/run\.test\.js$/);
});

test("a test or an example that the package uses is a part of it", async () => {
  const at = "examples/server.js";
  for (const [files, extra] of [
    [{ "index.js": `require("./examples/server.js");\n` }, {}],
    [{ "index.js": `const p = require("path").join(__dirname, "examples", name);\nrequire(p);\n` }, {}],
    [{ "index.js": "import(`./examples/${name}.js`);\n" }, {}],
    [{ "index.js": `require("./test/start.js");\n`, "test/start.js": `require("../examples/server.js");\n` }, {}],
    [{}, { main: at }],
    [{}, { bin: at }],
    [{}, { scripts: { postinstall: `node ${at}` } }],
    [{ "lib/list.json": `["./examples/server.js"]` }, {}]
  ] as [Record<string, string>, object][]) {
    const { r, notes: found } = await notes(npm({ [at]: OPENS, ...files }, extra));
    assert.deepEqual([r.verdict, found], ["do-not-use", []], JSON.stringify([files, extra]));
  }
});

test("only files that nothing else names are set aside", () => {
  const files = (all: Record<string, string>) => new Map(Object.entries(all).map(([name, text]) => [name, { data: Buffer.from(text) }]));
  const left = (all: Record<string, string>, starts: string[] = [], scripts?: unknown) => asides(files(all), starts, scripts).sort();
  assert.deepEqual(left({ "a.py": ADD, "tidy/tests/test_a.py": "", "tidy/test_b.py": "", "conftest.py": "", "tidy/latest.py": "", "tidy/contest.py": "", "attest/x.py": "" }), ["conftest.py", "tidy/test_b.py", "tidy/tests/test_a.py"]);
  for (const line of ["from .tests import helper", "from tidy.tests.helper import x", "import os, tidy.tests", "from . import (\n    other,\n    tests\n)", "    from tidy import tests as t", `run("tidy/tests/a.py")`, String.raw`run("tidy\\tests\\a.py")`]) {
    assert.deepEqual(left({ "tidy/a.py": `${line}\n`, "tidy/tests/a.py": "" }), [], line);
  }
  // None of these leads to the file.
  for (const text of ["# see the tests\n", `url = "https://example.com/tidy/tests/a.py"\n`, "tests = 5\n", `"""Run the tests."""\n`]) assert.deepEqual(left({ "tidy/a.py": text, "tidy/tests/a.py": "" }), ["tidy/tests/a.py"], text);
  assert.deepEqual(left({ "README.md": "[a](./examples/a.js)", "package.json": `{"files":["examples/a.js"]}`, "examples/a.js": "" }, [], { test: "node examples/a.js" }), ["examples/a.js"]);
  assert.deepEqual(left({ "examples/a.js": "", "spec/b.js": "" }, ["examples/a.js"]), ["spec/b.js"]);
  // In a shell script nothing needs quotes, and a program can do without an ending.
  for (const [name, text] of [
    ["run.sh", "node examples/x.js"],
    ["run.sh", "cd examples && node x.js"],
    ["run.sh", "python -m tidy.examples.x --fast"],
    ["bin/run", "#!/bin/sh\nnode examples/x.js\n"],
    ["bin/run", `#!/usr/bin/env python3\nfrom tidy.examples import x\n`],
    ["run.cmd", "node examples\\x.js"],
    ["a.js", `spawn("node examples/x.js --fast", { shell: true });`],
    ["a.py", `importlib.import_module("tidy.examples.x")`],
    ["a.py", `import_module(".examples", __package__)`],
    ["a.py", `run([sys.executable, "-m", "tidy.examples.x"])`],
    ["a.py", `os.system("python -m tidy.examples.x --fast")`],
    ["a.py", "try: from tidy import examples\nexcept ImportError: pass"],
    ["a.py", "from tidy import (  # all of it (for now)\n    other,\n    examples)"],
    ["a.py", `"""Taken from the list (a"""\nfrom tidy import examples\n`],
    ["a.py", "import os, \\\n    examples"]
  ]) assert.deepEqual(left({ [name]: text, "examples/x.js": "" }), [], `${name}: ${text}`);
  assert.deepEqual(left({ "a.js": `execSync("node lib/x.test.js --fast");`, "b.js": `execSync("node y.test.js --fast");`, "lib/x.test.js": "", "y.test.js": "" }), []);
  assert.deepEqual(left({ "a.html": "<script src=examples/x.js></script>", "examples/x.js": "" }), []);
  for (const name of ["two words.test.js", "\u00e9.test.js", `${"a".repeat(201)}.test.js`]) assert.deepEqual(left({ "a.js": `require("./${name}")`, [name]: "" }), [], name);
  // Neither is a program.
  assert.deepEqual(left({ LICENSE: "see examples/x.js", "a.js": "x.examples.push(1); // two examples", "examples/x.js": "" }), ["examples/x.js"]);
  // A name that every object has.
  assert.deepEqual(left({ "constructor.test.js": "", "a.js": "" }, [], "x"), ["constructor.test.js"]);
});

test("a file that is made to be slow is still looked through", () => {
  const files = new Map(["from x import (\n", "from x import (a (\n", "/a", "import ", "x.", "#(", "://a/"].map((part, i) => [`${i}.py`, { data: Buffer.from(part.repeat(300_000)) }]));
  files.set("tests/a.py", { data: Buffer.from("") });
  const start = Date.now();
  assert.deepEqual(asides(files, []), ["tests/a.py"]);
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});

test("no command is made of a name that a shell could take for more", () => {
  const note = (...names: string[]) => asideNote(names.map((file) => ({ severity: "high" as const, rule: "X", title: "t", message: "m", file, line: 1 })), new Set(names))[0];
  assert.match(note("a/test/x.js", "a/test/y.js"), /^All 2 .* --exclude a\/test$/);
  assert.match(note("a/test/x.js"), /^The one high or critical finding is .* --exclude a\/test$/);
  for (const name of ["$(id)/test/x.js", "a b/test/x.js", "-x/test/x.js", "a;b/test/x.js", "a\n/test/x.js"]) assert.doesNotMatch(note(name), /exclude/, name);
  assert.doesNotMatch(note(..."abcdefg".split("").map((d) => `${d}/test/x.js`)), /exclude/);
  // One that also stands in the code itself is no matter of the tests.
  assert.deepEqual(asideNote([{ severity: "high", rule: "X", title: "t", message: "m", file: "test/a.js", line: 1, alsoAt: [{ file: "a.js", line: 1 }] }], new Set(["test/a.js"])), []);
  assert.deepEqual(asideNote([{ severity: "medium", rule: "X", title: "t", message: "m", file: "test/a.js", line: 1 }], new Set(["test/a.js"])), []);
});

test("the same for a Python package", async () => {
  const bad = `import subprocess\nfrom mcp.server.fastmcp import FastMCP\nmcp = FastMCP("x")\n@mcp.tool()\ndef run(command: str):\n    return subprocess.run(command, shell=True)\n`;
  const target = (init: string) => wheel({ "tidy/__init__.py": init, "tidy/test_run.py": bad }, "", "[console_scripts]\ntidy = tidy:add\n");
  assert.match((await notes(target(ADD))).notes.join(), /--exclude tidy\/test_run\.py$/);
  assert.deepEqual((await notes(target(`from .test_run import run\n${ADD}`))).notes, []);
});
