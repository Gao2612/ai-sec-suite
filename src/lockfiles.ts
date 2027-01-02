import fs from "node:fs";
import path from "node:path";
import { object } from "./bundle.js";
import { withoutLogins } from "./excerpt.js";
import type { LockedPackages } from "./types.js";

/** Not the project's own. */
const PASSED_OVER = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "site-packages", ".tox"]);
const LARGEST = 64 * 1024 * 1024;
/** One address in a lockfile. A longer one could differ behind the part that is shown. */
const LONGEST = 1000;

const READERS: Record<string, (text: string) => string[]> = {
  "package-lock.json": readNpm,
  "npm-shrinkwrap.json": readNpm,
  "yarn.lock": readYarn,
  "uv.lock": readUv,
  "poetry.lock": readPoetry
};
/** These do not say which registry a package comes from, or are rare. */
const OTHERS = /^(?:pnpm-lock\.yaml|bun\.lockb?|deno\.lock|Pipfile\.lock|pdm\.lock|pylock(?:\.[^.]+)?\.toml)$/;

/** How many new ones are read. Nineteen out of twenty updates bring fewer than half of that. */
export const MOST_LOCKED = 200;
export const TOO_MANY = `only the first ${MOST_LOCKED} are read`;

/** Where a package comes from when the lockfile does not say. */
export const UNKNOWN = "?";

/** `npm:name@1.2.3` for one of the public registry, and `npm:name@1.2.3 from <address>` for any other. */
function entry(registry: "npm" | "pypi", name: string, version: string | undefined, from?: string): string {
  const fits = registry === "npm" ? /^(?:@[\w.~-]{1,100}\/)?[\w.~-]{1,214}$/ : /^[a-z\d](?:[\w.-]{0,200}[a-z\d])?$/i;
  if (!fits.test(name) || (version !== undefined && !/^[\w.+!-]{1,200}$/.test(version))) throw new Error("it holds something that is no name or version of a package");
  if (version === undefined && from === undefined) from = UNKNOWN;
  if (from !== undefined && from.length > LONGEST) throw new Error("it holds an address that is too long");
  return `${registry}:${name}${version === undefined ? "" : `${registry === "npm" ? "@" : "=="}${version}`}${from === undefined ? "" : ` from ${withoutLogins(from).replace(/\s/g, "%20")}`}`;
}

const text = (value: unknown): string | undefined => {
  if (value !== undefined && typeof value !== "string") throw new Error("it is not written the way npm writes it");
  return value;
};

