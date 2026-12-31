import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { asideNote } from "../src/aside.js";
import { unusedIn } from "../src/folderWorker.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { SuiteOptions } from "../src/types.js";
import { layer, temp, write } from "./helpers.js";

const OPENS = `const { exec } = require("child_process");\nexports.handler = async (request) => exec(request.params.command);\n`;
const project = (files: Record<string, string>) => {
  const dir = temp();
  for (const [name, text] of Object.entries({ "package.json": `{"name":"tidy-mcp-server","main":"index.js"}`, "index.js": "exports.add = (a, b) => a + b;\n", ...files })) write(dir, name, text);
  return dir;
};
const scan = async (target: string, extra: SuiteOptions = {}) => {
  const r = await runSuite({ target, layers: ["code"], ...extra });
  return { r, note: layer(r, "code").notes.filter((n) => n.includes("tests or examples")).join() };
};
const mapOf = (all: Record<string, string>) => new Map(Object.entries(all).map(([name, text]) => [name, { data: Buffer.from(text) }]));
const unused = (all: Record<string, string>) => unusedIn(mapOf(all)).sort();

test("a scan of a project says when severe findings are only in its tests", async () => {
  const files = { "tests/a.js": OPENS, "lib/x.test.js": OPENS, "vitest.config.js": `export default { test: { include: ["tests/**"], dir: "./tests" } };\n`, "jest.config.js": `module.exports = { roots: ["./tests"] };\n` };
  const dir = project(files);
  const { r, note } = await scan(dir);
  assert.match(note, /^All \d+ .* no other code in the project leads to, .* --layers code (?=.*--exclude tests\b)(?=.*--exclude lib\/x\.test\.js\b)/);
  // It only says so.
  assert.equal(r.verdict, "do-not-use");
  const without = await scan(dir, { exclude: ["tests", "lib/x.test.js"] });
  assert.deepEqual([without.r.verdict, without.r.summary.score, without.note], ["ok", 100, ""]);
  const other = await scan(project({ ...files, "lib/run.js": OPENS.replaceAll("request", "req") }));
  assert.match(other.note, /^\d+ of the \d+ /);
});

test("there is no such note when the project uses the file, or cannot be looked through", async () => {
  for (const files of [
    { "index.js": `require("./tests/a.js");\n` },
    { "package.json": `{"name":"tidy-mcp-server","scripts":{"start":"node tests/a.js"}}` },
    { Dockerfile: `FROM node:22\nCMD ["node", "tests/a.js"]\n` },
    { ".mcp.json": `{"mcpServers":{"a":{"command":"node","args":["./tests/a.js"]}}}` },
    { "big.js": " ".repeat(9 * 1024 * 1024) }
  ] as Record<string, string>[]) {
    const { r, note } = await scan(project({ "tests/a.js": OPENS, ...files }));
    assert.deepEqual([r.verdict === "ok", note], [false, ""], Object.keys(files)[0]);
  }
  const linked = project({ "tests/a.js": OPENS });
  fs.symlinkSync(path.join("tests", "a.js"), path.join(linked, "main.js"));
  assert.equal((await scan(linked)).note, "");
  assert.equal((await scan(project({ "lib/run.js": OPENS }))).note, "");
});

