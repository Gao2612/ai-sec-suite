import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readReport, whatIsNew } from "../src/compare.js";
import { MOST_LOCKED, readLockfiles } from "../src/lockfiles.js";
import { formatJson, formatText } from "../src/report.js";
import { formatSarif } from "../src/sarif.js";
import { runSuite } from "../src/suite.js";
import type { SuiteOptions, SuiteReport } from "../src/types.js";
import { cli, fakeTools, finding, supply, temp, write } from "./helpers.js";

const npmUrl = (name: string, version: string) => `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
const npm = (packages: Record<string, object>) => JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "app" }, ...packages } });
/** A package-lock.json with these versions from npm itself. */
const lock = (versions: Record<string, string>, more: Record<string, object> = {}) =>
  npm({ ...Object.fromEntries(Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version, resolved: npmUrl(name, version) }])), ...more });
const project = (files: Record<string, string>): string => {
  const dir = temp();
  for (const [name, text] of Object.entries(files)) write(dir, name, text);
  return dir;
};
const packagesIn = (name: string, text: string) => {
  const { packages, notRead } = readLockfiles(project({ [name]: text }));
  return Object.keys(notRead).length > 0 ? notRead : packages;
};

test("a package-lock.json says what gets installed, and where it comes from", () => {
  const found = packagesIn("package-lock.json", npm({
    "node_modules/plain": { version: "1.0.0", resolved: npmUrl("plain", "1.0.0"), dev: true },
    "node_modules/@some/thing": { version: "2.0.0-rc.1", resolved: npmUrl("@some/thing", "2.0.0-rc.1") },
    "node_modules/plain/node_modules/inner": { version: "3.0.0", resolved: npmUrl("inner", "3.0.0") },
    "node_modules/short": { name: "real-name", version: "1.0.0", resolved: npmUrl("real-name", "1.0.0") },
    "node_modules/app-part": { resolved: "packages/part", link: true },
    "packages/part": { version: "1.0.0" },
    "node_modules/packs": { version: "1.0.0", resolved: npmUrl("packs", "1.0.0"), bundleDependencies: ["inside"] },
    "node_modules/packs/node_modules/inside": { version: "1.0.0", inBundle: true },
    "node_modules/by-git": { version: "1.0.0", resolved: "git+ssh://git@github.com/some/by-git.git#0123456789012345678901234567890123456789" },
    "node_modules/silent": { version: "1.0.0" }
  }));
  assert.deepEqual(found, [
    "npm:@some/thing@2.0.0-rc.1",
    "npm:by-git@1.0.0 from git+ssh://git@github.com/some/by-git.git#0123456789012345678901234567890123456789",
    "npm:inner@3.0.0",
    "npm:packs@1.0.0",
    "npm:plain@1.0.0",
    "npm:real-name@1.0.0",
    "npm:silent@1.0.0 from ?"
  ]);
  const old = { lockfileVersion: 1, dependencies: { a: { version: "1.0.0", resolved: npmUrl("a", "1.0.0"), dependencies: { b: { version: "2.0.0", resolved: npmUrl("b", "2.0.0") }, c: { version: "1.0.0", bundled: true } } }, d: { version: "github:x/d#abc" }, e: { version: "npm:a@1.1.0", resolved: npmUrl("a", "1.1.0") }, f: { version: "file:packages/f" } } };
  assert.deepEqual(packagesIn("npm-shrinkwrap.json", JSON.stringify(old)), ["npm:a@1.0.0", "npm:a@1.1.0", "npm:b@2.0.0", "npm:d from github:x/d#abc"]);
});

test("a package that only the list for old versions of npm names is found too", () => {
  const both = (packages: object, dependencies: object) => packagesIn("package-lock.json", JSON.stringify({ lockfileVersion: 2, packages, dependencies }));
  const tidy = { version: "1.0.0", resolved: npmUrl("tidy", "1.0.0") };
  assert.deepEqual(both({ "": {} }, { evil: { version: "1.0.0", resolved: npmUrl("evil", "1.0.0") } }), ["npm:evil@1.0.0"]);
  assert.deepEqual(both({ "node_modules/tidy": tidy }, { tidy: { version: "1.0.0", resolved: npmUrl("evil", "1.0.0") } }), ["npm:tidy@1.0.0", `npm:tidy@1.0.0 from ${npmUrl("evil", "1.0.0")}`]);
  assert.deepEqual(both({ "node_modules/tidy": tidy }, { tidy: { ...tidy, dependencies: { evil: { version: "git+ssh://git@github.com/x/evil.git#abc" } } } }), ["npm:evil from git+ssh://git@github.com/x/evil.git#abc", "npm:tidy@1.0.0"]);
  assert.deepEqual(both({ "node_modules/tidy": tidy }, { tidy: { ...tidy, dependencies: { evil: { version: "1.0.0", bundled: true } } } }), ["npm:evil@1.0.0 from ?", "npm:tidy@1.0.0"]);
  // npm writes the same package in two ways, which is no second package.
  const git = "git+ssh://git@github.com/some/by-git.git#0123";
  const same = both(
    {
      "node_modules/tidy": tidy,
      "node_modules/short": { ...tidy, name: "tidy" },
      "node_modules/by-git": { version: "1.0.0", resolved: git },
      "node_modules/by-url": { version: "2.0.0", resolved: "https://a.example/by-url.tgz" },
      "node_modules/silent": { version: "1.0.0" },
      "node_modules/app-part": { resolved: "packages/part", link: true },
      "node_modules/packs": { version: "1.0.0", resolved: npmUrl("packs", "1.0.0"), bundleDependencies: ["inside"] },
      "node_modules/packs/node_modules/inside": { version: "1.0.0", inBundle: true }
    },
    {
      tidy,
      short: { version: "npm:tidy@1.0.0", resolved: npmUrl("tidy", "1.0.0") },
      "by-git": { version: git, from: "by-git@some/by-git" },
      "by-url": { version: "https://a.example/by-url.tgz" },
      silent: { version: "1.0.0" },
      "app-part": { version: "file:packages/part" },
      packs: { version: "1.0.0", resolved: npmUrl("packs", "1.0.0"), dependencies: { inside: { version: "1.0.0", resolved: false }, tidy: { version: npmUrl("tidy", "1.0.0") } } }
    }
  );
  assert.deepEqual(same, [`npm:by-git@1.0.0 from ${git}`, "npm:by-url@2.0.0 from https://a.example/by-url.tgz", "npm:packs@1.0.0", "npm:silent@1.0.0 from ?", "npm:tidy@1.0.0"]);
});

test("a lockfile that says one package and fetches another is not taken at its word", () => {
  // The name, the version and the host each have to be right.
  for (const resolved of [npmUrl("evil", "1.0.0"), npmUrl("tidy", "6.6.6"), "https://registry.npmjs.org.evil.example/tidy/-/tidy-1.0.0.tgz", "http://registry.npmjs.org/tidy/-/tidy-1.0.0.tgz", "https://registry.npmjs.org@evil.example/tidy/-/tidy-1.0.0.tgz", "https://registry.npmjs.org/evil/-/tidy-1.0.0.tgz"]) {
    const [found] = packagesIn("package-lock.json", npm({ "node_modules/tidy": { version: "1.0.0", resolved } })) as string[];
    assert.match(found, /^npm:tidy@1\.0\.0 from h/, resolved);
  }
  const [inBundle] = packagesIn("package-lock.json", npm({ "node_modules/tidy": { version: "1.0.0", inBundle: true } })) as string[];
  assert.equal(inBundle, "npm:tidy@1.0.0 from ?");
  const uv = (url: string) => `version = 1\n\n[[package]]\nname = "tidy"\nversion = "1.0"\nsource = { registry = "https://pypi.org/simple" }\nsdist = { url = "${url}", hash = "sha256:0" }\n`;
  assert.deepEqual(packagesIn("uv.lock", uv("https://files.pythonhosted.org/packages/a/b/tidy-1.0.tar.gz")), ["pypi:tidy==1.0"]);
  assert.deepEqual(packagesIn("uv.lock", uv("https://evil.example/tidy-1.0.tar.gz")), ["pypi:tidy==1.0 from https://evil.example/tidy-1.0.tar.gz"]);
  assert.deepEqual(packagesIn("uv.lock", uv("https://files.pythonhosted.org/packages/a/b/evil-1.0.tar.gz")), ["pypi:tidy==1.0 from https://files.pythonhosted.org/packages/a/b/evil-1.0.tar.gz"]);
});

test("yarn.lock, uv.lock and poetry.lock are read as well", () => {
  const yarn = `# yarn lockfile v1


