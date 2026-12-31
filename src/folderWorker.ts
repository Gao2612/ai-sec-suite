import fs from "node:fs";
import path from "node:path";
import { imports, markOf } from "./aside.js";
import { object, strings } from "./bundle.js";
import { projectCommands } from "./program.js";

type Files = ReadonlyMap<string, { data: Buffer }>;

/** What the worker tells the suite about the tests and examples of a project. */
export interface FolderReport {
  /** No other code in the project leads to them. */
  unused: string[];
  used: string[];
}

/** Not the project's own code. */
const PASSED_OVER = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "site-packages", ".tox"]);
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|pyw?|pyx|json5?)$/i;
/** Files in which commands stand without quotes. */
const COMMANDS = /\.(?:sh|bash|zsh|ksh|fish|ps1|psm1|bat|cmd|mk|dockerfile)$|(?:^|\/)(?:(?:docker-)?compose[^/]*\.ya?ml|dockerfile[^/]*|containerfile|procfile|(?:gnu)?makefile|justfile|action\.ya?ml|smithery\.ya?ml)$/i;
/** They name the tests for the program that runs them, and are no part of the project's own. */
const TEST_SETUP = /(?:^|\/)(?:\.(?:github|vscode|idea)\/.*|tsconfig[^/]*\.json|jsconfig\.json|package-lock\.json|pyrightconfig\.json|(?:docs|mint|\.vscode-test|vitest|jest|playwright|karma|cypress|wdio|ava|mocha|eslint|prettier|knip|stryker)[^/]*\.[cm]?[jt]s(?:on)?|\.(?:mocharc|eslintrc|prettierrc|jest|nycrc|c8rc)[^/]*)$/i;
/** A script whose name says that it runs the tests or the examples. */
const TEST_SCRIPT = /(?:^|\/)(?:scripts?|tools|hack|ci)\/(?:.*[/_.-])?(?:tests?|e2e|coverage|examples?|demos?|benchmarks?)(?:[_.-][^/]*)?$/i;
const RUNNER = /\b(?:pytest|unittest|tox|nox|coverage|jest|vitest|mocha|ava|tap|playwright|cypress|karma|c8|nyc|eslint|biome|prettier|oxlint|ruff|black|isort|flake8|pylint|mypy|pyright|bandit|tsc)\b|--test\b|\b(?:bun|deno|go|cargo)\s+test\b/;
const TESTED = new RegExp(`(?:${RUNNER.source})[^"'\`;&|]*$`);
/** Scripts in a package.json that nobody runs to use the project. */
const FOR_TESTS = /(?:^|[:_.-])(?:pre|post)?(?:tests?|specs?|e2e|lint|format|fmt|types?|typecheck|check|coverage|bench(?:mark)?s?|examples?|samples?|demos?|fixtures?)(?:$|[:_.-])/i;

/** Scripts that someone runs to install, build or start it. */
const TO_USE = /(?:^|[:_.-])(?:pre|post)?(?:install|prepare|prepublish\w*|prepack|pack|publish|setup|bootstrap|build|bundle|compile|generate|start\w*|serve\w*|dev|develop|watch|launch|run|main|app|cli|web|mcp|electron|desktop|worker|daemon|deploy|migrate|seed)(?:$|[:_.-])/i;