test("a path, an import or a command leads to a test", () => {
  const all = { "examples/x.js": "", "tidy/examples/x.py": "" };
  for (const [name, text, uses, manifest] of [
    ["a.js", `import "./examples/x.js";`],
    ["src/a.ts", `import { a } from "../examples/x";`],
    ["a.js", "import(`./examples/${name}.js`);"],
    ["a.js", `require("./examples/" + name);`],
    ["a.js", `require(__dirname + "/examples/" + name);`],
    ["a.js", `require("./examples");`],
    ["a.js", `require(path.join(__dirname, "examples", name));`],
    ["a.js", `require(path.join(\n  __dirname,\n  "examples",\n  "x.js"\n));`],
    ["a.js", `const folder = "examples";`],
    ["a.js", `spawn("node", ["x.js"], { cwd: "examples" });`],
    ["a.js", `spawn("node examples/x.js --fast", { shell: true });`],
    ["a.js", `import.meta.glob("./examples/*.js");`],
    ["a.js", `const a = 1; // see\nrequire("./examples/x.js");`],
    ["a.js", `/* the server */ require("./examples/x.js");`],
    ["a.js", `spawn("node", [".\\\\examples\\\\x.js"]);`],
    ["a.html", "<script src=examples/x.js></script>"],
    ["list.json", `["./examples/x.js"]`],
    ["run.sh", "node examples/x.js"],
    ["run.sh", "pytest tests; node examples/x.js"],
    ["run.sh", "cd examples && node x.js"],
    ["run.cmd", "node examples\\x.js"],
    ["bin/run", "#!/bin/sh\nexec node examples/x.js\n"],
    ["Makefile", "run:\n\tnode examples/x.js\n"],
    ["Procfile", "web: node examples/x.js"],
    ["docker-compose.yml", "command: node examples/x.js"],
    ["action.yml", "runs:\n  main: examples/x.js"],
    ["packages/a/package.json", `{"bin":{"a":"../../examples/x.js"}}`],
    ["package.json", `{"main":"examples/x.js"}`],
    ["package.json", `{"exports":{".":{"import":"./examples/x.js"}}}`],
    ["package.json", `{"scripts":{"postinstall":"node examples/x"}}`],
    ["package.json", `{"scripts":{"start:prod":"node examples/x.js"}}`],
    ["package.json", `{"main":"examples/x.js",}`],
    // One script starts another.
    ["package.json", `{"scripts":{"start":"npm run go","go":"node examples/x.js"}}`],
    ["package.json", `{"scripts":{"start":"run-p go:*","go:a":"node examples/x.js"}}`],
    ["package.json", `{"scripts":{"start":"yarn go","go":"tsc","postgo":"node examples/x.js"}}`],
    ["package.json", `{"scripts":{"start":"npm run test:server","test:server":"node examples/x.js"}}`],
    ["package.json", `{"scripts":{"start":"npm run demo","demo":"node examples/x.js"}}`],
    // The name of a test runner is only one word of the command.
    ["package.json", `{"scripts":{"start":"node examples/x.js --jest"}}`],
    ["package.json", `{"scripts":{"start":"NODE_ENV=test node --no-warnings examples/x.js --test"}}`],
    ["Dockerfile", `CMD ["node", "examples/x.js", "--coverage"]`],
    ["Dockerfile", `RUN pytest tests | tee log && node examples/x.js`],
    ["Makefile", "tap:\n\t@node examples/x.js tap\n"],
    ["a.js", `exec("node examples/x.js --jest");`],
    ["a.js", `exec("node --mocha examples/x.js");`],
    // Code can follow after a comment.
    ["a.js", `/*\n * The server.\n */ require("./examples/x.js");`],
    ["a.js", `const a = 2\n* require("./examples/x.js");`],
    ["a.js", `class A {\n  *all() { yield require("./examples/x.js"); }\n}`],
    ["a.js", `/* a */ /* b */ require("./examples/x.js"); // c`],
    ["a.js", `const all = \`\n/*\`;\nrequire("./examples/x.js");`],
    ["a.py", `SQL = """\nselect 1\n"""\nfrom tidy.examples import x\nHELP = """\nnone\n"""\n`, "tidy/examples/x.py"],
    ["a.py", `run(\n"""python tidy/examples/x.py""", shell=True)`, "tidy/examples/x.py"],
    [".codex/config.toml", `[mcp_servers.a]\ncommand="node"\nargs=["examples/x.js"]\n`],
    [".codex/config.toml", `[mcp_servers.a]\ncommand = "node"\nargs = [\n  "x.js"\n]\ncwd = "examples"\n`],
    ["config.yaml", `extensions:\n  a:\n    cmd: node\n    args:\n      - examples/x.js\n`],
    ["tidy.service", "ExecStart=/usr/bin/node /opt/tidy/examples/x.js"],
    // What is copied can be started under another name.
    ["Dockerfile", `COPY examples /app\nCMD ["node", "/app/x.js"]`],
    ["Dockerfile", `COPY --chown=node package.json ./examples/ /app/`],
    ["Dockerfile", `COPY ["examples", "/app"]`],
    ["Dockerfile", `COPY . /app\nWORKDIR /app/examples\nCMD ["node", "x.js"]`],
    ["Dockerfile", `COPY . /app\nCMD ["node", "/app/examples/x.js"]`],
    ["docker/Dockerfile", `CMD ["npm", "run", "go"]`, "", `{"scripts":{"go":"node examples/x.js"}}`],
    ["Dockerfile", `CMD ["npm", "run", "test:server"]`, "", `{"scripts":{"test:server":"node examples/x.js"}}`],
    ["run.sh", "npm run go", "", `{"scripts":{"go":"node examples/x.js"}}`],
    ["a.js", `execSync("npm run go");`, "", `{"scripts":{"go":"node examples/x.js"}}`],
    ["a.js", `spawn("npm", ["run", "go"]);`, "", `{"scripts":{"go":"node examples/x.js"}}`],
    ["run.sh", "node \\\n  examples/x.js"],
    ["run.sh", "cp -r examples /srv/app"],
    [".mcp.json", `{"mcpServers":{"a":{"command":"node","args":["/home/me/tidy/examples/x.js"]}}}`],
    ["setup.py", `setup(entry_points={"console_scripts": ["tidy = tidy.examples.x:main"]})`, "tidy/examples/x.py"],
    ["setup.cfg", "[options.entry_points]\nconsole_scripts =\n    tidy = tidy.examples.x:main\n", "tidy/examples/x.py"],
    ["run.sh", "uvicorn tidy.examples.x:app --port 80", "tidy/examples/x.py"],
    ["a.js", `stream.tap(() => require("./examples/x.js"));`],
    ["a.py", "from tidy.examples import x", "tidy/examples/x.py"],
    ["a.py", "from tidy.examples.x import main", "tidy/examples/x.py"],
    ["a.py", "from tidy import (\n    other,\n    examples)", "tidy/examples/x.py"],
    ["tidy/a.py", "from .examples import x", "tidy/examples/x.py"],
    ["tidy/a.py", "from . import examples", "tidy/examples/x.py"],
    ["a.py", "import os, tidy.examples.x", "tidy/examples/x.py"],
    ["a.py", `importlib.import_module("tidy.examples.x")`, "tidy/examples/x.py"],
    ["tidy/a.py", `import_module(".examples", __package__)`, "tidy/examples/x.py"],
    ["a.py", `run([sys.executable, "-m", "tidy.examples.x"])`, "tidy/examples/x.py"],
    ["a.py", `open(Path(ROOT) / "tidy" / "examples" / name)`, "tidy/examples/x.py"],
    ["run.sh", "python -m tidy.examples.x --fast", "tidy/examples/x.py"],
    ["pyproject.toml", `[project.scripts]\ntidy = "tidy.examples.x:main"\n`, "tidy/examples/x.py"]
  ]) assert.ok(!unused({ ...all, ...(manifest === undefined ? {} : { "package.json": manifest }), [name]: text }).includes(uses || "examples/x.js"), `${name}: ${text}`);
});