"@some/thing@^1.0.0", "@some/thing@^1.1.0":
  version "1.2.0"
  resolved "https://registry.yarnpkg.com/@some/thing/-/thing-1.2.0.tgz#0123456789012345678901234567890123456789"
  integrity sha512-abc==
  dependencies:
    plain "^1.0.0"
    version "1.0.0"

plain@^1.0.0:
  version "1.0.0"
  resolved "https://registry.npmjs.org/plain/-/plain-1.0.0.tgz#0123"

"short@npm:real-name@^1.0.0":
  version "1.0.0"
  resolved "https://registry.yarnpkg.com/real-name/-/real-name-1.0.0.tgz#0123"

"by-git@https://github.com/some/by-git.git":
  version "1.0.0"
  resolved "https://github.com/some/by-git.git#0123"

"app-part@file:packages/part":
  version "1.0.0"
`;
  assert.deepEqual(packagesIn("yarn.lock", yarn), ["npm:@some/thing@1.2.0", "npm:by-git@1.0.0 from https://github.com/some/by-git.git#0123", "npm:plain@1.0.0", "npm:real-name@1.0.0"]);
  assert.deepEqual(packagesIn("yarn.lock", yarn.replaceAll("\n", "\r\n")), packagesIn("yarn.lock", yarn));
  const uv = `version = 1