/** The name and the version in an address of the public registry. Yarn has a name of its own for the same one. */
function onNpm(address: string): { name: string; version: string } | undefined {
  const [, owner, file] = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/([^?#\s]{1,400}?)\/-\/([^/?#\s]{1,400})\.tgz(?:[?#]|$)/.exec(address) ?? [];
  const name = owner?.replace(/%40/, "@").replace(/%2f/i, "/");
  const start = `${name?.split("/").at(-1)}-`;
  return name !== undefined && file.startsWith(start) ? { name, version: file.slice(start.length) } : undefined;
}

/** The address, unless it is that of this very package on the public registry. */
function notFromNpm(name: string, version: string | undefined, resolved: string | undefined): string | undefined {
  if (resolved === undefined || resolved === "") return UNKNOWN;
  const there = onNpm(resolved);
  if (there?.name === name && there.version === version) return undefined;
  // Behind an archive stands a checksum, and behind a repository the commit.
  return resolved.replace(/(\.(?:tgz|tar\.gz|tar))#.*$/s, "$1");
}

/** This list has the address of such a package in the place of its version. */
const withoutVersion = (locked: string) => locked.replace(/^(npm:@?[^@\s]+)@\S+(?= from )/, "$1");

function readNpm(source: string): string[] {
  let lock: Record<string, unknown>;
  try {
    lock = object(JSON.parse(source));
  } catch {
    throw new Error("it is no valid JSON");
  }
  const found: string[] = [];
  const bundled: string[] = [];
  if (lock.packages !== undefined) {
    const packages = object(lock.packages);
    for (const [key, value] of Object.entries(packages)) {
      const at = key.lastIndexOf("node_modules/");
      // The project itself and its workspaces.
      if (at < 0) continue;
      const e = object(value);
      const [installed, version, resolved] = [key.slice(at + 13), text(e.version), text(e.resolved)];
      const name = text(e.name) ?? installed;
      if (e.link === true && !/^[a-z+]+:/i.test(resolved ?? "")) continue;
      // It comes along in the archive of the package above it.
      const above = object(packages[key.slice(0, at).replace(/\/$/, "")]);
      if (e.inBundle === true && resolved === undefined && at > 0 && (above.bundleDependencies !== undefined || above.inBundle === true)) {
        bundled.push(entry("npm", name, version, UNKNOWN));
        continue;
      }
      found.push(entry("npm", name, version, notFromNpm(name, version, resolved)));
    }
  }
  // For npm up to version 6. Most files with the list above have none, and one that has both has to name the same.
  const known = new Set([...found.map(withoutVersion), ...bundled]);
  const left = [{ tree: object(lock.dependencies), inside: false }];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    for (const [installed, value] of Object.entries(next.tree)) {
      const e = object(value);
      const written = text(e.version) ?? "";
      if (e.dependencies !== undefined) left.push({ tree: object(e.dependencies), inside: true });
      if (e.bundled === true && next.inside && typeof e.resolved !== "string" && lock.packages === undefined) continue;
      const [, alias, aliased] = /^npm:((?:@[^/@]{1,100}\/)?[^/@]{1,214})@([^@]{1,200})$/.exec(written) ?? [];
      const [name, version] = [alias ?? installed, aliased ?? written];
      // A folder of the project.
      if (/^file:/.test(version) && !/\.(?:tgz|tar\.gz|tar)$/i.test(version)) continue;
      const there = onNpm(version);
      // `false` stands for a package that comes along in another one.
      const resolved = e.resolved === false ? undefined : text(e.resolved);
      const locked = there?.name === name ? entry("npm", name, there.version) : /[:/]/.test(version) ? entry("npm", name, undefined, notFromNpm(name, undefined, version)) : entry("npm", name, version || undefined, notFromNpm(name, version, resolved));
      if (!known.has(locked)) found.push(locked);
    }
  }
  return found;
}

/** The format of Yarn 1. Later versions write another one that does not name the registry. */
function readYarn(source: string): string[] {
  if (/^__metadata:/m.test(source)) throw new Error("only those of Yarn 1 are read");
  const strange = new Error("it is not written the way Yarn writes it");
  const found: string[] = [];
  let open: { pattern: string; version?: string; resolved?: string } | undefined;
  const close = () => {
    if (open === undefined) return;
    const [, installed, range] = /^((?:@[^/@]{1,100}\/)?[^/@]{1,214})@(.*)$/.exec(open.pattern) ?? [];
    if (installed === undefined || open.version === undefined) throw strange;
    const name = /^npm:((?:@[^/@]{1,100}\/)?[^/@]{1,214})(?:@|$)/.exec(range)?.[1] ?? installed;
    // A folder of the project.
    if (open.resolved === undefined && /^(?:file:|link:|\.{0,2}\/)/.test(range) && !/\.(?:tgz|tar\.gz|tar)$/i.test(range)) return;
    found.push(entry("npm", name, open.version, notFromNpm(name, open.version, open.resolved)));
  };
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    if (/^\S/.test(line)) {
      close();
      const [, quoted, bare] = /^(?:"([^"\\]{1,1000})"|([^\s",:]{1,1000}))(?:, |:$)/.exec(line) ?? [];
      if ((quoted ?? bare) === undefined || !line.endsWith(":")) throw strange;
      open = { pattern: quoted ?? bare };
      continue;
    }
    const [, key, value] = /^ {2}"?(version|resolved)"?:? "?([^"\s\\]+)"?$/.exec(line) ?? [];
    if (key === undefined) {
      if (!/^ {2,}(?:"[^"\\]*"|[^\s"\\:]+)(?::| \S)/.test(line) || /^ {2}"?(?:version|resolved)\b/.test(line)) throw strange;
      continue;
    }
    if (open === undefined || open[key as "version" | "resolved"] !== undefined) throw strange;
    open[key as "version" | "resolved"] = value;
  }
  close();
  return found;
}

/**
 * The packages in a TOML file, the lines of each. Only the one way to write
 * them that uv and Poetry use is read, since one that is written differently
 * would be passed over, and installed all the same.
 */
