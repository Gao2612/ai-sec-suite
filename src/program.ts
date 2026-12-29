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
  let commands = false;
  for (const line of textOf(files, /^[^/]+\.dist-info\/entry_points\.txt$/).split(/\r?\n/)) {
    const section = /^\s*\[([^\]]*)\]/.exec(line)?.[1];
    if (section !== undefined) commands = /^(?:console|gui)_scripts$/i.test(section.trim());
    const [name, target = ""] = line.split("=", 2);
    const module = /^[\w.]+/.exec(target.trim())?.[0];
    if (!commands || name.trim() === "" || /^\s*[#;]/.test(name) || module === undefined) continue;
    const at = module.replaceAll(".", "/");
    const file = [`${at}.py`, `${at}/__init__.py`, `${at}.so`, `${at}/__init__.so`].map((f) => placed.get(f)).find((f) => f !== undefined);
    if (file !== undefined) found.see(file);
    else found.unread.set(module.slice(0, 200), "not in the package");
  }
  return found.result();
}

/** What a package installs, when it holds no code of its own. Then nothing was read, and its name says nothing about it. */
export function installsOnly(files: Files): string[] {
  // setup.py only says how to install it.
  for (const name of files.keys()) if ((CODE.test(name) && name !== "setup.py" && !name.includes("node_modules/")) || /\.(?:so|pyd|dll|dylib|node|exe|wasm)$/i.test(name)) return [];
  const p = packageJson(files);
  const names = [...Object.keys(object(p.dependencies)), ...Object.keys(object(p.optionalDependencies))];
  for (const line of textOf(files, /^(?:[^/]+\.dist-info\/METADATA|PKG-INFO)$/).split(/\r?\n\r?\n/, 1)[0].split(/\r?\n/)) {
    // `openai>=1; extra == "ai"` is only an option.
    if (/^Requires-Dist:/i.test(line) && !/\bextra\s*==/.test(line)) names.push(line.slice("Requires-Dist:".length).trim());
  }
  return [...new Set(names.flatMap((n) => /^(?:@[\w.~-]+\/)?\w[\w.~-]*/.exec(n)?.[0].slice(0, 200) ?? []))];
}

function textOf(files: Files, name: RegExp): string {
  for (const [file, { data }] of files) if (name.test(file)) return data.toString("utf8");
  return "";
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
