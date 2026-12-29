import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inTurn } from "../src/inTurn.js";
import { agent, bench, cli, code, config, fakeTools, layer, run, supply, temp, until } from "./helpers.js";

const several = { skip: os.availableParallelism() < 2 ? "one processor" : false };
const save = (report: object): string => `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(report))});`;

test("the layers that only read files run at the same time", several, async () => {
  const dir = temp();
  // Each one waits for the other two, so one after the other none would end well.
  const meet = (name: string, report: object): string => `const fs = require("fs"), dir = ${JSON.stringify(dir)};
fs.writeFileSync(dir + "/${name}", "");
const end = Date.now() + 5000;
const timer = setInterval(() => {
  if (fs.readdirSync(dir).length === 3) { clearInterval(timer); ${save(report)} }
  else if (Date.now() > end) { clearInterval(timer); console.error("alone"); }
}, 20);`;
  const r = await run({ code: meet("a", code(90)), supply: meet("b", supply(80)), config: meet("c", config(70)) });
  assert.deepEqual(r.layers.slice(0, 3).map((l) => [l.id, l.score, l.reason]), [["code", 90, undefined], ["supply", 80, undefined], ["config", 70, undefined]]);
});

test("a benchmark never shares the computer with another tool", async () => {
  const log = path.join(temp(), "log");
  const timed = (name: string, ms: number, report: object): string => `const log = (what) => require("fs").appendFileSync(${JSON.stringify(log)}, what + " ${name}\\n");
log("start");
setTimeout(() => { ${save(report)} log("end"); }, ${ms});`;
  const r = await run(
    { code: timed("code", 300, code(90)), supply: timed("supply", 100, supply(80)), config: timed("config", 1, config(70)), ingestion: timed("ingestion", 200, bench(60)), agent: timed("agent", 1, agent(50)) },
    { ingestCmd: "x", agentCmd: "y" }
  );
  // The slowest first, and still in the order of the report.
  assert.deepEqual(r.layers.map((l) => l.score), [90, 80, 70, 60, 50]);
  const lines = fs.readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(lines.slice(6), ["start ingestion", "end ingestion", "start agent", "end agent"]);
});

test("a layer that fails or runs out of time takes no other layer along", async () => {
  const r = await run({ code: `throw new Error("broken")`, supply: `setInterval(() => {}, 1000)`, config: config(100) }, { timeoutMs: 1500 });
  assert.deepEqual(r.layers.slice(0, 3).map((l) => l.status), ["error", "error", "graded"]);
  assert.match(layer(r, "code").reason as string, /broken/);
  assert.match(layer(r, "supply").reason as string, /no result within 1\.5 seconds/);
  assert.equal(r.verdict, "incomplete");
});

test("the supply layer checks the version that was unpacked, whichever layer needs the files", async () => {
  const tell = `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(supply(100)))}.replace("9.9.9", a[2]));`;
  for (const other of ["code", "config"] as const) {
    const r = await run({ code: code(100), supply: tell, config: config(100) }, { target: "npm:some-mcp", layers: ["supply", other] });
    assert.equal(layer(r, "supply").toolVersion, "npm:some-mcp@1.2.3", other);
  }
  // Nothing is unpacked for the supply layer alone, and it still runs when that fails for the others.
  assert.equal(layer(await run({ supply: tell }, { target: "npm:some-mcp", layers: ["supply"] }), "supply").toolVersion, "npm:some-mcp");
  const failed = await run({ code: code(100), supply: tell, config: config(100), loader: `exports.loadTarget = async () => { throw new Error("no such package"); };` }, { target: "npm:some-mcp" });
  assert.deepEqual(failed.layers.slice(0, 3).map((l) => l.status), ["error", "graded", "error"]);
  assert.equal(layer(failed, "supply").toolVersion, "npm:some-mcp");
});

test("an interrupted suite stops every tool that is running", { skip: process.platform === "win32" || several.skip }, async () => {
  const dir = temp();
  const tmp = temp();
  const wait = `require("fs").writeFileSync(${JSON.stringify(`${dir}/`)} + process.pid, ""); setInterval(() => {}, 1000);`;
  const suite = spawn(process.execPath, [cli, temp(), "--tools-dir", fakeTools({ code: wait, supply: wait, config: wait })], { stdio: "ignore", env: { ...process.env, TMPDIR: tmp } });
  const ended = new Promise((resolve) => suite.on("exit", resolve));
  const all = await until(() => fs.readdirSync(dir).length === 3);
  suite.kill("SIGTERM");
  assert.deepEqual([all, await ended], [true, 143]);
  const gone = (pid: string): boolean => {
    try {
      process.kill(Number(pid), 0);
      return /^State:\s+Z/m.test(fs.existsSync("/proc/self/status") ? fs.readFileSync(`/proc/${pid}/status`, "utf8") : "");
    } catch {
      return true;
    }
  };
  assert.ok(await until(() => fs.readdirSync(dir).every(gone)));
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test("no more than the allowed number of tasks run at once, and results keep their order", async () => {
  for (const [atOnce, most] of [[1, 1], [2, 2], [9, 4]]) {
    let now = 0;
    let peak = 0;
    const tasks = [40, 5, 20, 1].map((ms) => async () => {
      peak = Math.max(peak, ++now);
      await new Promise((resolve) => setTimeout(resolve, ms));
      now--;
      return ms;
    });
    assert.deepEqual([await inTurn(tasks, atOnce), peak], [[40, 5, 20, 1], most]);
  }
  assert.deepEqual(await inTurn([], 3), []);
});
