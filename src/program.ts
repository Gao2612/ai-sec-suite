import path from "node:path";
import { clean, dependencyOf, object, SOURCE, strings, type Started } from "./bundle.js";
import { CODE } from "./unpack.js";

type Files = ReadonlyMap<string, { data: Buffer }>;

/**
 * What an npm package starts, by its package.json: the commands it installs,
 * and what an `import` of it loads. `packed` says that the files are the ones
 * that get installed, and not sources that are still to be built.
 */
export function readPackage(files: Files, packed: boolean): Started {
  const p = packageJson(files);
  const found = new Finds(files);
  const bin = typeof p.bin === "string" ? [p.bin] : strings(Object.values(object(p.bin)));
  const folder = object(p.directories).bin;
  for (const name of bin.map(clean)) {
    if (files.has(name)) found.see(name);
    else if (packed) found.unread.set(name, "not in the package");
  }
  if (p.bin === undefined && typeof folder === "string") for (const f of files.keys()) if (f.startsWith(`${clean(folder)}/`)) found.see(f);
  const exported = object(p.exports)["."] ?? p.exports;
  for (const name of [...strings([p.main]), ...targets(exported)]) {
    const file = resolve(files, clean(name));
    if (file !== undefined && !DATA.test(file)) found.see(file);
  }
  return found.result();
}

/** What a Python package starts: the commands that pip puts on the path. Only a built package, a wheel, has the list. */
export function readWheel(files: Files): Started {
  const found = new Finds(files);
  // pip sorts these folders into its own.
  const placed = new Map<string, string>();
  for (const name of files.keys()) {
    const [, kind, rest] = /^[^/]+\.data\/(purelib|platlib|scripts)\/(.+)$/.exec(name) ?? [undefined, "purelib", name];
    if (kind === "scripts") found.see(name);
    // A compiled module says in its name which Python it is for.
    else placed.set(rest.replace(/(?:\.[^./]+)?\.(?:so|pyd)$/, ".so"), name);
  }
  for (const module of commands(textOf(files, /^[^/]+\.dist-info\/entry_points\.txt$/))) {
    const at = module.replaceAll(".", "/");
    const file = [`${at}.py`, `${at}/__init__.py`, `${at}.so`, `${at}/__init__.so`].map((f) => placed.get(f)).find((f) => f !== undefined);
    if (file !== undefined) found.see(file);
    else found.unread.set(module.slice(0, 200), "not in the package");
  }
  return found.result();
}

/**
 * What a Python source package starts once pip has built it, by the list that
 * setuptools leaves in it and by its pyproject.toml. The build moves files, so
 * a module is looked for in every folder.
 */
export function readSource(files: Files): Started {
  const found = new Finds(files);
  const targets = [...textsOf(files, /\.egg-info\/entry_points\.txt$/).flatMap(commands), ...projectCommands(textOf(files, /^pyproject\.toml$/))];
  if (targets.length === 0) return found.result();
  const byEnd = new Map<string, string>();
  for (const name of files.keys()) {
    if (!/\.(?:pyx?|so|pyd)$/.test(name)) continue;
    const parts = name.split("/");
    for (let i = parts.length - 1; i >= 0 && i > parts.length - 20; i--) {
      const end = parts.slice(i).join("/");
      if (!byEnd.has(end)) byEnd.set(end, name);
    }
  }
  for (const module of new Set(targets)) {
    const at = module.replaceAll(".", "/");
    const file = [`${at}.py`, `${at}/__init__.py`, `${at}.pyx`, `${at}.so`, `${at}.pyd`].map((f) => byEnd.get(f)).find((f) => f !== undefined);
    if (file === undefined) found.unread.set(module.slice(0, 200), "not in the package");
    // The scanner says of Cython itself that it did not read it.
    else if (!file.endsWith(".pyx")) found.see(file);
  }
  return found.result();
}

/** The modules behind the commands in an entry_points.txt. */
function commands(text: string): string[] {
  let inside = false;
  return text.split(/\r?\n/).flatMap((line) => {
    const section = /^\s*\[([^\]]*)\]/.exec(line)?.[1];
    if (section !== undefined) inside = /^(?:console|gui)_scripts$/i.test(section.trim());
    const [name, target = ""] = line.split("=", 2);
    return !inside || name.trim() === "" || /^\s*[#;]/.test(name) ? [] : moduleOf(target);
  });
}