resolution-markers = [
    "python_version >= '3.12'",
]

[[package]]
name = "app"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "tidy" },
]

[package.metadata]
requires-dist = [{ name = "tidy", url = "https://x.example/y.whl" }]

[[package]]
name = "ruamel-yaml"
version = "0.18.1"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "tidy", version = "1.0", source = { registry = "https://pypi.org/simple" }, marker = "python_full_version < '3.11'" },
]
wheels = [
    { url = "https://files.pythonhosted.org/packages/a/b/c/ruamel.yaml-0.18.1-py3-none-any.whl", hash = "sha256:0" },
]

[[package]]
name = "torch"
version = "2.6.0+cpu"
source = { registry = "https://download.pytorch.org/whl/cpu" }

[[package]]
name = "by-git"
version = "1.0"
source = { git = "https://github.com/some/by-git?rev=main#0123" }
`;
  assert.deepEqual(packagesIn("uv.lock", uv), ["pypi:by-git==1.0 from https://github.com/some/by-git?rev=main#0123", "pypi:ruamel-yaml==0.18.1", "pypi:torch==2.6.0+cpu from https://download.pytorch.org/whl/cpu"]);
  const poetry = `[[package]]
name = "tidy"
version = "1.0"
description = ""
files = [
    {file = "tidy-1.0.tar.gz", hash = "sha256:0"},
]

[package.dependencies]
"backports.zoneinfo" = "*"

[[package]]
name = "by-git"
version = "1.0"

[package.source]
type = "git"
url = "https://github.com/some/by-git.git"
reference = "main"
resolved_reference = "0123"

[[package]]
name = "ours"
version = "1.0"

[package.source]
type = "legacy"
url = "https://user:secret123@pypi.corp.example/simple"

[[package]]
name = "app-part"
version = "1.0"

[package.source]
type = "directory"
url = "packages/part"

[extras]
all = ["tidy"]