test("what only mentions a test does not lead to it", () => {
  const all = { "tests/x.js": "", "tests/test_x.py": "" };
  for (const [name, text, manifest = "{}"] of [
    ["jest.config.js", `module.exports = { roots: ["<rootDir>/tests"] };`],
    ["playwright.config.ts", `import { a } from "./tests/x";`],
    [".github/workflows/ci.yml", "run: node tests/x.js"],
    ["README.md", "Run `node tests/x.js`."],
    ["package.json", `{"files":["tests/x.js"],"scripts":{"test":"node tests/x.js","test:one":"node tests/x.js","lint":"eslint tests"}}`],
    ["run.sh", "exec uv run pytest tests/ci \"$@\""],
    ["package.json", `{"scripts":{"prepublishOnly":"npm test && npm run build","build":"tsc","test":"node tests/x.js"}}`],
    ["package.json", `{"scripts":{"build":"pnpm --filter ./packages/* run make","examples":"node tests/x.js"}}`],
    ["package.json", `{"scripts":{"build":"cross-env CI=1 npx --yes jest tests/x.js"}}`],
    ["Dockerfile", "RUN npm test\nRUN uv run pytest tests/test_x.py\nRUN python -m pytest tests/test_x.py\n", `{"scripts":{"test":"node tests/x.js"}}`],
    ["Dockerfile.test", "COPY tests /app"],
    ["run.sh", "# node tests/x.js\nnode --test tests/x.js\nnode node_modules/jest/bin/jest.js tests/x.js\ngo test ./tests/x\n"],
    ["Makefile", "check:\n\t@pytest tests/test_x.py\n"],
    ["a.js", `exec("npx jest tests/x.js");`],
    ["loq.toml", `[[rules]]\npath = "tests/test_x.py"\n`],
    ["mkdocs.yml", "nav:\n  - tests/x.js\nscript: a\n"],
    ["schema.json", `{"path":"a","anyOf":["tests"]}`],
    ["a.js", `/*\n  node tests/x.js\n*/\n`],
    ["scripts/run-tests.mjs", `spawn("node", ["tests/x.js"]);`],
    ["pyproject.toml", `[tool.pytest.ini_options]\ntestpaths = ["tests"]\n`],
    ["a.js", "// See ./tests/x.js for more.\n"],
    ["a.js", "/**\n * See `tests/x.js`.\n */\n"],
    ["a.js", `const exclude = ["**/tests/**", "tests/**"];`],
    ["a.js", `if (file.includes("/tests/")) skip();`],
    ["a.js", `if (part === "tests") skip();`],
    ["a.js", `const known = new Set(["src", "tests"]);`],
    ["a.js", `fetch("https://example.com/tests/x.js");`],
    ["a.js", `run("the commands/tests of it");`],
    ["a.py", "# see tests/test_x.py\n"],
    ["a.py", `def a():\n    """Tried in tests/test_x.py."""\n`],
    ["a.py", "tests = 5\n"],
    ["node.js", `require("./x.js");`],
    ["LICENSE", "see tests/x.js"]
  ]) assert.deepEqual(unused({ ...all, "package.json": manifest, [name]: text }), ["tests/test_x.py", "tests/x.js"], `${name}: ${text}`);
});