const NAME = "[\\w.@-]{1,200}";
/** A path in a text, as far as it is written out. */
const PATHS = new RegExp(`${NAME}(?:[\\\\/]{1,2}${NAME}){0,30}[\\\\/]?`, "g");
/** What comes before a single name that is meant as a folder. */
const PLACE = /(?:\b(?:join|resolve|joinpath|path|chdir|import_module|scandir|listdir|opendir|readdir\w*|cwd|\w*dir(?:ectory|name)?|\w*folder|\w*root)["'`]?\s{0,9}[(:=][^;]{0,150}|(?<![=!<>])[=+]\s{0,9}|\/\s{0,9})["'`]$/i;
const RUN = /\b(?:cd|node|bun|deno|tsx|ts-node|python[\d.]*|uv|run|source|exec|(?:ba|z)?sh)\s+(?:-{1,2}[\w-]+\s+){0,5}["']?(?:\.[\\/])?$/;
const MORE = new RegExp(`["'\`]\\s{0,20}[,/]\\s{0,20}["'\`](${NAME})`, "y");

/** `tests/a` in `./tests/a.ts`, because the code may name it with another ending or with none. */
const plain = (text: string) =>
  path.posix
    .normalize(text.replace(/[\\/]+/g, "/"))
    .replace(/^(?:\.{0,2}\/)+/, "")
    .replace(/\.(?:[cm]?[jt]sx?|py)$/i, "");

const nameOf = (text: string) => plain(text).split("/").at(-1) as string;
const isMark = (word: string) => [`${word}/x`, word, `${word}.js`, `${word}.py`].some((name) => markOf(name) !== undefined);

/**
 * Tests and examples that no other code in a project leads to. A project names
 * its tests in many places that run nothing: in the setup of the test runner,
 * in comments, in lists of what to leave out. So one word is not enough here.
 * A file counts as used when a path in the code, an import or a command leads
 * to it, to its folder, or to the start of its name.
 */
export function unusedIn(files: Files): string[] {
  const left = new Set<string>();
  const queue: string[] = [];
  /** Each such file by every end of its path that still says where it is. */
  const ends: { end: string; file: string; parent: string }[] = [];
  /** Scripts that are only read when something runs them, by their name. */
  const scripts = new Map<string, string[]>();
  for (const file of files.keys()) {
    if (markOf(file) === undefined) {
      if (!TEST_SCRIPT.test(file)) queue.push(file);
      else scripts.set(nameOf(file), [...(scripts.get(nameOf(file)) ?? []), file]);
      continue;
    }
    left.add(file);
    const parts = file.split("/");
    for (let i = 0; i < parts.length; i++) {
      const end = parts.slice(i).join("/");
      if (markOf(end) === undefined) break;
      ends.push({ end, file, parent: parts.slice(0, i).map((p) => `${p}/`).join("") });
    }
  }
  ends.sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0));

  /** Marks what a path leads to as used. `fits` says whether the folder it would start from is one it can mean. */
  const use = (text: string, fits: (parent: string, rest: string) => boolean): boolean => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ends[middle].end < text) low = middle + 1;
      else high = middle;
    }
    let found = false;
    for (; low < ends.length && ends[low].end.startsWith(text); low++) {
      const { end, file, parent } = ends[low];
      if (!fits(parent, end.slice(text.length))) continue;
      found = true;
      if (left.delete(file)) queue.push(file);
    }
    return found;
  };
  /** What was looked up for the file that is read, since a long one can name the same thing at every turn. */
  const known = { from: "", found: new Map<string, boolean>() };
  const useFrom = (written: string, from: string): boolean => {
    if (known.from !== from) Object.assign(known, { from, found: new Map() });
    const before = known.found.get(written);
    if (before !== undefined) return before;
    const found = lookUp(written, from);
    known.found.set(written, found);
    return found;
  };
  const lookUp = (written: string, from: string): boolean => {
    const text = plain(written);
    if (text === "" || text === ".") return false;
    const isUsedTest = markOf(from) !== undefined;
    let found = false;
    if (text.split("/").some(isMark)) {
      // A single name, or a path from a test, is only meant from where it stands. A command can run in any folder.
      const near = !text.includes("/") || isUsedTest || /^\.\.?[\\/]/.test(written);
      const single = !text.includes("/");
      found = use(text, (parent, rest) => (!near || from.startsWith(parent)) && (!single || /^(?:$|[/.])/.test(rest)) && !(isUsedTest && from.startsWith(parent + text)));
    }
    // What stands next to a test is a test too, and can be named without its folder.
    if (isUsedTest) {
      const beside = plain(path.posix.join(path.posix.dirname(from), written.replaceAll("\\", "/")));
      // The folder that it is in itself says nothing.
      if (!from.startsWith(beside)) found = use(beside, (parent) => parent === "") || found;
    }
    return found;
  };

  const paths = (text: string, from: string, quoted: boolean) => {
    for (const { 0: found, index } of text.matchAll(PATHS)) {
      const before = text.slice(Math.max(0, index - 200), index);
      const script = nameOf(found);
      if (/[\\/]/.test(found) && scripts.has(script)) {
        queue.push(...(scripts.get(script) ?? []));
        scripts.delete(script);
      }
      const isPath = /[\\/]/.test(found) || CODE.test(found);
      // `"tests", "data"` and `"tests" / "data"` are one path, if there is such a folder.
      let whole = found;
      if (quoted && !isPath) {
        MORE.lastIndex = index + found.length;
        for (let next = MORE.exec(text); next !== null && whole.length < 2000; next = MORE.exec(text)) whole += `/${next[1]}`;
      }
      if (markOf(from) === undefined && !whole.split(/[\\/]/).some(isMark)) continue;
      // `https://example.com/tests/` is no file, and `**/tests/` stands for whatever has that name.
      if (/:\/\/[^\s"'`]*$/.test(before) || /\*[\\/]{1,2}$/.test(before)) continue;
      // `tests/**` is mostly in a list of what to test or to leave out.
      if (text[index + found.length] === "*" && !/glob/i.test(before)) continue;
      // `includes("/tests/")` looks for the word in a path, and `pytest tests/` is no use of them.
      if (/^[^\\/]+[\\/]?$/.test(found) && /(?<!\+\s{0,9})["'`][\\/]{1,2}$/.test(before)) continue;
      if (TESTED.test(before.slice(before.lastIndexOf("\n") + 1))) continue;
      if (!isPath && !/[\\/]$/.test(before) && !(quoted ? PLACE : RUN).test(before)) continue;
      if (whole === found || !useFrom(whole, from)) useFrom(found, from);
    }
  };
  const modules = (text: string, from: string) => {
    for (const [, module] of text.matchAll(/(?<![\w-])-m["',\s]{1,9}([\w.]{1,200})/g)) useFrom(module.replaceAll(".", "/"), from);
    if (!/\.py[wx]?$/i.test(from)) return;
    for (const [, module] of text.matchAll(/["']([\w.]{1,200})["']/g)) if (module.includes(".")) useFrom(module.replaceAll(".", "/"), from);
    for (const statement of imports(text)) {
      const [, module = "", names = ""] = /from\s+([\w.]*)\s*import\b([^]*)/.exec(statement) ?? [];
      const at = module.replace(/^\.+/, "").replaceAll(".", "/");
      if (at !== "") useFrom(at, from);
      for (const [name] of (module === "" ? statement : names).matchAll(/[\w.]+/g)) useFrom(`${at === "" ? "" : `${at}/`}${name.replaceAll(".", "/")}`, from);
    }
  };
  const commands = (text: string, from: string) => {
    for (const line of text.split(/\r?\n|&&|\|\||;/)) {
      if (RUNNER.test(line)) continue;
      paths(line, from, false);
      modules(line, from);
    }
  };

  for (let file = queue.pop(); file !== undefined && left.size > 0; file = queue.pop()) {
    if (TEST_SETUP.test(file)) continue;
    const text = COMMANDS.test(file) || CODE.test(file) || path.posix.extname(file) === "" ? (files.get(file)?.data.toString("latin1") ?? "") : "";
    if (/(?:^|\/)package\.json$/.test(file)) startsOf(text).forEach((line) => commands(line, file));
    else if (/(?:^|\/)pyproject\.toml$/.test(file)) projectCommands(files.get(file)?.data.toString("utf8") ?? "").forEach((module) => useFrom(module.replaceAll(".", "/"), file));
    else if (COMMANDS.test(file)) commands(text, file);
    else if (CODE.test(file) || text.startsWith("#!")) {
      if (/^#!.*sh\b/.test(text)) commands(text, file);
      else {
        const code = withoutComments(text, /\.py[wx]?$/i.test(file) || /^#!.*python/.test(text));
        paths(code, file, true);
        modules(code, file);
      }
    }
  }
  return [...left];
}

/** Without the lines that are only a comment, which often name the test for what is below. */
function withoutComments(text: string, isPython: boolean): string {
  return isPython ? text.replace(/^[ \t]*#.*$/gm, "").replace(/^[ \t]*[rRuU]?("""|''')[^]*?\1/gm, "") : text.replace(/^[ \t]*(?:\/\/|\/?\*(?!.*\*\/[ \t]*\S)).*$/gm, "");
}

/** What a package.json runs or loads, and not what it is tested with. */
function startsOf(text: string): string[] {
  let p: Record<string, unknown>;
  try {
    p = object(JSON.parse(text));
  } catch {
    return [text];
  }
  const all = (value: unknown): string[] => (typeof value === "string" ? [value] : Object.values(object(value)).flatMap(all));
  const scripts = Object.entries(object(p.scripts)).flatMap(([name, line]) => (!TO_USE.test(name) || FOR_TESTS.test(name) ? [] : strings([line])));
  return [...[p.main, p.module, p.bin, p.exports, p.imports, p.directories].flatMap(all), ...scripts];
}

const LARGEST = 8 * 1024 * 1024;
const MOST = 100_000;

/** The files of a project, each read when its turn comes. Links are not followed, but where they lead counts as named. */
function readFolder(root: string): Map<string, { data: Buffer }> {
  const files = new Map<string, { data: Buffer }>();
  const visit = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      if (PASSED_OVER.has(entry.name)) continue;
      const name = folder === "" ? entry.name : `${folder}/${entry.name}`;
      const full = path.join(root, name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isSymbolicLink()) {
        const target = path.relative(root, path.resolve(path.dirname(full), fs.readlinkSync(full))).split(path.sep).join("/");
        if (!target.startsWith("../")) files.set(`${name}.link.json`, { data: Buffer.from(JSON.stringify({ path: target }), "utf8") });
      } else if (entry.isFile()) {
        files.set(name, {
          get data() {
            if (fs.statSync(full).size > LARGEST) {
              if (/\.json5?$/i.test(name)) return Buffer.alloc(0);
              throw new Error(`${name} is too large`);
            }
            return fs.readFileSync(full);
          }
        });
      }
      if (files.size > MOST) throw new Error("too many files");
    }
  };
  visit("");
  return files;
}

// Started as `folderWorker.js <folder> --format json --output <file>`.
if (process.argv[1] !== undefined && path.basename(process.argv[1]) === "folderWorker.js" && process.argv.length === 7) {
  const files = readFolder(process.argv[2]);
  const unused = unusedIn(files);
  const known = new Set(unused);
  fs.writeFileSync(process.argv[6], JSON.stringify({ unused, used: [...files.keys()].filter((f) => markOf(f) !== undefined && !known.has(f)) } satisfies FolderReport));
}
