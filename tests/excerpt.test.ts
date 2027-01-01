import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { excerpt, withoutLogins } from "../src/excerpt.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { SuiteOptions } from "../src/types.js";
import { cli, code, config, fakeTools, finding, layer, run, supply, temp, tgz, write } from "./helpers.js";

// Put together here, so that no scanner takes this file for a leak.
const KEY = ["sk", "proj", "abcdefghij1234567890ABCDEFGHIJ"].join("-");
const PASSWORD = "hunter2-" + "horse";

test("credentials in a line are masked, whatever way they are written", () => {
  const MIXED = "Zq8xLm2Pw9Rt";
  const LONE = "correcthorse" + "battery";
  const hidden = [KEY.slice(0, 14), "hunter2", "horse", "Zq8xLm", "IOSFODNN7", "wJalrXUtn", "a1B2c3D4", "hbGciOiJ", "zdWIiOi", "abcDef", "it's", "long", "defghijk", "abcdefghijkl", "T0AAAAAAA", "MIIEv"];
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
    `aws("${"wJalrXUtnFEMI/K7MDENG"}/bPxRfiCYEXAMPLEKEY")`,
    `token = "ghp_${"a1B2c3D4e5F6g7H8i9J0"}k1L2m3N4o5P6"`,
    `jwt.verify("eyJ${"hbGciOiJIUzI1NiJ9"}.eyJ${"zdWIiOiIxMjM0NTY3ODkwIn0"}.abc")`,
    // Short or odd names, and no name at all.
    `const pwd = "abcDefgh1!"`,
    `const KEY = "${MIXED}"`,
    `login("admin", "${MIXED}")`,
    `const password: string = "${LONE}";`,
    `pass := "${LONE}"`,
    `setPassword("${LONE}")`,
    `const secret = process.env.SECRET || "${LONE}";`,
    `os.environ.get("API_TOKEN", "${LONE}")`,
    `spawn("tool", ["--token", "${LONE}"])`,
    `if (password === "${LONE}") open();`,
    `cookie: 'session=${LONE}'`,
    `"password: ${LONE}$${LONE}"`,
    `connect("amqp://user:${LONE}$1@host")`,
    `headers: { "X-Api-Key": "${LONE}" }`,
    `auth: ["admin", "${LONE}"]`,
    `const secret = "a" + "${LONE}";`,
    `<add key="ApiSecret" value="${LONE}" />`,
    `password = '''${LONE}'''`,
    `if (req.query.pw !== "${LONE}") return;`,
    `mnemonic = "${LONE} winner ${LONE}"`,
    // Other quotes inside, escaped or not, and a string inside a string.
    `"password": "it's-a-long-secret"`,
    `password = "abc\\"defghijk"`,
    `body = "{\\"password\\":\\"${LONE}\\"}"`,
    // On a command line and in settings.
    `login --password ${PASSWORD}`,
    `run("cli --token ${MIXED} --all")`,
    `curl -u admin:${MIXED} https://example.com`,
    `curl -H "Authorization: token ${MIXED}"`,
    `curl -H 'Cookie: a=${LONE}; b=1'`,
    `mysql -h db -pS3cret${LONE}`,
    `sshpass -p ${LONE} ssh me@host`,
    `redis-cli -h db -a ${LONE}`,
    `ENV API_KEY ${LONE}`,
    `DB_PASS=${LONE}`,
    `password: ${LONE}`,
    // In an address.
    `get("https://example.com/a?key=${MIXED}")`,
    `get("https://example.com/a?x=1&sig=${LONE}")`,
    `get("https://example.com/a?access_token=abcdefghijkl")`,
    `connect("redis://${LONE}@host:6379")`,
    `post("https://hooks.slack.com/services/${"T0AAAAAAA"}/B0AAAAAAA/xxxxxxxx")`,
    `post("https://discord.com/api/webhooks/123/${LONE}")`,
    `key = "-----BEGIN PRIVATE KEY-----\\n${"MIIEv"}QIBADANBg"`,
    // Cut off at the start.
    `…${LONE}", port)`
  ]) {
    const shown = excerpt(line);
    assert.match(shown, /\*\*\*/, line);
    for (const secret of hidden) assert.ok(!shown.includes(secret), `${line} -> ${shown}`);
  }
  assert.equal(excerpt(`const password = "${PASSWORD}"; run(password);`), `const password = "***"; run(password);`);
});

test("code without credentials stays readable", () => {
  for (const line of [
    "const output = execSync(`git log ${args.branch}`).toString();",
    'const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);',
    "const token = process.env.GITHUB_TOKEN;",
    "const token = req.headers.authorization2.split(' ')[1];",
    "headers: { Authorization: `Bearer ${token}` }",
    "headers = {'Authorization': f'Bearer {token}'}",
    'curl -H "Authorization: Bearer ${TOKEN}"',
    "const url = `https://${user}:${password}@${host}/`;",
    "apiKey: config.keys[0], secret = getSecret(1234567)",
    "def connect(password=None, token: str = None):",
    '{ key: "name", author: "someone" }',
    "return fs.readFileSync(path.join(root, 'node_modules/@scope/some-long-package-name/index.js'), 'utf8');",
    '"args": ["src/server.js", "--host", "0.0.0.0"],',
    'fetch("https://registry.npmjs.org/some-package/latest")',
    "git clone git@github.com:someone/something.git ssh://git@github.com/x",
    "await execAsync(command);",
    "(0, node_child_process_1.execSync)(commandToCheck);",
    "docker run -p 8080:8080 image",
    "subprocess.Popen(cmd, shell=True)"
  ]) assert.equal(excerpt(line), line);
  assert.equal(excerpt("  a(\n\t b )  "), "a( b )");
  assert.equal(excerpt("x ".repeat(5e5)).length, 240);
  // Lines made to slow the search down.
  const start = Date.now();
  for (const part of ["password ", "token[", "-", "key=", "a:", "\\", "\"'`", "mysql ", "://a", "?key"]) excerpt(part.repeat(1e5));
  assert.ok(Date.now() - start < 2000);
});

