import path from "node:path";
import { object } from "./bundle.js";
import type { Finding } from "./types.js";

type Files = ReadonlyMap<string, { data: Buffer }>;

const FOLDER = /^(?:tests?|specs?|__tests__|__mocks__|fixtures|examples?|samples?|demos?|benchmarks?)$/i;
const FILE = /^(?:.+[._-](?:test|spec)\.[cm]?[jt]sx?|test_.+\.py|.+_test\.py|conftest\.py)$/i;
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|pyw?|pyx|json)$/i;
const SHELL = /\.(?:sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/i;

/** The folder or the file whose name says that it is for tests or an example. */
function markOf(file: string): string | undefined {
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
function imports(code: string): string[] {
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

/** Says which of the severe findings are only in such files, and how to look at the package without them. */
export function asideNote(findings: Finding[], aside: ReadonlySet<string>): string[] {
  const severe = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  const placesOf = (f: Finding) => [...(f.file === undefined ? [] : [f.file]), ...(f.alsoAt ?? []).map((p) => p.file)];
  const only = severe.filter((f) => f.file !== undefined && placesOf(f).every((file) => aside.has(file)));
  if (only.length === 0) return [];
  const marks = [...new Set(only.flatMap(placesOf).map((file) => markOf(file) as string))];
  // A name from the package must not turn into a command of its own.
  const command = marks.length <= 6 && marks.every((m) => /^[\w@.][\w@./+-]*$/.test(m)) ? `. To judge the code without them: --layers code ${marks.map((m) => `--exclude ${m}`).join(" ")}` : "";
  const [n, all] = [only.length, severe.length];
  const which = all === 1 ? "The one high or critical finding is" : n === all ? `All ${all} high and critical findings are` : `${n} of the ${all} high and critical findings ${n === 1 ? "is" : "are"}`;
  return [`${which} in tests or examples that no other code in the package names, so normal use should not run ${n === 1 ? "that code" : "them"}${command}`];
}
