import fs from "node:fs";
import path from "node:path";
import { imports, markOf } from "./aside.js";
import { object } from "./bundle.js";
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
const COMMANDS = /\.(?:sh|bash|zsh|ksh|fish|ps1|psm1|bat|cmd|mk|dockerfile|service|ya?ml|toml)$|(?:^|\/)(?:dockerfile[^/]*|containerfile|procfile|(?:gnu)?makefile|justfile)$/i;
/** One of these can start a program, such as the configuration of an MCP client. Most hold data, or lists of files. */
const SETTINGS = /\.(?:ya?ml|toml)$/i;
const STARTS_PROGRAM = /^[\s\-{]*["']?(?:command|cmd|args|entry_?point|exec(?:start)?|main|run|start|program|script)["']?\s*[:=]/im;
/** They name the tests for the program that runs them, and are no part of the project's own. */
const TEST_SETUP = /(?:^|\/)(?:\.(?:github|vscode|idea)\/.*|tsconfig[^/]*\.json|jsconfig\.json|package-lock\.json|pyrightconfig\.json|(?:docs|mint|\.vscode-test|vitest|jest|playwright|karma|cypress|wdio|ava|mocha|eslint|prettier|knip|stryker)[^/]*\.[cm]?[jt]s(?:on)?|\.(?:mocharc|eslintrc|prettierrc|jest|nycrc|c8rc|pre-commit|gitlab-ci|travis|circleci|coderabbit|golangci|codecov|readthedocs)[^/]*|(?:mkdocs|codecov|renovate|azure-pipelines|appveyor|pnpm-lock|pnpm-workspace|cargo|ruff|rustfmt|taplo|typos|_typos|cliff|clippy|pytest|dprint)[^/]*\.(?:ya?ml|toml)|(?:dockerfile|containerfile|(?:docker-)?compose)[^/]*[._-]tests?(?:[._-][^/]*)?)$/i;
/** A script whose name says that it runs the tests or the examples. */
const TEST_SCRIPT = /(?:^|\/)(?:scripts?|tools|hack|ci)\/(?:.*[/_.-])?(?:tests?|e2e|coverage|examples?|demos?|benchmarks?)(?:[_.-][^/]*)?$/i;
/** Programs that run tests or look over the code. What they are given is not started as a part of the project. */
const RUNNER = /^(?:pytest|py\.test|unittest|tox|nox|coverage|jest|vitest|mocha|ava|tap|playwright|cypress|karma|c8|nyc|eslint|biome|prettier|oxlint|ruff|black|isort|flake8|pylint|mypy|pyright|bandit|tsc)$/;
/** Words that come before the program itself. */
const BEFORE_PROGRAM = /^(?:-.*|[@+!]+|\w+=.*|[\w-]+:|CMD|ENTRYPOINT|RUN|exec|command|time|sudo|env|cross-env|npx|bunx|pnpx|uvx|npm|pnpm|yarn|bun|dlx|run|uv|poetry|pipenv|hatch|rye|then|do|if|python[\d.]*)$/;
/** Scripts in a package.json that are for the tests. */
const TEST_NAME = /(?:^|[:_.-])(?:pre|post)?(?:tests?|specs?|e2e|lint|format|fmt|types?|typecheck|check|coverage|bench(?:mark)?s?|fixtures?)(?:$|[:_.-])/i;
const EXAMPLE_NAME = /(?:^|[:_.-])(?:examples?|samples?|demos?)(?:$|[:_.-])/i;
/** Those that someone runs to install or start it, and those that make a release of it, which often run the tests first. */
const STARTS = /(?:^|[:_.-])(?:pre|post)?(?:install|setup|bootstrap|start\w*|serve\w*|dev|develop|watch|launch|run|main|app|cli|web|mcp|electron|desktop|worker|daemon|migrate|seed)(?:$|[:_.-])/i;
const MAKES = /(?:^|[:_.-])(?:pre|post)?(?:prepare|publish\w*|prepack|pack|build|bundle|compile|generate|deploy)(?:$|[:_.-])/i;
/** Programs that run such scripts by their name. */
const RUNS_SCRIPTS = /\b(?:npm|pnpm|yarn|bun|run-[sp]|npm-run-all|concurrently|turbo|nx|lerna)\b/;

const NAME = "[\\w.@-]{1,200}";
/** A path in a text, as far as it is written out. */
const PATHS = new RegExp(`${NAME}(?:[\\\\/]{1,2}${NAME}){0,30}[\\\\/]?`, "g");
/** What comes before a single name that is meant as a folder. */
const PLACE = /(?:\b(?:join|resolve|joinpath|path|chdir|import_module|scandir|listdir|opendir|readdir\w*)\s{0,9}\([^;]{0,150}|(?:path|cwd|dir(?:ectory|name)?|folder|root)["'`]?\s{0,9}[:=]\s{0,9}|(?<![=!<>])[=+]\s{0,9}|\/\s{0,9})["'`]$/i;
const RUN = /(?:\b(?:cwd|work(?:ing)?_?dir(?:ectory)?|dir)["']?\s{0,9}[:=]\s{0,9}|--(?:filter|prefix|workspace|cwd|dir)[\s=]{1,9}|\s-[wFC]\s{1,9})["']?(?:\.?[\\/])?$|\b(?:cd|pushd|chdir|workdir|cp|mv|ln|rsync|node|bun|deno|tsx|ts-node|python[\d.]*|uv|run|source|exec|(?:ba|z)?sh)\s+(?:-{1,2}[\w-]+\s+){0,5}["']?(?:\.?[\\/])?$/i;
const MORE = new RegExp(`["'\`]\\s{0,20}[,/]\\s{0,20}["'\`](${NAME})`, "y");

/** `tests/a` in `./tests/a.ts`, because the code may name it with another ending or with none. */
const plain = (text: string) =>
  path.posix
    .normalize(text.replace(/[\\/]+/g, "/"))
    .replace(/^(?:\.{0,2}\/)+/, "")
    .replace(/\.(?:[cm]?[jt]sx?|py)$/i, "");

const nameOf = (text: string) => plain(text).split("/").at(-1) as string;
const marks = new Map<string, boolean>();
const isMark = (word: string): boolean => {
  const before = marks.get(word);
  if (before !== undefined) return before;
  const is = [`${word}/x`, word, `${word}.js`, `${word}.py`].some((name) => markOf(name) !== undefined);
  if (marks.size > 50_000) marks.clear();
  marks.set(word, is);
  return is;
};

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
      if (!from.startsWith(beside) && beside.split("/").some(isMark)) found = use(beside, (parent) => parent === "") || found;
    }
    return found;
  };

  const paths = (text: string, from: string, quoted: boolean) => {
    const isUsedTest = markOf(from) !== undefined;
    for (const { 0: found, index } of text.matchAll(PATHS)) {
      if (left.size === 0) return;
      const isPath = /[\\/]/.test(found) || CODE.test(found);
      if (isPath && scripts.size > 0) {
        const script = nameOf(found);
        queue.push(...(scripts.get(script) ?? []));
        scripts.delete(script);
      }
      // `"tests", "data"` and `"tests" / "data"` are one path, if there is such a folder.
      let whole = found;
      if (quoted && !isPath) {
        MORE.lastIndex = index + found.length;
        for (let next = MORE.exec(text), n = 0; next !== null && n < 8; next = MORE.exec(text), n++) whole += `/${next[1]}`;
      }
      const parts = whole.split(/[\\/]+/).filter((part) => part !== "");
      const at = parts.findIndex(isMark);
      if (at < 0 && !isUsedTest) continue;
      const before = text.slice(Math.max(0, index - 200), index);
      // `https://example.com/tests/` is no file, and `**/tests/` stands for whatever has that name.
      if (/:\/\/[^\s"'`]*$/.test(before) || /\*[\\/]{1,2}$/.test(before)) continue;
      // `tests/**` is mostly in a list of what to test or to leave out.
      if (text[index + found.length] === "*" && !/glob/i.test(before)) continue;
      // `includes("/tests/")` looks for the word in a path, and `pytest tests/` is no use of them.
      if (/^[^\\/]+[\\/]?$/.test(found) && /(?<!\+\s{0,9})["'`][\\/]{1,2}$/.test(before)) continue;
      if (quoted && runsTests(/[^"'`;&|]*$/.exec(before)?.[0] ?? "")) continue;
      if (!isPath && !/[\\/]$/.test(before) && !(quoted ? PLACE : RUN).test(before)) continue;
      if ((whole !== found && useFrom(whole, from)) || useFrom(found, from)) continue;
      // `/app/tests/a.js` is the project's own when it is installed there.
      if (at > 0 && isPath && (parts.length - at > 1 || (!quoted && RUN.test(before)))) useFrom(parts.slice(at).join("/"), from);
    }
  };
  const modules = (text: string, from: string) => {
    for (const [, module] of text.matchAll(/(?<![\w-])-m["',\s]{1,9}([\w.]{1,200})/g)) useFrom(module.replaceAll(".", "/"), from);
    if (!/\.py[wx]?$/i.test(from)) return;
    // `tidy.cli`, `tidy.cli:main` and `tidy = tidy.cli:main`.
    for (const [, module] of text.matchAll(/["'](?:[\w.-]{1,100}\s{0,9}=\s{0,9})?([\w.]{1,200})(?::[\w.]{1,200})?["']/g)) if (module.includes(".")) useFrom(module.replaceAll(".", "/"), from);
    for (const statement of imports(text)) {
      const [, module = "", names = ""] = /from\s+([\w.]*)\s*import\b([^]*)/.exec(statement) ?? [];
      const at = module.replace(/^\.+/, "").replaceAll(".", "/");
      if (at !== "") useFrom(at, from);
      for (const [name] of (module === "" ? statement : names).matchAll(/[\w.]+/g)) useFrom(`${at === "" ? "" : `${at}/`}${name.replaceAll(".", "/")}`, from);
    }
  };

  /** The scripts of every package.json in the project, each until something runs it. */
  const byName = new Map<string, { line: string; from: string }[]>();
  /** `tests` says that a script for the tests counts here too. */
  const runScript = (name: string, tests: boolean) => {
    for (const script of [`pre${name}`, name, `post${name}`]) {
      const lines = TEST_NAME.test(name) && !tests ? undefined : byName.get(script);
      if (lines === undefined) continue;
      byName.delete(script);
      for (const { line, from } of lines) commands(line, from, tests);
    }
  };
  const commands = (text: string, from: string, tests = false) => {
    for (const line of text.replace(/\\\r?\n/g, " ").split(/\r?\n|&&|\|\|?|;/)) {
      if (left.size === 0) return;
      if (/^\s*#/.test(line) || runsTests(line)) continue;
      paths(line, from, false);
      modules(line, from);
      for (const [, module] of line.matchAll(/(?<![\w./-])([\w.]{1,200}):[a-z_]/gi)) if (module.includes(".")) useFrom(module.replaceAll(".", "/"), from);
      const [, copied] = /^\s*(?:COPY|ADD)\s(.*)/i.exec(line) ?? [];
      if (copied !== undefined) {
        const names = copied.split(/[\s"',[\]]+/).filter((name) => name !== "" && !name.startsWith("--"));
        // The last one is where they go.
        for (const name of names.slice(0, -1)) {
          const parts = name.split("/");
          useFrom(parts.slice(Math.max(0, parts.findIndex(isMark))).join("/"), from);
        }
      }
      if (!RUNS_SCRIPTS.test(line)) continue;
      const all = tests || /^\s*(?:CMD|ENTRYPOINT)\b/i.test(line);
      for (const [word] of line.matchAll(/[\w:.*-]+/g)) {
        const name = word.replace(/^(?:npm|pnpm|yarn|bun):/, "");
        if (!name.includes("*")) runScript(name, all);
        // `run-p start:*`, and not `--filter ./packages/*`.
        else if (/^[\w-]+:/.test(name)) for (const script of [...byName.keys()]) if (script.startsWith(name.slice(0, name.indexOf("*")))) runScript(script, all);
      }
    }
  };
  for (const file of files.keys()) {
    if (!isPackageJson(file) || markOf(file) !== undefined) continue;
    for (const [name, line] of Object.entries(object(readJson(files.get(file)?.data.toString("utf8") ?? "").scripts))) if (typeof line === "string") byName.set(name, [...(byName.get(name) ?? []), { line, from: file }]);
  }
  for (const name of [...byName.keys()]) if (!TEST_NAME.test(name) && !EXAMPLE_NAME.test(name) && (STARTS.test(name) || MAKES.test(name))) runScript(name, STARTS.test(name));

  for (let file = queue.pop(); file !== undefined && left.size > 0; file = queue.pop()) {
    if (TEST_SETUP.test(file)) continue;
    const text = COMMANDS.test(file) || CODE.test(file) || path.posix.extname(file) === "" || /(?:^|\/)setup\.cfg$/.test(file) ? (files.get(file)?.data.toString("latin1") ?? "") : "";
    if (isPackageJson(file)) startsOf(text).forEach((line) => commands(line, file));
    else if (/(?:^|\/)setup\.cfg$/.test(file)) for (const [, module] of text.matchAll(/=[ \t]{0,9}([\w.]{1,200}):\w/g)) useFrom(module.replaceAll(".", "/"), file);
    else if (/(?:^|\/)pyproject\.toml$/.test(file)) projectCommands(files.get(file)?.data.toString("utf8") ?? "").forEach((module) => useFrom(module.replaceAll(".", "/"), file));
    else if (COMMANDS.test(file)) {
      if (!SETTINGS.test(file) || STARTS_PROGRAM.test(text)) commands(text, file);
    }
    else if (CODE.test(file) || text.startsWith("#!")) {
      if (/^#!.*sh\b/.test(text)) commands(text, file);
      else {
        const code = withoutComments(text, /\.py[wx]?$/i.test(file) || /^#!.*python/.test(text));
        paths(code, file, true);
        modules(code, file);
        for (const [, name] of code.matchAll(/\b(?:npm|pnpm|yarn|bun)\b["',\s[]{1,9}(?:run(?:-script)?["',\s]{1,9})?([\w:.-]{1,100})/g)) runScript(name, false);
      }
    }
  }
  return [...left];
}

/** Whether the program that a command starts is one that runs tests. Its name elsewhere, as in `node a.js --jest`, says nothing. */
function runsTests(command: string): boolean {
  const words = command.slice(0, 1000).replace(/["'`[\](),{}]/g, " ").trim().split(/\s+/);
  const at = words.findIndex((word) => !BEFORE_PROGRAM.test(word));
  if (at < 0) return false;
  const program = path.posix.basename(words[at].replace(/^[@-]+/, "")).replace(/\.(?:[cm]?js|cmd|exe)$/, "");
  if (program === "node") {
    const file = words.slice(at + 1).find((word) => !word.startsWith("-")) ?? "";
    const options = words.slice(at + 1, file === "" ? undefined : words.indexOf(file, at + 1));
    return options.includes("--test") || (file.includes("node_modules/") && RUNNER.test(path.posix.basename(file).replace(/\.[cm]?js$/, "")));
  }
  // `python black` runs a file of that name.
  const python = words.slice(0, at).findIndex((word) => /^python/.test(word));
  if (python >= 0 && !words.slice(python, at).includes("-m")) return false;
  return RUNNER.test(program) || (/^(?:deno|go|cargo)$/.test(program) && words[at + 1] === "test") || (program === "test" && words[at - 1] === "bun");
}

/** Without what is only a comment, which often names the test for what is below. */
function withoutComments(text: string, isPython: boolean): string {
  const kept: string[] = [];
  if (isPython) {
    let last = "";
    let from = 0;
    for (const { 0: token, 1: quotes, index } of text.matchAll(/#.*|[rRuU]?("""|''')[^]*?\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g)) {
      const between = text.slice(from, index);
      kept.push(between);
      last = between.trimEnd().at(-1) ?? last;
      from = index + token.length;
      if (token.startsWith("#")) continue;
      // The first thing in a file, a class or a function, on a line of its own.
      if (quotes !== undefined && (last === "" || (last === ":" && /\n[ \t]*$/.test(between)))) continue;
      kept.push(token);
      last = token;
    }
    return kept.join("") + text.slice(from);
  }
  const end = text.lastIndexOf("*/");
  const start = /[ \t]*/y;
  for (let at = 0; at < text.length; ) {
    start.lastIndex = at;
    at += start.exec(text)?.[0].length ?? 0;
    // Code can follow after the end of a comment.
    if (text.startsWith("/*", at) && at + 2 <= end) at = text.indexOf("*/", at + 2) + 2;
    else {
      const next = text.indexOf("\n", at) + 1 || text.length;
      if (!text.startsWith("//", at)) kept.push(text.slice(at, next));
      at = next;
    }
  }
  return kept.join("");
}

const isPackageJson = (file: string) => /(?:^|\/)package\.json$/.test(file);

function readJson(text: string): Record<string, unknown> {
  try {
    return object(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return {};
  }
}

/** What a package.json loads. */
function startsOf(text: string): string[] {
  const p = readJson(text);
  // One that cannot be read is taken by its words.
  if (Object.keys(p).length === 0) return [text];
  const all = (value: unknown): string[] => (typeof value === "string" ? [value] : Object.values(object(value)).flatMap(all));
  return [p.main, p.module, p.bin, p.exports, p.imports, p.directories].flatMap(all);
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
