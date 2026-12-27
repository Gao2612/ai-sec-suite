import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { renamed } from "./unpack.js";

/** What the worker tells the suite. */
export interface UnpackReport {
  target: string;
  aiSoftware: boolean;
  /** Files of the package that are not in the folder. */
  missing: string[];
  /** Files in node_modules, and minified ones. The source scanner passes over both. */
  bundled: number;
  /** The archive that was unpacked, and the ones that came with it. */
  source: string;
  others: string[];
}

/** The part of mcp-supply-audit's `loadTarget` that is used here. */
interface Loaded {
  target: string;
  trees: { source: string; files: Map<string, { data: Buffer }>; tooLarge: string[] }[];
}

type Files = Loaded["trees"][number]["files"];

async function main(loader: string, target: string, folder: string, mark: string, output: string): Promise<void> {
  const { loadTarget } = (await import(pathToFileURL(loader).href)) as { loadTarget(target: string): Promise<Loaded> };
  const loaded = await loadTarget(target);
  // On PyPI the first one is the wheel, which is what gets installed.
  const [tree, ...others] = loaded.trees;
  const report: UnpackReport = {
    target: loaded.target,
    aiSoftware: isAiSoftware(tree.files),
    missing: [...tree.tooLarge],
    bundled: [...tree.files.keys()].filter((f) => /(?:^|\/)node_modules\/|\.min\.[cm]?js$/i.test(f)).length,
    source: path.basename(tree.source),
    others: others.map((t) => path.basename(t.source))
  };
  for (const [name, { data }] of tree.files) {
    const file = path.resolve(folder, renamed(name, mark));
    try {
      if (!file.startsWith(folder + path.sep)) throw new Error("outside the folder");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Never over another file: two names can be one on this disk, and the first would go unread.
      fs.writeFileSync(file, data, { flag: "wx" });
    } catch (err) {
      if (["ENOSPC", "EDQUOT", "EROFS"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
      report.missing.push(name);
    }
  }
  fs.writeFileSync(output, JSON.stringify(report));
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
  try {
    const p = JSON.parse(text("package.json")) as Record<string, unknown>;
    const keys = (field: string) => (typeof p[field] === "object" && p[field] !== null ? Object.keys(p[field]) : []);
    if (typeof p.mcpName === "string") return true;
    names.push(String(p.name), ...(Array.isArray(p.keywords) ? p.keywords.map(String) : []), ...["dependencies", "peerDependencies", "optionalDependencies"].flatMap(keys));
    // A bundled package lists here what it has inside.
    names.push(...keys("devDependencies").filter((n) => n.startsWith("@modelcontextprotocol/")));
  } catch {
    // No package.json, or none that npm could read.
  }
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