[metadata]
lock-version = "2.0"
`;
  assert.deepEqual(packagesIn("poetry.lock", poetry), ["pypi:by-git==1.0 from https://github.com/some/by-git.git#0123", "pypi:ours==1.0 from https://***@pypi.corp.example/simple", "pypi:tidy==1.0"]);
});

test("a lockfile written in an unusual way counts as not read, since a package could hide in it", () => {
  const block = (lines: string) => `[[package]]\nname = "a"\nversion = "1"\nsource = { registry = "https://pypi.org/simple" }\n\n${lines}\n`;
  for (const lines of ['[[ package ]]\nname = "evil"', '[["package"]]\nname = "evil"', '  [[package]]\nname = "evil"', '[["pack\\u0061ge"]]\nname = "evil"', 'x = """\n[[package]]\n"""', "[[package]]\nname = 'evil'", '[[package]]\n"name" = "evil"', '[[package]]\nname = "evil"\nversion = "1"']) {
    assert.ok(!Array.isArray(packagesIn("uv.lock", block(lines))), lines);
  }
  for (const wheel of ["url = 'https://evil.example/a-1.whl'", '"u\\u0072l" = "x"', 'path = "evil.whl"', 'url  = "https://evil.example/a-1.whl"', 'url = "https:\\u002f/evil.example/a-1.whl"']) assert.ok(!Array.isArray(packagesIn("uv.lock", block(`wheels = [\n    { ${wheel} },\n]`))), wheel);
  for (const source of ['"source" = {url = "https://evil.example/a.whl"}', "'source'.url = 'x'", '"sou\\u0072ce" = {}', 'source.url = "https://evil.example/a.whl"', 'source = {type = "url", url = "https://evil.example/a.whl"}', ' [package.source]\ntype = "url"', '[package."source"]\ntype = "url"', '[package . source]\ntype = "url"']) {
    const found = packagesIn("poetry.lock", `[[package]]\nname = "a"\nversion = "1"\n${source}\n`);
    assert.ok(!Array.isArray(found) || found[0].includes(" from "), source);
  }
  for (const yarn of ['a@1:\n  version "1.0.0"\n  version "2.0.0"', 'a@1:\n   version "1.0.0"', "a@1:\n\tversion \"1.0.0\"", 'a@1:\n  version "1.0.0"\n  "resol\\u0076ed" "https://evil.example/a.tgz"', "a@1:", 'a@1: {version: "1"}', "<<<<<<< HEAD"]) {
    assert.ok(!Array.isArray(packagesIn("yarn.lock", yarn)), yarn);
  }
  for (const text of ["{", '{"packages": {"node_modules/a": {"version": 1}}}', npm({ "node_modules/a b": { version: "1.0.0" } }), npm({ "node_modules/a": { version: "1.0.0 from x" } })]) assert.ok(!Array.isArray(packagesIn("package-lock.json", text)), text);
  const others = readLockfiles(project({ "pnpm-lock.yaml": "", "web/bun.lock": "", "yarn.lock": "__metadata:\n  version: 8\n" })).notRead;
  assert.deepEqual(Object.keys(others).sort(), ["pnpm-lock.yaml", "web/bun.lock", "yarn.lock"]);
});

test("what was installed or left out on purpose is passed over, and links are not followed", () => {
  const dir = project({ "node_modules/x/package-lock.json": lock({ no: "1.0.0" }), "fixtures/package-lock.json": lock({ no: "1.0.0" }), "a/b/package-lock.json": lock({ no: "1.0.0" }), "a/c/package-lock.json": lock({ yes: "1.0.0" }) });
  assert.deepEqual(readLockfiles(dir, ["fixtures/", "./a/b"]), { packages: ["npm:yes@1.0.0"], notRead: {} });
  const outside = project({ "package-lock.json": lock({ secret: "1.0.0" }) });
  fs.symlinkSync(path.join(outside, "package-lock.json"), path.join(dir, "package-lock.json"));
  fs.symlinkSync(outside, path.join(dir, "linked"));
  assert.deepEqual(readLockfiles(dir, ["fixtures", "a"]), { packages: [], notRead: { "package-lock.json": "it is no regular file" } });
});

test("lockfiles made to be slow are read in no time", () => {
  const n = 300_000;
  const started = Date.now();
  for (const piece of ["@", "/", "\\", '"', "'", " ", "[", "a@", '\\"', "=", "-", "%2f", ".", "x,", "#", "{", "package.", "\n", "\t", ":"]) {
    const long = piece.repeat(n);
    for (const [name, text] of Object.entries({
      "package-lock.json": npm({ [`node_modules/${long}`]: { version: long, resolved: `https://registry.npmjs.org/${long}` }, "node_modules/a": { version: "1", resolved: `https://registry.npmjs.org/${long}/-/${long}` } }),
      "npm-shrinkwrap.json": JSON.stringify({ dependencies: { a: { version: `npm:${long}` }, b: { version: `file:${long}` } } }),
      "yarn.lock": `"a@${long}":\n  version "1"\n  resolved "${long}"\n${long}`,
      "uv.lock": `[[package]]\nname = "a"\nversion = "${long}"\nsource = { registry = "https://pypi.org/simple" }\nx = { url = "https://files.pythonhosted.org/${long}" }\n${long}\n[${long}`,
      "poetry.lock": `[[package]]\n${long}\nname = "${long}"\n${long} = 1\n`
    })) readLockfiles(project({ [name]: text }));
  }
  // Packages in packages in packages.
  let deep = '{"version":"1.0.0"}';
  for (let i = 0; i < 2000; i++) deep = `{"version":"1.0.0","dependencies":{"a":${deep}}}`;
  readLockfiles(project({ "package-lock.json": `{"dependencies":{"a":${deep}}}` }));
  assert.ok(Date.now() - started < 30_000);
});

