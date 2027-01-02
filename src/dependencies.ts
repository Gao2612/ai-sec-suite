import os from "node:os";
import { maskedFinding } from "./compare.js";
import { withoutLogins } from "./excerpt.js";
import { inTurn } from "./inTurn.js";
import { LAYERS, type Layer } from "./layers.js";
import { runTool } from "./runTool.js";
import { mostSevereFirst } from "./score.js";
import type { DependencyReport, SuiteOptions, ToolOutcome } from "./types.js";
import { npmVersion, pypiVersion } from "./versions.js";

/** An update that brings more than this is rare. The rest counts as not read. */
const MOST = 40;
const AT_ONCE = 4;
/** The list of all versions of a package. The largest have some 20 MB. */
const LARGEST_LIST = 150 * 1024 * 1024;

type Registry = "npm" | "pypi";
type Limits = { toolsDir?: string; timeoutMs: number; onLayer?: SuiteOptions["onLayer"] };

/**
 * Reads what a package installs since the other version, each in the version
 * that npm or pip would pick now. Only the supply chain tool reads them, since
 * the rules of the others are for AI software. Nothing is installed or run.
 */
export async function readDependencies(registry: Registry, added: Record<string, string>, limits: Limits): Promise<DependencyReport[]> {
  const layer = LAYERS.find((l) => l.id === "supply") as Layer;
  // Python can ask for another version on another system, and each of them gets installed somewhere.
  const all = Object.entries(added).flatMap(([name, wanted]) => [...new Set(wanted.split(/ \| | or (?=\S)/).map((w) => w.trim()))].map((w) => ({ name, wanted: w })));
  const known = new Map<string, Promise<ToolOutcome>>();
  const read = (target: string): Promise<ToolOutcome> => {
    const before = known.get(target);
    if (before !== undefined) return before;
    limits.onLayer?.(`the new dependency ${target}`, layer.tool);
    const outcome = runTool(layer.tool, [target], { ...limits, isolated: true }).then((report) => layer.read(report));
    known.set(target, outcome);
    return outcome;
  };
  const reports = await inTurn(
    all.map(({ name, wanted }, i) => async (): Promise<DependencyReport> => {
      const unread = (reason: string): DependencyReport => ({ name, wanted, status: "error", score: null, reason: withoutLogins(reason), findings: [] });
      if (i >= MOST) return unread(`only the first ${MOST} are read`);
      try {
        const target = await pick(registry, name, wanted);
        const outcome = await read(target);
        return {
          name,
          wanted,
          target,
          status: outcome.status,
          score: outcome.score,
          ...(outcome.reason === undefined ? {} : { reason: withoutLogins(outcome.reason) }),
          findings: mostSevereFirst(outcome.findings.map(maskedFinding))
        };
      } catch (err) {
        return unread(err instanceof Error ? err.message : String(err));
      }
    }),
    Math.min(AT_ONCE, os.availableParallelism())
  );
  // Conditions that lead to one and the same version make no two dependencies.
  return reports.filter((r, i) => r.target === undefined || i === reports.findIndex((o) => o.name === r.name && o.target === r.target));
}

/** The exact version that gets installed, as in `npm:name@1.2.3`. */
async function pick(registry: Registry, name: string, wanted: string): Promise<string> {
  const elsewhere = new Error("it does not come from the registry");
  if (registry === "npm") {
    // `npm:other@^1` installs another package under this name.
    const alias = /^npm:((?:@[^/@]+\/)?[^/@]+)(?:@(.*))?$/.exec(wanted.trim());
    const [real, range] = alias === null ? [name, wanted] : [alias[1], alias[2] ?? ""];
    if (/[:/]/.test(range)) throw elsewhere;
    if (!/^(?:@[\w.~-]+\/)?[\w.~-]+$/.test(real)) throw new Error("its name cannot be looked up");
    const list = (await json(`https://registry.npmjs.org/${real.replace("/", "%2f")}`, "application/vnd.npm.install-v1+json")) as { versions?: Record<string, { deprecated?: unknown }>; "dist-tags"?: Record<string, unknown> };
    const versions = list.versions ?? {};
    const version = npmVersion(range, Object.keys(versions), list["dist-tags"] ?? {}, (v) => Boolean(versions[v].deprecated));
    if (version === undefined) throw new Error("no version on npm fits");
    return `npm:${real}@${version}`;
  }
  const [range] = wanted.replace(/^\[[^\]]*\]\s*/, "").split(";", 1);
  if (range.trim().startsWith("@")) throw elsewhere;
  if (!/^[a-z\d](?:[\w.-]*[a-z\d])?$/i.test(name)) throw new Error("its name cannot be looked up");
  const releases = ((await json(`https://pypi.org/pypi/${name}/json`)) as { releases?: Record<string, { yanked?: boolean }[]> }).releases ?? {};
  const version = pypiVersion(
    range,
    Object.keys(releases).filter((v) => releases[v].length > 0),
    (v) => releases[v].every((file) => file.yanked === true)
  );
  if (version === undefined) throw new Error("no version on PyPI fits");
  return `pypi:${name}==${version}`;
}

async function json(url: string, accept = "application/json"): Promise<unknown> {
  const { host } = new URL(url);
  let response: Response;
  try {
    response = await fetch(url, { headers: { accept, "user-agent": "ai-sec-suite" }, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new Error(`${host} could not be reached`);
  }
  if (response.status === 404) throw new Error(`${host} has no such package`);
  if (!response.ok || response.body === null) throw new Error(`${host} answered ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > LARGEST_LIST) throw new Error(`the list of versions on ${host} is too large`);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
