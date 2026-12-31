import path from "node:path";
import { object } from "./bundle.js";
import type { Finding } from "./types.js";

type Files = ReadonlyMap<string, { data: Buffer }>;

const FOLDER = /^(?:tests?|specs?|__tests__|__mocks__|(?:__)?fixtures(?:__)?|testdata|examples?|samples?|demos?|benchmarks?)$/i;
const FILE = /^(?:.+[._-](?:test|spec)\.[cm]?[jt]sx?|test_.+\.py|.+_test\.(?:py|go)|conftest\.py)$/i;
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|pyw?|pyx|json)$/i;
const SHELL = /\.(?:sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/i;

/** The folder or the file whose name says that it is for tests or an example. */
export function markOf(file: string): string | undefined {
  const parts = file.split("/");
  const at = parts.findIndex((part, i) => (i < parts.length - 1 ? FOLDER : FILE).test(part));
  return at < 0 ? undefined : parts.slice(0, at + 1).join("/");
}

const nameOf = (mark: string) => path.posix.basename(mark).replace(/\.(?:[cm]?[jt]sx?|py)$/i, "");

/**
 * Tests and examples that a package brings along, but that nothing else in it
 * names. The name of a file proves nothing, so one word for it in the other
 * code is enough to take it for a part of the program: in a path, in a Python
 * import, in a shell script, or in what npm runs during the installation.
 */
export function asides(files: Files, starts: string[], scripts?: unknown): string[] {
  const byName = new Map<string, string[]>();
  const queue: string[] = [];
  for (const file of files.keys()) {
    const mark = markOf(file);
    // One that is no plain word would not be found in the code, however often it stands there.
    if (mark === undefined || !/^[\w.-]{1,200}$/.test(path.posix.basename(mark))) queue.push(file);
    else {
      const known = byName.get(nameOf(mark));
      if (known === undefined) byName.set(nameOf(mark), [file]);
      else known.push(file);
    }
  }
  const use = (name: string) => {
    const found = byName.get(name);
    if (found === undefined) return;
    byName.delete(name);
    queue.push(...found);
  };
  for (const file of starts) use(nameOf(markOf(file) ?? ""));
  /** For text where a path stands without quotes, and a module with dots. */
  const useWords = (text: string) => {
    for (const [word] of text.matchAll(/[\w.-]{1,200}/g)) for (const name of [nameOf(word), ...word.split(".")]) use(name);
  };
  for (const when of ["preinstall", "install", "postinstall"]) useWords(String(object(scripts)[when]));
  for (let file = queue.pop(); file !== undefined && byName.size > 0; file = queue.pop()) {
    const text = files.get(file)?.data.toString("latin1") ?? "";
    if (SHELL.test(file) || (path.posix.extname(file) === "" && text.startsWith("#!"))) {
      useWords(text);
      continue;
    }
    // The lists that come with a package name every file in it.
    if (!CODE.test(file) || /^(?:package|tsconfig)[^/]*\.json$/.test(file)) continue;
    const isPython = /\.py[wx]?$/i.test(file);
    for (const { 0: word, index } of text.matchAll(/[\w.-]{1,200}/g)) {
      const inPath = NEXT_TO.has(text[index - 1]) || NEXT_TO.has(text[index + word.length]);
      const dots = word.includes(".");
      // Anywhere else only a whole file name says enough: `examples` is a word like any other.
      const names = inPath ? [dots ? nameOf(word) : word, ...(isPython && dots && !word.endsWith(".") ? word.split(".") : [])] : dots && CODE.test(word) ? [nameOf(word)] : [];
      // `https://example.com/examples/` is no file of the package.
      for (const name of names) if (byName.has(name) && !/:\/\/[^\s"'`]*$/.test(text.slice(Math.max(0, index - 200), index))) use(name);
    }
    for (const [, module] of text.matchAll(/(?<![\w-])-m["',\s]{1,9}([\w.]{1,200})/g)) module.split(".").forEach(use);
    if (isPython) for (const line of imports(text)) line.split(/\W+/).forEach(use);
  }
  return [...byName.values()].flat();
}

/** What stands around a name in a path or a text. */
const NEXT_TO = new Set<string | undefined>(["\"", "'", "`", "/", "\\"]);

/** The import statements of a Python file, each with the list in parentheses that can follow. */
export function imports(code: string): string[] {
  const text = code.replace(/#.*/g, "").replace(/\\\r?\n/g, " ");
  const found: string[] = [];
  const statement = /(?:^|[;:])[ \t]*(?:from|import)[ \t][^\n(]{0,500}/gm;
  const last = text.lastIndexOf(")");
  for (let m = statement.exec(text); m !== null; m = statement.exec(text)) {
    const at = statement.lastIndex;
    const end = text[at] === "(" && at < last ? text.indexOf(")", at) : at;
    found.push(m[0] + text.slice(at, end));
    statement.lastIndex = end;
  }
  return found;
}

const SEVERE = new Set(["critical", "high"]);
const placesOf = (f: Finding) => [...(f.file === undefined ? [] : [f.file]), ...(f.alsoAt ?? []).map((p) => p.file)];

/** Whether it is worth asking which tests and examples are used. */
export const hasSevereAside = (findings: Finding[]): boolean => findings.some((f) => SEVERE.has(f.severity) && f.file !== undefined && placesOf(f).every((file) => markOf(file) !== undefined));

/**
 * Says which of the severe findings are only in such files, and how to look at
 * the rest without them. `used` is given for a project: the tests and examples
 * there that other code leads to, which that must not leave out.
 */
export function asideNote(findings: Finding[], aside: ReadonlySet<string>, used?: string[]): string[] {
  const severe = findings.filter((f) => SEVERE.has(f.severity));
  const only = severe.filter((f) => f.file !== undefined && placesOf(f).every((file) => aside.has(file)));
  if (only.length === 0) return [];
  const files = [...new Set(only.flatMap(placesOf))];
  const options = used === undefined ? [...new Set(files.map((file) => markOf(file) as string))] : shortest(files, used);
  // A name from the package must not turn into a command of its own.
  const command =
    options.length <= 6 && options.every((o) => /^[\w@.*][\w@./+*-]*$/.test(o)) ? `. To judge the code without them: --layers code ${options.map((o) => `--exclude ${o.includes("*") ? `"${o}"` : o}`).join(" ")}` : "";
  const [n, all] = [only.length, severe.length];
  const which = all === 1 ? "The one high or critical finding is" : n === all ? `All ${all} high and critical findings are` : `${n} of the ${all} high and critical findings ${n === 1 ? "is" : "are"}`;
  return [`${which} in tests or examples that no other code in the ${used === undefined ? "package names" : "project leads to"}, so normal use should not run ${n === 1 ? "that code" : "them"}${command}`];
}

/** The fewest names that leave out all these files and none of the used ones. A name without a folder counts anywhere in the project, as the scanner reads it. */
function shortest(files: string[], used: string[]): string[] {
  const covers = (option: string) => {
    const [start, end] = option.split("*");
    const isName = (part: string) => (end === undefined ? part === option : part.length >= start.length + end.length && part.startsWith(start) && part.endsWith(end));
    return (file: string) => file === option || file.startsWith(`${option}/`) || file.split("/").some(isName);
  };
  const options = new Set(
    files.flatMap((file) => {
      const mark = markOf(file) as string;
      const name = path.posix.basename(mark);
      const kind = /[._-](?:test|spec)\.[cm]?[jt]sx?$|_test\.(?:py|go)$/i.exec(file)?.[0];
      return [mark, name, ...(kind === undefined ? [] : [`*${kind}`]), ...(/(?:^|\/)test_[^/]*\.py$/.test(file) ? ["test_*.py"] : []), file];
    })
  );
  const valid = [...options].map((option) => ({ option, leaves: covers(option) })).filter(({ leaves }) => !used.some(leaves));
  const chosen: string[] = [];
  let open = files;
  while (open.length > 0) {
    const [best] = valid.map(({ option, leaves }) => ({ option, rest: open.filter((f) => !leaves(f)) })).sort((a, b) => a.rest.length - b.rest.length);
    // Six are as many as anyone would copy. `best` is missing when a file cannot be left out by itself.
    if (best === undefined || best.rest.length === open.length || chosen.length === 6) return [...chosen, ""];
    chosen.push(best.option);
    open = best.rest;
  }
  return chosen;
}
