import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { asides } from "./aside.js";
import { BUNDLE, dependencyOf, installedFiles, object, readBundle, strings, type Started } from "./bundle.js";
import { dependenciesOf, installsOnly, packageJson, readLoads, readPackage, readSource, readWheel } from "./program.js";
import { renamed } from "./unpack.js";

/** What the worker tells the suite. */
export interface UnpackReport {
  target: string;
  aiSoftware: boolean;
  /** Files of the package that are not in the folder. With a reason when the archive itself is at fault. */
  missing: { file: string; reason?: string }[];
  /** The folders that were written, the usual one first. */
  views: View[];
  isBundle: boolean;
  /** What it starts, but the source scanner cannot read. */
  programs: { file: string; reason: string }[];
  /** The packages that it installs, when all of its code is in them. */
  installsOnly: string[];
  /** What gets installed along with it, and with which version. Undefined for a bundle, which has it inside. */
  dependencies?: Record<string, string>;
  /** Folders of dependencies that are read like the package itself, because that is where it starts. */
  started: string[];
  /** Tests and examples that nothing else in it names. */
  aside: string[];
  /** Files of dependencies, and minified ones. The source scanner passes over them. */
  bundled: number;
  /** The archive that was unpacked, and the ones that came with it. */
  source: string;
  others: string[];
}

/**
 * One way in which the archive unpacks. There are several when it holds
 * different files under one name, and then it depends on the tool or the disk
 * which of them you get.
 */
export interface View {
  folder: string;
  /** Files that stand elsewhere in the usual view, with their place there. */
  moved: Record<string, string>;
  /** Files that hold something else than the usual one of that name. */
  copies: string[];
}

/** The part of mcp-supply-audit's `loadTarget` that is used here. */
interface Loaded {
  target: string;
  trees: {
    source: string;
    files: Map<string, { data: Buffer }>;
    tooLarge: string[];
    unread?: { file: string; reason: string }[];
    others?: { files: Map<string, { data: Buffer }> }[];
  }[];
}

type Files = Loaded["trees"][number]["files"];
const NOTHING: Started = { starts: [], unread: [] };