test("only what is led to counts as used, and what that loads in turn", () => {
  assert.deepEqual(unused({ "a.js": `require("./tests/start.js");`, "tests/start.js": `require("./helper"); require("../examples/b.js");`, "tests/helper.js": "", "examples/b.js": "", "examples/c.js": "", "tests/other.js": `require("./start.js");` }), ["examples/c.js", "tests/other.js"]);
  // A script for the tests is read once something runs it.
  const script = { "scripts/run-demo.js": `require("../examples/a.js");`, "examples/a.js": "" };
  assert.deepEqual(unused(script), ["examples/a.js"]);
  assert.deepEqual(unused({ ...script, "package.json": `{"scripts":{"start":"node scripts/run-demo.js"}}` }), []);
  // Nor does the setup of a test runner count when a file leads to it.
  assert.deepEqual(unused({ "test-setup.js": `require("./.vscode-test.mjs");`, ".vscode-test.mjs": `export default { files: "src/test/x.js" };`, "src/test/x.js": "" }), ["src/test/x.js"]);
  // Each package of a project has tests of its own.
  assert.deepEqual(unused({ "a/index.js": `require("./tests");`, "a/tests/index.js": "", "b/tests/index.js": "" }), ["b/tests/index.js"]);
  // A name with a space or an accent is cut short in the code, and found all the same.
  assert.deepEqual(unused({ "a.js": `require("./tests/two words.js"); require("./tests/caf\u00e9.js");`, "tests/two words.js": "", "tests/caf\u00e9.js": "" }), []);
  assert.deepEqual(unused({ "a.go": "package a", "a_test.go": "package a" }), ["a_test.go"]);
});