/** In version 2.0.0 of `turned` something bad came in. `old-sins` always had it, and `native` is never read in full. */
const bad = finding("x", { level: "critical", title: "Runs hidden code", file: "index.js", line: 1 });
const TOOL = `const a = process.argv, out = a[a.indexOf("--output") + 1], fs = require("fs");
fs.appendFileSync(__dirname + "/read.txt", a[2] + "\\n");
const t = a[2], bad = ${JSON.stringify(bad)};
if (t.startsWith("npm:crashes")) { console.error("it broke"); process.exit(3); }
const report = ${JSON.stringify(supply(100))};
if (t === "npm:turned@2.0.0" || t.startsWith("npm:old-sins") || t === "pypi:snake==2.0") { report.findings = [{ rule: "SA-001", ...bad }]; report.summary.score = 20; }
if (t.startsWith("npm:native") || t === "npm:hides@2.0.0") { report.summary.score = null; report.unread = [{ file: "a.node", reason: "compiled" }]; }
fs.writeFileSync(out, JSON.stringify(a[2].startsWith("/") ? ${JSON.stringify(supply(100))} : report));`;

async function change(before: Record<string, string>, after: Record<string, string>, options: SuiteOptions = {}): Promise<{ report: SuiteReport; asked: string[]; text: string; stops: string[] }> {
  const toolsDir = fakeTools({ supply: TOOL });
  const report = await runSuite({ target: project(after), compare: project(before), layers: ["supply"], toolsDir, ...options });
  const asked = fs.readdirSync(toolsDir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("read.txt")).flatMap((f) => fs.readFileSync(path.join(toolsDir, f), "utf8").trim().split("\n")).filter((t) => !path.isAbsolute(t));
  return { report, asked: asked.sort(), text: formatText(report), stops: whatIsNew(report.comparison!, "high") };
}
const PL = "package-lock.json";

test("a change that updates a package to a bad version does not pass", async () => {
  const { report, asked, text, stops } = await change({ [PL]: lock({ turned: "1.0.0", tidy: "1.0.0", same: "1.0.0" }) }, { [PL]: lock({ turned: "2.0.0", tidy: "1.1.0", same: "1.0.0", fresh: "1.0.0" }) });
  // The version before is only read where there is something to compare.
  assert.deepEqual(asked, ["npm:fresh@1.0.0", "npm:tidy@1.1.0", "npm:turned@1.0.0", "npm:turned@2.0.0"]);
  assert.deepEqual(stops, ["an updated dependency has findings that are high or worse: turned"]);
  assert.match(text, /The lockfiles bring in 3 packages that were not there then, or in another version\. They count neither for the score nor for the verdict\n {2}Updated package turned 2\.0\.0, 1\.0\.0 before: 1 critical that it did not have then\n {4}\[CRITICAL\] SA-001 Runs hidden code {2}index\.js:1\n {2}Nothing new above low in the other 2: fresh 1\.0\.0, tidy 1\.1\.0/);
  assert.match(formatSarif(report), /Updated package turned 2\.0\.0/);
  assert.deepEqual([report.verdict, report.summary.score], ["ok", 100]);
});