/** The same from a pyproject.toml. This reads the few ways in which commands are written there, and not all of TOML. */
export function projectCommands(text: string): string[] {
  let table = "";
  return text.replace(/("""|''')[^]*?\1/g, '""').split(/\r?\n/).flatMap((line) => {
    const header = /^\s*\[([^[\]]+)\]/.exec(line)?.[1];
    if (header !== undefined) table = `${header}.`;
    const at = line.indexOf("=");
    if (header !== undefined || at < 0 || /^\s*#/.test(line)) return [];
    const [, command] = /^(?:project\.(?:gui-)?scripts|tool\.poetry\.scripts)(\..+)?$/.exec(`${table}${line.slice(0, at)}`.replace(/[\s"']/g, "")) ?? [undefined, null];
    if (command === null) return [];
    const value = line.slice(at + 1).trim();
    const texts = value.startsWith("{") ? [...value.matchAll(/(?<![\w-])([\w-]+)["']?\s*=\s*["']([^"']*)["']/g)].filter(([, key]) => command === undefined || /^(?:reference|callable)$/.test(key)).map(([, , t]) => t) : [/^["']([^"']*)["']/.exec(value)?.[1] ?? ""];
    return texts.flatMap(moduleOf);
  });
}

/** `tidy.cli` in `tidy.cli:main [extra]`. A name that Python cannot import is given as it is. */
function moduleOf(target: string): string[] {
  return /^[\w.-]+/.exec(target.trim()) ?? [];
}

/** What a package installs, when it holds no code of its own. Then nothing was read, and its name says nothing about it. */
export function installsOnly(files: Files): string[] {
  // setup.py only says how to install it.
  for (const name of files.keys()) if ((CODE.test(name) && name !== "setup.py" && !name.includes("node_modules/")) || /\.(?:so|pyd|dll|dylib|node|exe|wasm)$/i.test(name)) return [];
  const p = packageJson(files);
  const names = [...Object.keys(object(p.dependencies)), ...Object.keys(object(p.optionalDependencies))];
  names.push(...requirementsIn(textOf(files, METADATA)));
  return [...new Set(names.flatMap((n) => /^(?:@[\w.~-]+\/)?\w[\w.~-]*/.exec(n)?.[0].slice(0, 200) ?? []))];
}

/**
 * What gets installed along with a package, each with the version it asks for.
 * Left out is what the package brings along, and what it only offers as an
 * option. Undefined when a source archive leaves the answer to its build.
 */
export function dependenciesOf(files: Files): Record<string, string> | undefined {
  const found = new Map<string, Set<string>>();
  const p = packageJson(files);
  const optional = object(p.peerDependenciesMeta);
  const peers = Object.entries(object(p.peerDependencies)).filter(([name]) => object(optional[name]).optional !== true);
  for (const [name, wanted] of [...peers, ...Object.entries(object(p.dependencies)), ...Object.entries(object(p.optionalDependencies))]) {
    if (!files.has(`node_modules/${name}/package.json`)) found.set(name, new Set([String(wanted)]));
  }
  const add = (line: string) => {
    const [, name, wanted] = /^([\w.-]+)\s*(.*)$/.exec(line) ?? [];
    if (name === undefined) return;
    const key = name.toLowerCase().replace(/[-_.]+/g, "-");
    // The same one can be there again for another system or another Python.
    found.set(key, (found.get(key) ?? new Set()).add(wanted));
  };
  const texts = textsOf(files, METADATA);
  texts.flatMap(requirementsIn).forEach(add);
  if (files.has("PKG-INFO") && !texts.some((text) => /^Requires-Dist:/im.test(headOf(text)))) {
    const lists = textsOf(files, /(?:^|\/)[^/]+\.egg-info\/requires\.txt$/);
    lists.flatMap(listed).forEach(add);
    if (lists.length === 0 && texts.some((text) => /^Dynamic:\s*Requires-Dist\s*$/im.test(headOf(text)))) return undefined;
  }
  return Object.fromEntries([...found].map(([name, wanted]) => [name, [...wanted].join(" | ")]));
}

const METADATA = /^(?:[^/]+\.dist-info\/METADATA|PKG-INFO)$/;

/** The fields in front of the description. One can go on in the next line. */
const headOf = (metadata: string) => metadata.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n(?=[ \t])/g, "");

/** What a Python package asks for, without what it only offers as an option. */
export function requirementsIn(metadata: string): string[] {
  return [...headOf(metadata).matchAll(/^Requires-Dist:(.*)$/gim)].map(([, line]) => line.trim()).filter((line) => !isOption(split(line)[1]));
}

/** The same from a requires.txt, where `[dev]` stands above an option and `[:python_version < "4"]` only above a condition. */
function listed(text: string): string[] {
  let [option, condition] = ["", ""];
  return text.split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim();
    const heading = /^\[([^:]*?)(?::(.*))?\]$/.exec(line);
    if (heading !== null) [option, condition] = [heading[1].trim(), heading[2]?.trim() ?? ""];
    if (heading !== null || option !== "" || line === "" || line.startsWith("#")) return [];
    const [what, own] = split(line);
    const both = own !== "" && condition !== "" ? `(${own}) and (${condition})` : own || condition;
    return isOption(both) ? [] : [both === "" ? what : `${what}${what.includes("@") ? " " : ""}; ${both}`];
  });
}

/** A requirement and its condition. In an address, a semicolon only ends it behind a space. */
function split(line: string): [string, string] {
  const at = /^[\w.-]+\s*(?:\[[^\]]*\]\s*)?@/.test(line) ? line.search(/\s;/) : line.indexOf(";");
  return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at).replace(/^\s*;\s*/, "")];
}

/**
 * Whether a condition can only be met by asking for an extra, as in
 * `extra == "ai"`. Any other part of it may hold somewhere, and so may one
 * that cannot be read.
 */
function isOption(condition: string): boolean {
  const tokens = condition.match(/[()]|"[^"]*"|'[^']*'|[<>=!~]+|[^\s()"'<>=!~]+/g) ?? [];
  let i = 0;
  const all = (depth: number): boolean => {
    let can = one(depth);
    while (tokens[i] === "and") can = (i++, one(depth)) && can;
    return can;
  };
  const any = (depth: number): boolean => {
    let can = all(depth);
    while (tokens[i] === "or") can = (i++, all(depth)) || can;
    return can;
  };
  const one = (depth: number): boolean => {
    if (depth > 50) throw new Error("nested too deeply");
    if (tokens[i] === "(") {
      i++;
      const can = any(depth + 1);
      if (tokens[i++] !== ")") throw new Error("not closed");
      return can;
    }
    const start = i;
    while (i < tokens.length && !/^(?:[()]|and|or)$/.test(tokens[i])) i++;
    const [left, is, right, ...rest] = tokens.slice(start, i);
    const asked = left === "extra" ? right : right === "extra" ? left : undefined;
    return !(rest.length === 0 && is === "==" && asked !== undefined && /^(["']).+\1$/.test(asked));
  };
  try {
    return condition !== "" && !any(0) && i === tokens.length;
  } catch {
    return false;
  }
}

function textOf(files: Files, name: RegExp): string {
  return textsOf(files, name)[0] ?? "";
}

function textsOf(files: Files, name: RegExp): string[] {
  return [...files].flatMap(([file, { data }]) => (name.test(file) ? [data.toString("utf8")] : []));
}

/**
 * What the code that is read loads by a path of its own, but would be passed
 * over: the scanner takes a minified file or one in node_modules for the work
 * of someone else.
 */
export function readLoads(files: Files, dependency: (file: string) => string | undefined): Started {
  const found = new Finds(files);
  for (const [name, { data }] of files) {
    if (!/\.[cm]?[jt]sx?$/i.test(name) || MINIFIED.test(name) || dependency(name) !== undefined) continue;
    for (const [, target] of data.toString("latin1").matchAll(/\b(?:from|import|require)\s{0,9}\(?\s{0,9}["'`](\.{1,2}\/[^"'`\r\n]{1,300})["'`]/g)) {
      const file = resolve(files, path.posix.join(path.posix.dirname(name), target));
      if (file !== undefined && !DATA.test(file)) found.see(file);
    }
  }
  return found.result();
}

/** npm reads past a byte order mark, so a package cannot hide what it is behind one. */
export function packageJson(files: Files): Record<string, unknown> {
  try {
    return object(JSON.parse((files.get("package.json")?.data.toString("utf8") ?? "").replace(/^\uFEFF/, "")));
  } catch {
    return {};
  }
}

const MINIFIED = /\.min\.[cm]?js$/i;
/** Loading one of these runs no code. */
const DATA = /\.(?:json5?|css|s[ac]ss|less|html?|svg|png|jpe?g|gif|webp|woff2?|mdx?|ya?ml|wasm)$|\.d\.[cm]?ts$/i;

class Finds {
  readonly starts = new Set<string>();
  readonly unread = new Map<string, string>();

  constructor(private readonly files: Files) {}

  see(file: string): void {
    this.starts.add(file);
    if (MINIFIED.test(file)) this.unread.set(file, "minified");
    // The scanner reads a program without an ending when its first line says what runs it.
    else if (!SOURCE.test(file) && !(path.posix.extname(file) === "" && /^#!.*\b(?:node|bun|deno|python[\d.]*|(?:ba|z|da|k)?sh)\b/.test(this.files.get(file)?.data.toString("latin1", 0, 200) ?? ""))) this.unread.set(file, "not a source file");
  }

  result(): Started {
    return { starts: [...this.starts], unread: [...this.unread].map(([file, reason]) => ({ file, reason })) };
  }
}

/** The file that Node takes for a path: as it is, with an ending, or the index of a folder. */
function resolve(files: Files, name: string): string | undefined {
  return ["", ".js", ".json", ".node", "/index.js"].map((end) => path.posix.normalize(name + end)).find((f) => files.has(f));
}

/** Every file that Node could pick for an import, whatever the conditions. Browsers have their own. */
function targets(exported: unknown): string[] {
  if (typeof exported === "string") return [exported];
  if (Array.isArray(exported)) return exported.flatMap(targets);
  return Object.entries(object(exported)).flatMap(([key, value]) => (key.startsWith(".") || key === "types" || key === "browser" ? [] : targets(value)));
}
