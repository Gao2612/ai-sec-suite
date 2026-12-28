import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { excerpt } from "../src/excerpt.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import { code, config, finding, layer, run, supply, temp, tgz, write } from "./helpers.js";

// Put together here, so that no scanner takes this file for a leak.
const KEY = ["sk", "proj", "abcdefghij1234567890ABCDEFGHIJ"].join("-");
const PASSWORD = "hunter2-" + "horse";

test("credentials in a line are masked, whatever way they are written", () => {
  for (const line of [
    `const key = "${KEY}";`,
    `fetch(url, { headers: { Authorization: "Bearer ${KEY}" } })`,
    `headers = {'Authorization': f'Bearer ${KEY}'}`,
    `curl -H "Authorization: Basic ${KEY}" https://example.com`,
    `const OPENAI_API_KEY = "${KEY.slice(0, 14)}`,
    `OPENAI_API_KEY=${KEY}`,
    `const password = "${PASSWORD}";`,
    `{"dbPassword": "${PASSWORD}"}`,
    `config["client_secret"] = '${PASSWORD}'`,
    `DB_PASSWORD=${PASSWORD}`,
    `password: ${PASSWORD}`,
    `psql("postgres://admin:${PASSWORD}@db.example/app")`,
    `aws("AKIA${"IOSFODNN7EXAMPLE"}", "${"wJalrXUtnFEMIK7MDENG"}bPxRfiCYEXAMPLEKEY")`,
    `token = "ghp_${"a1B2c3D4e5F6g7H8i9J0"}k1L2m3N4o5P6"`,
    `jwt.verify("eyJ${"hbGciOiJIUzI1NiJ9"}.eyJ${"zdWIiOiIxMjM0NTY3ODkwIn0"}.abc")`
  ]) {
    const shown = excerpt(line);
    assert.match(shown, /\*\*\*/, line);
    for (const secret of [KEY.slice(0, 14), PASSWORD, "IOSFODNN7", "wJalrXUtn", "a1B2c3D4", "hbGciOiJ", "zdWIiOi"]) assert.ok(!shown.includes(secret), `${line} -> ${shown}`);
  }
  assert.equal(excerpt(`const password = "${PASSWORD}"; run(password);`), `const password = "***"; run(password);`);
});

test("code without credentials stays as it is", () => {
  for (const line of [
    "const output = execSync(`git log ${args.branch}`).toString();",
    'const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);',
    "const token = process.env.GITHUB_TOKEN;",
    "const token = req.headers.authorization2.split(' ')[1];",
    "apiKey: config.keys[0], secret = getSecret(1234567)",
    "return fs.readFileSync(path.join(root, 'node_modules/@scope/some-long-package-name/index.js'), 'utf8');",
    '"args": ["src/server.js", "--host", "0.0.0.0"],',
    'fetch("https://registry.npmjs.org/some-package/latest")',
    "await execAsync(command);",
    "(0, node_child_process_1.execSync)(commandToCheck);",
    "subprocess.Popen(cmd, shell=True)"
  ]) assert.equal(excerpt(line), line);
  assert.equal(excerpt("  a(\n\t b )  "), "a( b )");
  assert.equal(excerpt("x".repeat(1e6)).length, 240);
});

test("a report shows the line of code once, and never what hides in it", async () => {
  const hostile = 'exec("\u001b[2J\u202e" + `${a}`)\n::error::x';
  const twice = [finding("critical", { snippet: "execSync(cmd)" }), finding("high", { ruleId: "TAINT-001", snippet: "execSync(cmd)" }), finding("low", { line: 9, snippet: hostile }), finding("low", { line: 10, snippet: "" })];
  const r = await run({ code: code(50, twice), supply: supply(90, [finding("x", { level: "medium", file: "b.js", snippet: `send("${KEY}")` })]), config: config(100) });
  const text = formatText(r);
  assert.equal(text.match(/^ {6}> execSync\(cmd\)$/gm)?.length, 1);
  assert.match(text, /^ {6}> exec\("\\u\{1b\}\[2J\\u\{202e\}" \+ `\$\{a\}`\) ::error::x$/m);
  assert.match(text, /^ {6}> send\("sk-\*\*\*"\)$/m);
  assert.deepEqual(layer(r, "code").findings.map((f) => f.snippet !== undefined), [true, true, true, false]);
  for (const out of [text, formatJson(r), formatSarif(r)]) assert.ok(!out.includes(KEY) && !/[\u001b\u202e]/.test(out));
});

test("the line comes from whichever layer has it when several report one place", async () => {
  const shared = { severity: "critical", ruleId: "CA-002", title: "t", evidence: "e", why: "w", file: "a.js", line: 3 };
  const r = await run({ code: code(90, [finding("medium", { snippet: "listen(0)" })]), supply: supply(100), config: config(50, { findings: [shared] }) });
  assert.match(formatText(r), /CA-002 t {2}a\.js:3\n {6}e: w\n {6}> listen\(0\)\n {6}Same line, source code/);
});

test("the real scanners name the line, in a folder and in a package", async () => {
  const line = 'exports.handler = (args) => execSync("git checkout " + args.branch);';
  const files = { "package.json": `{"name":"tidy-mcp-server","main":"dist/index.js"}`, "dist/index.js": `const { execSync } = require("child_process");\n${line}\nconst apiKey = "${KEY}";\n` };
  const folder = path.join(temp(), "server");
  for (const [name, text] of Object.entries(files)) write(folder, name.replace("dist/", "src/"), text);
  for (const target of [folder, tgz(files)]) {
    const r = await runSuite({ target, layers: ["code"] });
    assert.ok(formatText(r).includes(`      > ${line}`), formatText(r));
    assert.ok(layer(r, "code").findings.some((f) => f.snippet === 'const apiKey = "***";'));
    const sarif = JSON.parse(formatSarif(r, { cwd: folder })) as { runs: { results: { message: { text: string }; locations: { physicalLocation: { region?: { snippet?: { text: string } } } }[] }[] }[] };
    const [first] = sarif.runs[0].results;
    // The location of a packed file is the package, which has no such line.
    if (target === folder) assert.equal(first.locations[0].physicalLocation.region?.snippet?.text, line);
    else assert.ok(first.message.text.endsWith(` Code: ${line}`));
    assert.ok(!JSON.stringify(sarif).includes(KEY));
  }
});