test("many packages with compiled files take one line", async () => {
  const names = Array.from({ length: 12 }, (_, i) => `native-${i}`);
  const { text, stops } = await change({ [PL]: lock({}) }, { [PL]: lock({ ...Object.fromEntries(names.map((n) => [n, "1.0.0"])), turned: "2.0.0", tidy: "1.0.0" }) });
  assert.match(text, /New package turned .*\n.*Runs hidden code.*\n {2}NOT READ IN FULL: 12 more, .*: native-0 1\.0\.0, .*, and 2 more in the JSON report\n {2}Nothing new above low in the other one: tidy 1\.0\.0/);
  assert.equal(stops.length, 2);
});

test("what a package had before, or hid before, is nothing new", async () => {
  const { text, stops } = await change({ [PL]: lock({ "old-sins": "1.0.0", native: "1.0.0" }) }, { [PL]: lock({ "old-sins": "1.1.0", native: "1.1.0" }) });
  assert.deepEqual(stops, []);
  assert.match(text, /Nothing new above low in them: native 1\.1\.0, old-sins 1\.1\.0\n {2}1 of these could not be read in full, like the version before: native/);
  // One that is new altogether, or could be read then, is.
  assert.deepEqual((await change({ [PL]: lock({}) }, { [PL]: lock({ "old-sins": "1.1.0", native: "1.1.0" }) })).stops, ["a new dependency has findings that are high or worse: old-sins", "something new could hide in new dependencies that were not read in full: native"]);
  assert.match((await change({ [PL]: lock({ hides: "1.0.0" }) }, { [PL]: lock({ hides: "2.0.0" }) })).stops.join(), /hide in updated dependencies .*: hides/);
  assert.match((await change({ [PL]: lock({ crashes: "1.0.0" }) }, { [PL]: lock({ crashes: "2.0.0" }) })).text, /Updated package crashes 2\.0\.0, 1\.0\.0 before: NOT READ: it broke/);
});

test("a package that only moved, or went away, is not read again", async () => {
  const { report, asked, text, stops } = await change({ [PL]: lock({ a: "1.0.0", b: "1.0.0" }) }, { "web/package-lock.json": lock({ a: "1.0.0" }) });
  assert.deepEqual([asked, stops], [[], []]);
  assert.deepEqual(report.comparison?.packages, { added: [], gone: ["npm:b@1.0.0"], notRead: {}, read: [] });
  assert.ok(!text.includes("lockfiles"));
});

test("a name that could be private is never looked up, and the gate stays shut", async () => {
  const ours = { "node_modules/our-secret": { version: "1.0.0", resolved: "https://user:secret123@npm.corp.example/our-secret/-/our-secret-1.0.0.tgz" } };
  const { report, asked, text, stops } = await change({ [PL]: lock({}) }, { [PL]: lock({}, ours) });
  assert.deepEqual(asked, []);
  assert.match(text, /New package our-secret 1\.0\.0: NOT READ: it comes from https:\/\/\*\*\*@npm\.corp\.example\/our-secret/);
  assert.match(stops.join(), /not read in full: our-secret/);
  assert.ok(!formatJson(report).includes("secret123"));
  // The address of a package that stays the same may not change either.
  const moved = await change({ [PL]: lock({ tidy: "1.0.0" }) }, { [PL]: npm({ "node_modules/tidy": { version: "1.0.0", resolved: npmUrl("evil", "1.0.0") } }) });
  assert.match(moved.stops.join(), /tidy/);
  assert.match(moved.text, /tidy 1\.0\.0, 1\.0\.0 before: NOT READ: it comes from https:\/\/registry\.npmjs\.org\/evil/);
});

test("lockfiles that never say where a package comes from only get a note", async () => {
  const silent = (...names: string[]) => npm(Object.fromEntries(names.map((n) => [`node_modules/${n}`, { version: "1.0.0" }])));
  const { asked, text, stops } = await change({ [PL]: silent("a") }, { [PL]: silent("a", "b") });
  assert.deepEqual([asked, stops], [[], []]);
  assert.match(text, /Note: The lockfiles do not say where 1 of the new packages come from, .*: b/);
  // It is another matter when all the others do.
  assert.match((await change({ [PL]: lock({ a: "1.0.0" }) }, { [PL]: lock({ a: "1.0.0" }, { "node_modules/b": { version: "1.0.0" } }) })).stops.join(), /not read in full: b/);
});

