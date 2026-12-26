import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { cli, config, fakeTools, layer, run, temp, until, write } from "./helpers.js";

const posix = { skip: process.platform === "win32" ? "no process groups on Windows" : false };

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    // A killed process stays visible until its parent collects it.
    return !/^State:\s+Z/m.test(fs.existsSync("/proc/self/status") ? fs.readFileSync(`/proc/${pid}/status`, "utf8") : "");
  } catch {
    return false;
  }
};

/** A tool that starts a helper, writes both process ids to `file`, and never ends. Both ignore SIGTERM. */
const stubborn = (file: string): string => {
  const helper = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`;
  return `process.on("SIGTERM", () => {});
const helper = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "ignore" });
setTimeout(() => require("fs").writeFileSync(${JSON.stringify(file)}, process.pid + " " + helper.pid), 300);
setInterval(() => {}, 1000);`;
};
const pids = (file: string): number[] => fs.readFileSync(file, "utf8").split(" ").map(Number);

test("tools that read the target start in an empty folder and get its full path", async () => {
  const target = temp();
  write(target, "ast.py", "raise SystemExit");
  const report = JSON.stringify(config(100));
  const tell = `const a = process.argv, fs = require("fs"); fs.writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(report)}.replace("9.9.9", [fs.readdirSync(".").length, a[2]].join()));`;
  const before = process.cwd();
  process.chdir(target);
  try {
    const r = await run({ config: tell }, { target: ".", layers: ["config"] });
    assert.equal(layer(r, "config").toolVersion, `0,${fs.realpathSync(target)}`);
    assert.equal(r.target, ".");
  } finally {
    process.chdir(before);
  }
});

test("a target whose name looks like an option stays a target", async () => {
  const parent = temp();
  fs.mkdirSync(path.join(parent, "--self-test"));
  const tell = `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(config(100)))}.replace("9.9.9", String(a[2][0] === "-")));`;
  const before = process.cwd();
  process.chdir(parent);
  try {
    assert.equal(layer(await run({ config: tell }, { target: "--self-test", layers: ["config"] }), "config").toolVersion, "false");
  } finally {
    process.chdir(before);
  }
});

test("a pipe is refused, because reading it could take forever", posix, async () => {
  await assert.rejects(run({}, { target: "/dev/null" }), /Neither a file nor a folder/);
});

test("after a timeout neither the tool nor its helpers are left", posix, async () => {
  const file = path.join(temp(), "pids");
  const r = await run({ config: stubborn(file) }, { layers: ["config"], timeoutMs: 1500 });
  assert.equal(layer(r, "config").reason, "no result within 1.5 seconds");
  assert.ok(await until(() => pids(file).every((p) => !alive(p))));
});

test("an interrupted suite takes its tools and temporary files with it", posix, async () => {
  const file = path.join(temp(), "pids");
  const tmp = temp();
  const quiet = stubborn(file).replaceAll('process.on("SIGTERM", () => {});', "").replaceAll('process.on(\\"SIGTERM\\", () => {});', "");
  const suite = spawn(process.execPath, [cli, temp(), "--layers", "config", "--tools-dir", fakeTools({ config: quiet })], { stdio: "ignore", env: { ...process.env, TMPDIR: tmp } });
  const ended = new Promise((resolve) => suite.on("exit", resolve));
  assert.ok(await until(() => fs.existsSync(file) && pids(file).length === 2));
  suite.kill("SIGTERM");
  assert.equal(await ended, 143);
  assert.ok(await until(() => pids(file).every((p) => !alive(p))));
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("a reader that stops early does not change the exit code", posix, async () => {
  const many = { ...config(80), findings: Array.from({ length: 20_000 }, () => ({ severity: "low", ruleId: "r", title: "t", evidence: "e", why: "w".repeat(200) })) };
  const suite = spawn(process.execPath, [cli, temp(), "--layers", "config", "--tools-dir", fakeTools({ config: many }), "--format", "json", "--fail-under", "90"], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  suite.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
  suite.stdout.once("data", () => suite.stdout.destroy());
  assert.equal(await new Promise((resolve) => suite.on("close", resolve)), 1);
  assert.match(stderr, /the total is 80, below 90/);
});
