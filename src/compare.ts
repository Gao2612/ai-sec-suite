import fs from "node:fs";
import { markOf } from "./aside.js";
import { excerpt, withoutLogins } from "./excerpt.js";
import { partsOf, UNKNOWN } from "./lockfiles.js";
import { SEVERITIES, UsageError, type Change, type Comparison, type DependencyReport, type Finding, type LayerReport, type LockedPackages, type Severity, type SuiteReport } from "./types.js";

/** The layers that read the target. What the other two say depends on a program that answers differently each time. */
const READS = new Set(["code", "supply", "config"]);
const ran = (l: LayerReport): boolean => l.status !== "skipped" && l.status !== "error";

/** A bundler puts a checksum into the name of a file, as in `chunk-15fec4a6.js`, and a source archive its version into the name of its folder. */
const nameOf = (file = "") => file.replace(/(?<=[-._])(?:(?=\w*\d|\w*[a-z][A-Z]|\w*[A-Z]{2})\w{8}|(?=[a-f]*\d)[\da-f]{6,64})(?=\.)/g, "*").replace(/(?<=-)\d+(?:\.\w+)+(?=\/)/g, "*");
/** The short names in minified code are others in every build. */
const plain = (text: string) => text.replace(/(?<![\w$*])(?:[\w$]{1,3}|\*{3})(?![\w$*])/g, "_");
/** A piece of a long line can begin inside a login, and how much of it was masked there depends on the version of the tool. */
const begin = (snippet: string) => snippet.replace(/^…[\w.@/:?=&%+~#-]*\*{3}[\w.@/:?=&%+~#*-]*/, "…");
const codeOf = ({ snippet = "" }: Finding) => (snippet.startsWith("…") || snippet.length > 200 ? plain(begin(snippet)).slice(0, 100) : snippet);

/**
 * What came up and what went away between two reports. A finding is the same
 * when the same rule says the same about the same file and, where both reports
 * hold the code, about the same line of code. Its line number may change, and
 * its folder, as long as it does not come out of the tests or examples.
 */
export function compareReports(earlier: SuiteReport, now: SuiteReport): Comparison {
  // Older versions of the suite showed what a tool had to say with the logins in it.
  const before: SuiteReport = {
    ...earlier,
    ...(earlier.dependencies === undefined ? {} : { dependencies: masked(earlier.dependencies) }),
    layers: earlier.layers.map((l) => ({ ...l, findings: l.findings.map(maskedFinding) }))
  };
  const c: Comparison = {
    target: before.resolved ?? before.target,
    timestamp: before.timestamp,
    verdict: before.verdict,
    score: before.summary.score,
    added: [],
    gone: [],
    unchanged: 0,
    lost: [],
    notes: []
  };
  for (const layer of now.layers) {
    const old = before.layers.find((l) => l.id === layer.id && ran(l));
    const named = (f: Finding): Change => ({ layer: layer.id, ...f });
    if (layer.status === "error") {
      // Whatever it did then: nothing was looked at now.
      c.lost.push(layer.id);
      c.notes.push(`${layer.title} failed this time: ${layer.reason}${old === undefined ? "" : `. Nothing can be said about its earlier findings (${old.findings.length})`}`);
      continue;
    }
    if (!ran(layer)) {
      if (old === undefined) continue;
      // Left out on purpose, or a test that needs an adapter.
      if (READS.has(layer.id) && layer.reason !== LEFT_OUT) c.lost.push(layer.id);
      c.notes.push(`${layer.title} gave no result this time, so nothing can be said about its earlier findings (${old.findings.length})`);
      continue;
    }
    if (old === undefined) {
      c.added.push(...layer.findings.map(named));
      if (layer.findings.length > 0) c.notes.push(`${layer.title} gave no result then, so all that it finds counts as new`);
      continue;
    }
    if (old.status === "graded" && layer.status === "ungraded") {
      c.lost.push(layer.id);
      c.notes.push(`${layer.title} had a score then and has none now: ${layer.reason}`);
    }
    if (old.status === "ungraded" && layer.status === "ungraded") c.notes.push(`${layer.title} had no score then either, so something new can hide in what it did not read: ${layer.reason}`);
    if (old.toolVersion !== layer.toolVersion) c.notes.push(`${layer.tool} was ${old.toolVersion} then and is ${layer.toolVersion} now. Its rules may have changed, and not the target`);
    const { added, gone } = difference(old.findings, layer.findings, READS.has(layer.id));
    c.added.push(...added.map(named));
    c.gone.push(...gone.map(named));
    c.unchanged += layer.findings.length - added.length;
  }
  if (before.dependencies !== undefined && now.dependencies !== undefined) {
    c.dependencies = { added: without(now.dependencies, before.dependencies), gone: without(before.dependencies, now.dependencies) };
  } else if (now.dependencies !== undefined) c.notes.push("The earlier report does not say what the package installs, so a new dependency would go unnoticed");
  else if (before.dependencies !== undefined) c.notes.push("It is not known what the target installs now, so a new dependency would go unnoticed");
  if (before.locked !== undefined && now.locked !== undefined) comparePackages(c, before.locked, now.locked);
  else if (now.locked !== undefined && now.locked.packages.length > 0) c.notes.push("The earlier report does not say what the lockfiles install, so a new package would go unnoticed");
  for (const list of [c.added, c.gone]) list.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  return c;
}

/** What the lockfiles install now and did not then. One package in another version counts as added and as gone. */
function comparePackages(c: Comparison, then: LockedPackages, now: LockedPackages): void {
  const [old, recent] = [new Set(then.packages), new Set(now.packages)];
  const isUnknown = (p: string) => p.endsWith(` from ${UNKNOWN}`);
  // Some lockfiles name no address for any package. One that did, and has such a package now, is another matter.
  const hadUnknown = then.packages.some(isUnknown);
  const added = now.packages.filter((p) => !old.has(p));
  const passedOver = hadUnknown ? added.filter(isUnknown) : [];
  c.packages = {
    added: added.filter((p) => !hadUnknown || !isUnknown(p)),
    gone: then.packages.filter((p) => !recent.has(p)),
    notRead: Object.fromEntries(Object.entries(now.notRead).filter(([file]) => !Object.hasOwn(then.notRead, file)))
  };
  if (passedOver.length > 0) c.notes.push(`The lockfiles do not say where ${passedOver.length} of the new packages come from, as they did not for others then, so these were not read: ${few(passedOver.map((p) => partsOf(p).name))}`);
  const neither = Object.entries(now.notRead).filter(([file]) => Object.hasOwn(then.notRead, file));
  if (neither.length > 0) c.notes.push(`A new package would go unnoticed in ${few(neither.map(([file, reason]) => `${file} (${reason})`))}`);
}

const few = (names: string[]) => [...new Set(names)].slice(0, 5).join(", ") + (new Set(names).size > 5 ? ", …" : "");

/** A finding, and what a package installs, fit to be shown. */
export const maskedFinding = (f: Finding): Finding => ({ ...f, title: withoutLogins(f.title), message: withoutLogins(f.message), ...(f.snippet === undefined ? {} : { snippet: excerpt(f.snippet) }) });
export const masked = (dependencies: Record<string, string>) => Object.fromEntries(Object.entries(dependencies).map(([name, wanted]) => [name, withoutLogins(wanted)]));

/** The dependencies that are not in the other list. One that comes from elsewhere than the registry has to be there just like that. */
function without(list: Record<string, string>, other: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(list).filter(([name, wanted]) => !Object.hasOwn(other, name) || (/[:/@]/.test(wanted) && other[name] !== wanted)));
}

/** The reason of a layer that the user did not ask for. */
export const LEFT_OUT = "left out as asked";

/** Why a gate should not open: something came up that is this severe or worse, or could hide in a layer that has no result any more. */
export function whatIsNew({ added, lost, dependencies, packages }: Comparison, atLeast: Severity): string[] {
  const counts = (f: Finding) => SEVERITIES.indexOf(f.severity) <= SEVERITIES.indexOf(atLeast);
  const level = `${atLeast}${atLeast === "critical" ? "" : " or worse"}`;
  const count = added.filter(counts).length;
  const read = [...(dependencies?.read ?? []), ...(packages?.read ?? [])];
  const files = packages?.read === undefined ? [] : Object.keys(packages.notRead);
  const names = (list: DependencyReport[]) => few(list.map((d) => d.name));
  const which = (list: DependencyReport[]) => (list.every((d) => d.replaces === undefined) ? "new" : list.every((d) => d.replaces !== undefined) ? "updated" : "new or updated");
  const bad = read.filter((d) => d.findings.some(counts));
  const unread = read.filter((d) => !bad.includes(d) && d.unreadBefore !== true && (d.status === "error" || d.status === "ungraded"));
  return [
    ...(count > 0 ? [`${count} new finding${count === 1 ? " is" : "s are"} ${level}`] : []),
    ...(bad.length > 0 ? [`a${which(bad) === "updated" ? "n" : ""} ${which(bad)} dependency has findings that are ${level}: ${names(bad)}`] : []),
    ...(unread.length > 0 ? [`something new could hide in ${which(unread)} dependencies that were not read in full: ${names(unread)}`] : []),
    ...(files.length > 0 ? [`a new package could hide in lockfiles that were not read: ${few(files)}`] : []),
    ...(lost.length > 0 ? [`something new could hide in what was not read this time: ${lost.join(", ")}`] : [])
  ];
}

export function difference(before: Finding[], now: Finding[], byFile: boolean): Difference {
  // `1.2.3 is 25 hours old` says the same the next day. What a benchmark says about a failed check holds the answer that it got.
  const about = (f: Finding) => (byFile ? [f.severity, f.rule, f.title, f.file === undefined ? f.message.replace(/\d+/g, "#") : f.message.replace(/`[\w$]{1,3}`/g, "`_`")] : [f.severity, f.rule]);
  const first = pairUp(before, now, (f) => JSON.stringify([...about(f), nameOf(f.file), isAside(f)]), matchPlaces);
  if (![...first.added, ...first.gone].every((f) => f.snippet !== undefined)) return first;
  // The same code in a file of the same name has only moved to another folder.
  return pairUp(first.gone, first.added, (f) => JSON.stringify([...about(f), nameOf(f.file?.split("/").at(-1)).replace(/\.\w+$/, ""), codeOf(f)]), matchMoved);
}

/** In tests or examples, and nowhere else. */
const isAside = (f: Finding) => f.file !== undefined && [f.file, ...(f.alsoAt ?? []).map((p) => p.file)].every((file) => markOf(file) !== undefined);

interface Difference {
  added: Finding[];
  gone: Finding[];
}

function pairUp(before: Finding[], now: Finding[], key: (f: Finding) => string, match: (before: Finding[], now: Finding[]) => Difference): Difference {
  const groups = new Map<string, [Finding[], Finding[]]>();
  [before, now].forEach((findings, side) => {
    for (const f of findings) {
      const group = groups.get(key(f)) ?? [[], []];
      groups.set(key(f), group);
      group[side].push(f);
    }
  });
  const all = [...groups.values()].map((g) => match(...g));
  return { added: all.flatMap((d) => d.added), gone: all.flatMap((d) => d.gone) };
}

const matchAny = (before: Finding[], now: Finding[]): Difference => ({ added: now.slice(before.length), gone: before.slice(now.length) });

/** Code that comes out of the tests can run from now on, so it counts as new there. Any other move changes nothing. */
function matchMoved(before: Finding[], now: Finding[]): Difference {
  const split = (findings: Finding[]) => [findings.filter((f) => !isAside(f)), findings.filter(isAside)];
  const [[used, aside], [usedNow, asideNow]] = [split(before), split(now)];
  const inUse = matchAny(used, usedNow);
  const rest = matchAny([...aside, ...inUse.gone], asideNow);
  return { added: [...inUse.added, ...rest.added], gone: rest.gone };
}

/** Findings that only differ in their place, or in the line of code there when both reports show it. */
function matchPlaces(before: Finding[], now: Finding[]): Difference {
  if ([...before, ...now].every((f) => f.snippet !== undefined)) return pairUp(before, now, codeOf, matchAny);
  // Without the code only their number counts. What was put in moves the lines below it, and leaves those above.
  const byLine = (a: Finding, b: Finding) => (a.line ?? 0) - (b.line ?? 0);
  const [old, recent] = [[...before].sort(byLine), [...now].sort(byLine)];
  const shared = Math.min(old.length, recent.length);
  let same = 0;
  while (same < shared && old[same].line === recent[same].line) same++;
  return { added: recent.slice(same, recent.length - shared + same), gone: old.slice(same, old.length - shared + same) };
}

const LARGEST = 256 * 1024 * 1024;

/** An earlier JSON report. Undefined when the file is something else, such as a configuration to read. Another tool may have cut or changed it. */
export function readReport(file: string): SuiteReport | undefined {
  if (!/\.json$/i.test(file) || fs.statSync(file, { throwIfNoEntry: false })?.isFile() !== true) return undefined;
  const damaged = (why: string) => new UsageError(`Cannot compare with ${file}: ${why}`);
  if (fs.statSync(file).size > LARGEST) throw damaged("it is too large");
  const text = fs.readFileSync(file, "utf8");
  const isOurs = /^\s*\{[^{}[\]]{0,300}"(?:tool|name)"\s*:\s*"ai-sec-suite"|^\s*\{\s*"\$schema"[^]{0,300}"name": "ai-sec-suite"/.test(text);
  let report: Partial<SuiteReport> | null;
  try {
    report = JSON.parse(text) as Partial<SuiteReport> | null;
  } catch {
    if (isOurs) throw damaged("it is not complete");
    return undefined;
  }
  if (!isOurs || report === null) return undefined;
  if (report.tool !== "ai-sec-suite" || report.schemaVersion !== 1) throw damaged("only the JSON report of this version can be read, and no SARIF");
  const isText = (...values: unknown[]) => values.every((v) => typeof v === "string");
  const isFinding = (f: Finding | null) =>
    f !== null && isText(f.rule, f.title, f.message, f.file ?? "", f.snippet ?? "") && SEVERITIES.includes(f.severity) && (f.line === undefined || typeof f.line === "number");
  const isLayer = (l: LayerReport | null) => l !== null && isText(l.id, l.status, l.toolVersion ?? "") && Array.isArray(l.findings) && l.findings.every(isFinding);
  const { score } = report.summary ?? {};
  const isLocked = (l: Partial<LockedPackages> | undefined) => l === undefined || (l !== null && Array.isArray(l.packages) && l.packages.every((p) => typeof p === "string" && partsOf(p).name !== undefined) && typeof l.notRead === "object" && isList(l.notRead));
  const isList = (d: unknown) => d === undefined || (typeof d === "object" && d !== null && isText(...Object.values(d)));
  if (!isText(report.timestamp, report.verdict, report.target ?? "", report.resolved ?? "") || (score !== null && typeof score !== "number") || !isList(report.dependencies) || !isLocked(report.locked) || !Array.isArray(report.layers) || !report.layers.every(isLayer)) throw damaged("it is damaged");
  return report as SuiteReport;
}