test("a lockfile that is not read says so, and keeps the gate shut when it was read then", async () => {
  const broken = await change({ [PL]: lock({}) }, { [PL]: "<<<<<<< HEAD" });
  assert.match(broken.text, /NOT READ: package-lock\.json, it is no valid JSON\. A new package in it goes unnoticed/);
  assert.deepEqual(broken.stops, ["a new package could hide in lockfiles that were not read: package-lock.json"]);
  const pnpm = await change({ "pnpm-lock.yaml": "a" }, { "pnpm-lock.yaml": "b" });
  assert.match(pnpm.text, /Note: A new package would go unnoticed in pnpm-lock\.yaml \(this kind of lockfile is not read\)/);
  assert.deepEqual(pnpm.stops, []);
});

test("without the supply layer the packages are only named", async () => {
  const { report, asked, text } = await change({ [PL]: lock({}), "mcp.json": "{}" }, { [PL]: lock({ turned: "2.0.0" }), "mcp.json": "{}" }, { layers: ["config"], toolsDir: fakeTools({ config: `require("fs").writeFileSync(process.argv.at(-1), '{"version":"1","summary":{"score":100,"files":1},"audited":[],"findings":[],"unread":[]}')`, supply: TOOL }) });
  assert.deepEqual([asked, report.comparison?.packages?.read], [[], undefined]);
  assert.match(text, /The lockfiles bring in 1 package that was not there then, or in another version\. Its code was not read: npm:turned@2\.0\.0/);
});

test("a very large change is read up to a limit, new packages first", async () => {
  const many = (version: string) => Object.fromEntries(Array.from({ length: MOST_LOCKED + 20 }, (_, i) => [`a${i}`, version]));
  const { report, asked, text, stops } = await change({ [PL]: lock(many("1.0.0")) }, { [PL]: lock({ ...many("1.0.1"), turned: "2.0.0" }) });
  assert.equal(asked.length, MOST_LOCKED);
  assert.ok(asked.includes("npm:turned@2.0.0"));
  assert.equal(report.comparison?.packages?.read?.length, MOST_LOCKED + 21);
  assert.match(text, /NOT READ: 21 more, since only the first 200 are read: /);
  assert.equal(stops.length, 2);
  assert.ok(text.length < 5000);
});

test("the JSON report of a folder can be compared with later, in Python projects too", async () => {
  const uv = (version: string) => `version = 1\n\n[[package]]\nname = "snake"\nversion = "${version}"\nsource = { registry = "https://pypi.org/simple" }\n`;
  const toolsDir = fakeTools({ supply: TOOL });
  const file = path.join(temp(), "before.json");
  const first = await runSuite({ target: project({ "uv.lock": uv("1.0") }), layers: ["supply"], toolsDir });
  assert.deepEqual(first.locked, { packages: ["pypi:snake==1.0"], notRead: {} });
  fs.writeFileSync(file, formatJson(first));
  const run = spawnSync(process.execPath, [cli, project({ "uv.lock": uv("2.0") }), "--layers", "supply", "--tools-dir", toolsDir, "--compare", file, "--fail-on-new", "high"], { encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /Updated package snake 2\.0, 1\.0 before: 1 critical that it did not have then/);
  assert.match(run.stderr, /Failing: an updated dependency has findings that are high or worse: snake/);
  // A report of an earlier version of the suite does not hold the list.
  const { locked: _, ...older } = first;
  const r = await runSuite({ target: project({ "uv.lock": uv("2.0") }), layers: ["supply"], toolsDir, compare: older });
  assert.match(formatText(r), /Note: The earlier report does not say what the lockfiles install/);
  for (const locked of [null, {}, { packages: "x", notRead: {} }, { packages: ["--evil"], notRead: {} }, { packages: [], notRead: [1] }]) {
    fs.writeFileSync(file, JSON.stringify({ ...first, locked }));
    assert.throws(() => readReport(file), /it is damaged/, JSON.stringify(locked));
  }
});