async function main(loader: string, target: string, folder: string, mark: string, output: string): Promise<void> {
  const { loadTarget } = (await import(pathToFileURL(loader).href)) as { loadTarget(target: string): Promise<Loaded> };
  const loaded = await loadTarget(target);
  // On PyPI the first one is the wheel, which is what gets installed.
  const [tree, ...others] = loaded.trees;
  const all = [tree, ...(tree.others ?? [])].map(({ files }) => files);
  const bundles = all.map(readBundle);
  const isBundle = BUNDLE.test(target) || bundles.some((b) => b !== undefined);
  // Only a bundle installs its dependencies among its own files. In a wheel the list names the package itself.
  const installed = all.map((files) => (isBundle ? installedFiles(files) : new Map<string, string>()));
  // A program that is in no list still belongs to the dependency whose folder it is in.
  const dependencies = new Set(installed.flatMap((list) => [...list.keys()].flatMap((f) => dependencyOf(f, list) ?? [])));
  const holds = (f: string) => [...dependencies].filter((d) => d.endsWith("/") && f.startsWith(d));
  // An .tgz is what npm installs. Other archives can hold a project that is yet to be built.
  const packed = !isBundle && /^npm:|\.tgz$/i.test(target);
  const isWheel = !isBundle && /\.whl$/i.test(tree.source);
  // pip builds it on the spot, and this file says that it is made for that.
  const isSource = !isBundle && !isWheel && !packed && (target.startsWith("pypi:") || tree.files.has("PKG-INFO"));
  const elsewhere = packed || isWheel || isSource ? all.map(installsOnly) : [];
  // Its commands are in the other packages too, and that is said already.
  const nothing = elsewhere.length > 0 && elsewhere.every((names) => names.length > 0);
  const programs = all.map((files, i) => [bundles[i] ?? (nothing ? NOTHING : isWheel ? readWheel(files) : readPackage(files, packed)), isSource && !nothing ? readSource(files) : NOTHING, readLoads(files, (f) => dependencyOf(f, installed[i]))]);
  const started = new Set(programs.flatMap((found, i) => found.flatMap((p) => p.starts).flatMap((f) => dependencyOf(f, installed[i]) ?? holds(f))));
  const leftOut = (file: string, i: number) => {
    const dependency = dependencyOf(file, installed[i]);
    return dependency !== undefined && !started.has(dependency);
  };
  const report: UnpackReport = {
    target: loaded.target,
    aiSoftware: isBundle || all.some(isAiSoftware),
    missing: [
      ...tree.tooLarge.map((file) => ({ file })),
      ...(tree.unread ?? []).map(({ file, reason }) => ({ file, reason })),
      ...(isBundle && bundles.includes(undefined) ? [{ file: "manifest.json", reason: "not the manifest of a bundle" }] : [])
    ],
    isBundle,
    programs: programs.flat().flatMap((p) => p.unread),
    installsOnly: nothing ? [...new Set(elsewhere.flat())] : [],
    ...(isBundle ? {} : { dependencies: inAnyView(all.map(dependenciesOf)) }),
    started: [...started],
    // What the code loads is looked up there again: here it includes what an example loads.
    aside: asides(tree.files, programs[0].slice(0, 2).flatMap((p) => p.starts), packageJson(tree.files).scripts),
    views: [],
    bundled: [...tree.files.keys()].filter((f) => leftOut(f, 0) || /\.min\.[cm]?js$/i.test(f)).length,
    source: path.basename(tree.source),
    others: others.map((t) => path.basename(t.source))
  };
  /** Where each content was written first, and its name in the usual view. */
  const written = new Map<Buffer, { file: string; name?: string }>();
  for (const [i, files] of all.entries()) {
    const view: View = { folder: path.join(folder, String(i)), moved: {}, copies: [] };
    fs.mkdirSync(view.folder);
    for (const [name, { data }] of files) {
      // Those in node_modules are known by its name, and stay for whoever counts them.
      if (installed[i].has(name) && leftOut(name, i)) continue;
      const file = path.resolve(view.folder, renamed(name, mark, report.started));
      const before = written.get(data);
      try {
        if (!file.startsWith(view.folder + path.sep)) throw new Error("outside the folder");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        write(file, data, before?.file);
        if (before === undefined) written.set(data, { file, ...(i === 0 ? { name } : {}) });
      } catch (err) {
        if (["ENOSPC", "EDQUOT", "EROFS"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
        if (!report.missing.some((m) => m.file === name)) report.missing.push({ file: name });
      }
      if (i > 0 && tree.files.get(name)?.data !== data) {
        if (before?.name !== undefined) view.moved[name] = before.name;
        else if (tree.files.has(name)) view.copies.push(name);
      }
    }
    report.views.push(view);
  }
  fs.writeFileSync(output, JSON.stringify(report));
}

/** Another way to unpack the archive can bring another list. */
function inAnyView(lists: (Record<string, string> | undefined)[]): Record<string, string> | undefined {
  const wanted = new Map<string, Set<string>>();
  for (const list of lists) {
    if (list === undefined) return undefined;
    for (const [name, version] of Object.entries(list)) wanted.set(name, (wanted.get(name) ?? new Set()).add(version));
  }
  return Object.fromEntries([...wanted].map(([name, versions]) => [name, [...versions].join(" or ")]));
}

/** Views share most of their files, so a content that is on the disk already is only linked. */
function write(file: string, data: Buffer, same: string | undefined): void {
  try {
    if (same !== undefined) return fs.linkSync(same, file);
  } catch (err) {
    // Some disks have no links, and a file can only have so many.
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return refuse(file, data);
  }
  try {
    // Never over another file: two names can be one on this disk, and the first would go unread.
    fs.writeFileSync(file, data, { flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    refuse(file, data);
  }
}

/** Two names that are one on this disk do no harm when both hold the same. */
function refuse(file: string, data: Buffer): void {
  if (!fs.statSync(file).isFile() || !fs.readFileSync(file).equals(data)) throw new Error("another file is in its place");
}

/** Frameworks for MCP servers, agents and AI apps, and Electron, which desktop AI apps are built on. */
const FRAMEWORK = /^(?:electron|openai|ai|anthropic|@anthropic-ai\/.+|@ai-sdk\/.+|langchain|langgraph|@?langchain[-/].+|llama-?index.*|litellm|crewai|autogen.*|smolagents|@openai\/agents.*|openai-agents|pydantic-ai.*)$/i;
const MCP = /^@modelcontextprotocol\/|(?:^|[^a-z])(?:fast)?mcp(?![a-z])/i;

/**
 * The source scanner's rules take input for hostile where a model or a tool
 * call supplies it. On a template engine or a parser they raise false alarms,
 * so this asks what the package says it is.
 */
export function isAiSoftware(files: Files): boolean {
  const text = (name: string) => files.get(name)?.data.toString("utf8") ?? "";
  const names: string[] = [];
  const p = packageJson(files);
  const keys = (field: string) => Object.keys(object(p[field]));
  if (typeof p.mcpName === "string") return true;
  names.push(...strings([p.name]), ...strings(p.keywords), ...["dependencies", "peerDependencies", "optionalDependencies"].flatMap(keys));
  // A bundled package lists here what it has inside.
  names.push(...keys("devDependencies").filter((n) => n.startsWith("@modelcontextprotocol/")));
  const metadata = [...files.keys()].find((f) => /^(?:[^/]+\.dist-info\/METADATA|PKG-INFO)$/.test(f));
  if (metadata !== undefined) {
    const head = text(metadata).split(/\r?\n\r?\n/, 1)[0];
    for (const [, field, value] of head.matchAll(/^(Name|Keywords|Requires-Dist):[ \t]*(.*)$/gim)) {
      // `openai>=1; extra == "ai"` is only an option.
      if (/^requires/i.test(field) && /\bextra\s*==/.test(value)) continue;
      names.push(...(/^keywords$/i.test(field) ? value.split(/[,\s]+/) : [/^[\w.-]*/.exec(value)?.[0] ?? ""]));
    }
  } else {
    for (const [, name] of `${text("pyproject.toml")}\n${text("setup.py")}`.matchAll(/["']([\w.-]+)[^"'\n]*["']/g)) names.push(name);
    for (const line of text("requirements.txt").split("\n")) names.push(/^[\w.-]*/.exec(line.trim())?.[0] ?? "");
  }
  return names.some((n) => FRAMEWORK.test(n) || MCP.test(n));
}

// Started as `unpackWorker.js <loader> <target> <folder> <mark> --format json --output <file>`.
if (process.argv[1] !== undefined && path.basename(process.argv[1]) === "unpackWorker.js" && process.argv.length === 10) {
  const [, , loader, target, folder, mark] = process.argv;
  main(loader, target, folder, mark, process.argv[9]).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