test("the options leave out no file that is used, and stay few", () => {
  const note = (unusedFiles: string[], used: string[] = []) => asideNote(unusedFiles.map((file) => ({ severity: "high" as const, rule: "X", title: "t", message: "m", file, line: 1 })), new Set(unusedFiles), used)[0];
  const many = "abcdefgh".split("").map((d) => `${d}/tests/x.js`);
  assert.match(note(many), /--layers code --exclude tests$/);
  assert.match(note("abcdefgh".split("").map((d) => `${d}/${d}.test.ts`)), /--exclude "\*\.test\.ts"$/);
  assert.match(note("abcdefgh".split("").map((d) => `${d}/test_${d}.py`)), /--exclude "test_\*\.py"$/);
  // With a folder of that name in use, only its own path is safe to name.
  assert.match(note(["a/tests/x.js", "a/tests/y.js"], ["b/tests/z.js"]), /--exclude a\/tests$/);
  assert.match(note(["a/tests/x.js"], ["a/tests/y.js"]), /--exclude a\/tests\/x\.js$/);
  assert.doesNotMatch(note(many, ["z/tests/y.js"]), /exclude/);
  assert.doesNotMatch(note(["tests/x.js"], ["b/tests/z.js", "tests/x.js/y.js"]), /exclude/);
  for (const name of ["$(id)/x.test.js", "a b/x.test.js"]) assert.doesNotMatch(note([name], ["b/y.test.js"]), /exclude/, name);
});

test("files that are made to be slow do not hold up the note for long", () => {
  const files = mapOf({ "tests/a.py": "" });
  ["from x import (\n", "/a", "a/", "import ", "tests", "\"tests\", ", "join(\"tests\" / ", "'''", "/*", "* ", "-m a.", "://a/", "\"\"\"\n", "= \"tests\"", "cd ", "path(\"tests\",", "npm run ", "\\\n", "COPY ", "command: "].forEach((part, i) => {
    for (const end of ["py", "js", "sh"]) files.set(`${i}.${end}`, { data: Buffer.from(part.repeat(200_000)) });
  });
  const start = Date.now();
  unusedIn(files);
  assert.ok(Date.now() - start < 20_000, `${Date.now() - start} ms`);
});

test("a key in the code is in no report, and a configuration too large to read leaves the answer open", async () => {
  // Put together here, so that no scanner takes this file for one with a key in it.
  const key = ["sk", "ant", "api03", "aB3dE5fG7hJ9kL2mN4pQ6rS8tU".repeat(4).slice(0, 93) + "AA"].join("-");
  const dir = project({ "lib/a.mjs": `export const key = "${key}";\n`, "lib/a.cjs": `exports.key = "${key}";\nexports.all = ["${key}", "${key}"];\n` });
  const { r } = await scan(dir, { showCode: true });
  const found = layer(r, "code").findings;
  assert.ok(found.length > 1 && found.every((f) => f.snippet !== undefined));
  for (const text of [formatJson(r), formatText(r), formatSarif(r)]) assert.ok(!text.includes(key.slice(13, 20)) && !text.includes(key.slice(-7)));

  const servers = (pad: string) => JSON.stringify({ mcpServers: { a: { command: "node", args: ["index.js"], env: { PAD: pad } } } });
  assert.equal((await runSuite({ target: project({ ".mcp.json": servers("x") }) })).verdict, "ok");
  const large = await runSuite({ target: project({ ".mcp.json": servers("x".repeat(2_200_000)) }) });
  assert.deepEqual([large.verdict, large.summary.score, layer(large, "config").status], ["incomplete", null, "ungraded"]);
});