function blocksOf(source: string): string[][] {
  const strange = new Error("it is not written the way its program writes it");
  const blocks: string[][] = [];
  let open: string[] | undefined;
  for (const line of source.split(/\r?\n/)) {
    if (line === "[[package]]") {
      blocks.push((open = []));
      continue;
    }
    if (line.includes('"""') || line.includes("'''") || /^\s*package\s*[.=]/.test(line)) throw strange;
    const quoted = /^\s*(["'])([^"']*)\1\s*[.=]/.exec(line)?.[2];
    if (quoted !== undefined && (quoted.includes("\\") || /^(?:package|name|version|source)$/.test(quoted))) throw strange;
    if (/^\s*\[/.test(line) && !/^\s*\[[\s\]]*,?$/.test(line)) {
      if (!/^\[\[?[\w-]+(?:\.(?:[\w-]+|"[^"\\]*"))*\]\]?$/.test(line) || line.includes('."source"')) throw strange;
      if (!/^\[\[?package\./.test(line)) open = undefined;
    }
    open?.push(line);
  }
  return blocks;
}

const valueOf = (lines: string[], key: string): string | undefined => lines.map((l) => (l.startsWith(`${key} = "`) && l.endsWith('"') ? l.slice(key.length + 4, -1) : undefined)).find((v) => v !== undefined);
const isPypi = (url: string) => /^https:\/\/pypi\.org\/simple\/?$/.test(url);
const sameName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

function headOf(lines: string[]): { name: string; version?: string } {
  const own = lines.slice(0, lines.findIndex((l) => l.startsWith("[")) >>> 0);
  const name = valueOf(own, "name");
  if (name === undefined) throw new Error("it holds a package without a name");
  return { name, version: valueOf(own, "version") };
}

function readUv(source: string): string[] {
  return blocksOf(source).flatMap((lines) => {
    const { name, version } = headOf(lines);
    const [, kind, from] = lines.map((l) => /^source = \{ (\w+) = "([^"\\]*)"/.exec(l)).find((m) => m !== null) ?? [];
    if (kind === undefined) throw new Error("it does not say where a package comes from");
    // The project itself and its folders.
    if (/^(?:virtual|editable|directory)$/.test(kind)) return [];
    if (kind !== "registry" || !isPypi(from)) return [entry("pypi", name, version, from)];
    // uv takes the files from the addresses in here, whatever the registry is.
    for (const line of lines) {
      if (/\\|:\/\/|\bpath["']?\s{0,9}=/.test(line.replace(/\burl = "[^"\\]*"|\bsource = \{ \w+ = "[^"\\]*"/g, ""))) throw new Error("it is not written the way uv writes it");
      for (const [, url] of line.matchAll(/\burl = "([^"]*)"/g)) {
        const file = /^https:\/\/files\.pythonhosted\.org\/[^?#]*\/([^/?#]+)$/.exec(url)?.[1];
        if (file === undefined || !sameName(file).startsWith(sameName(`${name}-${version}`))) return [entry("pypi", name, version, url)];
      }
    }
    return [entry("pypi", name, version)];
  });
}

function readPoetry(source: string): string[] {
  return blocksOf(source).flatMap((lines) => {
    const { name, version } = headOf(lines);
    if (lines.some((l) => /^\s*source\s*[.=]/.test(l))) throw new Error("it is not written the way Poetry writes it");
    const at = lines.indexOf("[package.source]");
    // It is only named when it is not PyPI.
    if (at < 0) return [entry("pypi", name, version)];
    const [type, url, commit] = ["type", "url", "resolved_reference"].map((key) => valueOf(lines.slice(at), key));
    if (type === "directory") return [];
    if (url === undefined) throw new Error("it does not say where a package comes from");
    return [type === "legacy" && isPypi(url) ? entry("pypi", name, version) : entry("pypi", name, version, `${url}${commit === undefined ? "" : `#${commit}`}`)];
  });
}

/** The parts of an entry. */
export function partsOf(locked: string): { registry: "npm" | "pypi"; name: string; version: string; from?: string } {
  const [, registry, name, version = "", from] = /^(npm|pypi):(@?[^@\s=]+)(?:(?:@|==)(\S+))?(?: from (\S+))?$/.exec(locked) ?? [];
  return { registry: registry as "npm" | "pypi", name, version, from };
}

/** What the lockfiles of a project install. */
export function readLockfiles(root: string, exclude: string[] = []): LockedPackages {
  const left = exclude.map((e) => e.replace(/\\/g, "/").replace(/^\.\/|\/+$/g, "")).filter((e) => e !== "");
  const packages = new Set<string>();
  const notRead: Record<string, string> = {};
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true });
    } catch (err) {
      if (folder === "") throw err;
      notRead[folder] = "it could not be opened";
      continue;
    }
    for (const e of entries) {
      const name = folder === "" ? e.name : `${folder}/${e.name}`;
      if (PASSED_OVER.has(e.name) || left.includes(name) || left.includes(e.name)) continue;
      if (e.isDirectory()) folders.push(name);
      const read = Object.hasOwn(READERS, e.name) ? READERS[e.name] : undefined;
      if (e.isDirectory() || (read === undefined && !OTHERS.test(e.name))) continue;
      try {
        if (read === undefined) throw new Error("this kind of lockfile is not read");
        const full = path.join(root, name);
        if (!e.isFile()) throw new Error("it is no regular file");
        if (fs.statSync(full).size > LARGEST) throw new Error("it is too large");
        for (const p of read(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, ""))) packages.add(p);
      } catch (err) {
        notRead[name] = err instanceof Error ? err.message : String(err);
      }
    }
  }
  return { packages: [...packages].sort(), notRead };
}

// Started as `lockfiles.js <folder> <what to leave out>... --format json --output <file>`.
if (process.argv[1] !== undefined && path.basename(process.argv[1]) === "lockfiles.js" && process.argv.at(-2) === "--output") {
  fs.writeFileSync(process.argv.at(-1) as string, JSON.stringify(readLockfiles(process.argv[2], process.argv.slice(3, -4))));
}
