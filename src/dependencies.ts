import os from "node:os";
import { difference, maskedFinding } from "./compare.js";
import { withoutLogins } from "./excerpt.js";
import { inTurn } from "./inTurn.js";
import { LAYERS, type Layer } from "./layers.js";
import { MOST_LOCKED, partsOf, TOO_MANY, UNKNOWN } from "./lockfiles.js";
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

/** Reads packages with the supply chain tool, since the rules of the others are for AI software. Nothing is installed or run. */
function reader(limits: Limits): (target: string, label: string) => Promise<ToolOutcome> {
  const layer = LAYERS.find((l) => l.id === "supply") as Layer;
  const known = new Map<string, Promise<ToolOutcome>>();
  return (target, label) => {
    const before = known.get(target);
    if (before !== undefined) return before;
    limits.onLayer?.(`${label} ${target}`, layer.tool);
    const outcome = runTool(layer.tool, [target], { ...limits, isolated: true }).then((report) => layer.read(report));
    known.set(target, outcome);
    return outcome;
  };
}

const atOnce = () => Math.min(AT_ONCE, os.availableParallelism());
const unread = (name: string, wanted: string, err: unknown): DependencyReport => ({ name, wanted, status: "error", score: null, reason: withoutLogins(err instanceof Error ? err.message : String(err)), findings: [] });
const described = (name: string, wanted: string, target: string, { status, score, reason, findings }: ToolOutcome): DependencyReport => ({
  name,
  wanted,
  target,
  status,
  score,
  ...(reason === undefined ? {} : { reason: withoutLogins(reason) }),
  findings: mostSevereFirst(findings.map(maskedFinding))
});

/** Reads what a package installs since the other version, each in the version that npm or pip would pick now. */
export async function readDependencies(registry: Registry, added: Record<string, string>, limits: Limits): Promise<DependencyReport[]> {
  // Python can ask for another version on another system, and each of them gets installed somewhere.
  const all = Object.entries(added).flatMap(([name, wanted]) => [...new Set(wanted.split(/ \| | or (?=\S)/).map((w) => w.trim()))].map((w) => ({ name, wanted: w })));
  const read = reader(limits);
  const reports = await inTurn(
    all.map(({ name, wanted }, i) => async (): Promise<DependencyReport> => {
      if (i >= MOST) return unread(name, wanted, `only the first ${MOST} are read`);
      try {
        const target = await pick(registry, name, wanted);
        return described(name, wanted, target, await read(target, "the new dependency"));
      } catch (err) {
        return unread(name, wanted, err);
      }
    }),
    atOnce()
  );
  // Conditions that lead to one and the same version make no two dependencies.
  return reports.filter((r, i) => r.target === undefined || i === reports.findIndex((o) => o.name === r.name && o.target === r.target));
}

/**
 * Reads what the lockfiles of a project install since then. Names are only
 * looked up where the lockfile says that the package is from npm or PyPI, as
 * any other name can be private. What a package had in the version before is
 * nothing new.
 */
export async function readPackages({ added, gone }: { added: string[]; gone: string[] }, then: string[], limits: Limits): Promise<DependencyReport[]> {
  const read = reader(limits);
  const nameOf = (p: string) => p.replace(/^(\w+:@?[^@=\s]+).*$/, "$1");
  const byName = new Map<string, string>();
  const byVersion = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  // The one that it replaces says more than one that is still there, and the highest of them the most.
  for (const list of [then, gone]) for (const p of [...list].sort(byVersion)) if (partsOf(p).from === undefined) byName.set(nameOf(p), p);
  const isUpdate = (p: string) => byName.has(nameOf(p));
  const all = [...added.filter((p) => !isUpdate(p)), ...added.filter(isUpdate)];
  return inTurn(
    all.map((target, i) => async (): Promise<DependencyReport> => {
      const { name, version, from } = partsOf(target);
      const before = byName.get(nameOf(target));
      const update = before === undefined ? {} : { replaces: before };
      if (from !== undefined) return { ...unread(name, version, from === UNKNOWN ? "the lockfile does not say where it comes from" : `it comes from ${from}`), ...update };
      if (i >= MOST_LOCKED) return { ...unread(name, version, TOO_MANY), ...update };
      try {
        const report = { ...described(name, version, target, await read(target, before === undefined ? "the new package" : "the updated package")), ...update };
        if (before === undefined || (report.findings.length === 0 && report.status !== "ungraded")) return report;
        // When the one before cannot be read any more, all of it counts as new.
        const old = await read(before, "the version before,").catch(() => undefined);
        if (old === undefined) return report;
        return { ...report, findings: mostSevereFirst(difference(old.findings.map(maskedFinding), report.findings, true).added), ...(report.status === "ungraded" && old.status === "ungraded" ? { unreadBefore: true } : {}) };
      } catch (err) {
        return { ...unread(name, version, err), ...update };
      }
    }),
    atOnce()
  );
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