test("code from this computer is only shown when asked for, and code of a published package always", async () => {
  const reports = { code: code(50, [finding("high", { snippet: "execSync(cmd)" })]), supply: supply(100), config: config(100) };
  const file = path.join(temp(), "a.tgz");
  write(path.dirname(file), "a.tgz", "");
  for (const [options, expected] of [
    [{}, false],
    [{ showCode: false }, false],
    [{ target: file }, false],
    [{ showCode: true }, true],
    [{ target: file, showCode: true }, true],
    [{ target: "npm:some-mcp" }, true]
  ] as [SuiteOptions, boolean][]) {
    const r = await run(reports, options);
    for (const out of [formatText(r), formatJson(r), formatSarif(r)]) assert.equal(out.includes("execSync(cmd)"), expected, JSON.stringify(options));
  }
  const [folder, tools] = [temp(), fakeTools(reports)];
  const shows = (...args: string[]) => spawnSync(process.execPath, [cli, folder, "--tools-dir", tools, ...args], { encoding: "utf8" }).stdout.includes("execSync(cmd)");
  assert.deepEqual([shows(), shows("--show-code")], [false, true]);
});

test("text made to be slow is masked in time", () => {
  const parts = ["/", "\\", "@", ":", "?", "#", "&", "=", "-", "a", "{", "$", "https:", "https:/", "://a:", "a:b@", "git+", "github:", "?key", "?token=", "?a=Aa1", "${A}", "***", "eyJ", "eyJ-", "eyJaaaaaaaaaaa.", "sk-", "sk-a", "ghp_", "glpat-", "xoxb-", "Bearer ", "hooks.slack.com/", "hooks.slack.com/a/", "/webhooks/1/", "/bot12345:"];
  for (const mask of [withoutLogins, excerpt]) {
    for (const [start, part] of ["", "https://a:"].flatMap((s) => parts.map((p) => [s, p]))) {
      const text = start + part.repeat(4e5 / part.length);
      const from = Date.now();
      mask(text);
      assert.ok(Date.now() - from < 2000, `${mask.name} ${start} ${part}`);
    }
  }
  // It still masks what comes behind.
  assert.equal(withoutLogins(`https:${"/".repeat(4e5)}a:secret@x.example`), `https:${"/".repeat(4e5)}***@x.example`);
});

test("a report shows the line of code once, and never what hides in it", async () => {
  const hostile = 'exec("\u001b[2J\u202e" + `${a}`)\n::error::x';
  const twice = [finding("critical", { snippet: "execSync(cmd)" }), finding("high", { ruleId: "TAINT-001", snippet: "execSync(cmd)" }), finding("low", { line: 9, snippet: hostile }), finding("low", { line: 10, snippet: "" })];
  const r = await run({ code: code(50, twice), supply: supply(90, [finding("x", { level: "medium", file: "b.js", snippet: `send("${KEY}")` })]), config: config(100) }, { showCode: true });
  const text = formatText(r);
  assert.equal(text.match(/^ {6}> execSync\(cmd\)$/gm)?.length, 1);
  assert.match(text, /^ {6}> exec\("\\u\{1b\}\[2J\\u\{202e\}" \+ `\$\{a\}`\) ::error::x$/m);
  assert.match(text, /^ {6}> send\("\*\*\*"\)$/m);
  assert.deepEqual(layer(r, "code").findings.map((f) => f.snippet !== undefined), [true, true, true, false]);
  for (const out of [text, formatJson(r), formatSarif(r)]) assert.ok(!out.includes(KEY) && !/[\u001b\u202e]/.test(out));
});

test("the line comes from whichever layer has it when several report one place", async () => {
  const shared = { severity: "critical", ruleId: "CA-002", title: "t", evidence: "e", why: "w", file: "a.js", line: 3 };
  const r = await run({ code: code(90, [finding("medium", { snippet: "listen(0)" })]), supply: supply(100), config: config(50, { findings: [shared] }) }, { showCode: true });
  assert.match(formatText(r), /CA-002 t {2}a\.js:3\n {6}e: w\n {6}> listen\(0\)\n {6}Same line, source code/);
});

test("the real scanners name the line, in a folder and in a package", async () => {
  const line = 'exports.handler = (args) => execSync("git checkout " + args.branch);';
  const files = { "package.json": `{"name":"tidy-mcp-server","main":"dist/index.js"}`, "dist/index.js": `const { execSync } = require("child_process");\n${line}\nconst apiKey = "${KEY}";\n` };
  const folder = path.join(temp(), "server");
  for (const [name, text] of Object.entries(files)) write(folder, name.replace("dist/", "src/"), text);
  for (const target of [folder, tgz(files)]) {
    const r = await runSuite({ target, layers: ["code"], showCode: true });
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
