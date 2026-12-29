import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { LAYERS } from "../src/layers.js";
import { VERSION } from "../src/version.js";

interface Manifest {
  version: string;
  dependencies: Record<string, string>;
}
interface Lock {
  version: string;
  packages: Record<string, Manifest & { resolved?: string }>;
}
const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
const manifest = read("package.json") as Manifest;
const lock = read("package-lock.json") as Lock;

/**
 * What the lock file does not know about yet. `npm ci` only notices when the
 * version number of a tool changed too, and most commits of a tool leave it alone.
 */
function behind({ version, dependencies }: Manifest, { version: locked, packages }: Lock): string[] {
  const own = packages[""];
  return [
    ...(version === locked && version === own.version ? [] : ["version"]),
    ...LAYERS.map((l) => l.tool).filter((tool) => {
      const commit = /#([0-9a-f]{40})$/.exec(dependencies[tool])?.[1];
      return commit === undefined || own.dependencies[tool] !== dependencies[tool] || !packages[`node_modules/${tool}`].resolved?.endsWith(`#${commit}`);
    })
  ];
}

test("the lock file has the versions and the commits of package.json", () => {
  assert.deepEqual(behind(manifest, lock), []);
  assert.equal(VERSION, manifest.version);
});

test("a tool that only moved in package.json, a branch instead of a commit and a new version are noticed", () => {
  const moved = (to: string): Manifest => ({ ...manifest, dependencies: { ...manifest.dependencies, "mcp-supply-audit": `github:Gao2612/mcp-supply-audit#${to}` } });
  assert.deepEqual(behind(moved("0".repeat(40)), lock), ["mcp-supply-audit"]);
  assert.deepEqual(behind(moved("main"), lock), ["mcp-supply-audit"]);
  // Half of the lock file is not enough.
  const half: Lock = { ...lock, packages: { ...lock.packages, "": moved("0".repeat(40)) } };
  assert.deepEqual(behind(moved("0".repeat(40)), half), ["mcp-supply-audit"]);
  assert.deepEqual(behind({ ...manifest, version: "999.0.0" }, lock), ["version"]);
});
