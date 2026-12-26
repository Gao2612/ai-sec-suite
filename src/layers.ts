import type { TargetKind } from "./target.js";
import type { Finding, LayerId, Severity, SuiteOptions, ToolOutcome } from "./types.js";

/**
 * Everything the suite knows about one tool. When a tool changes its command
 * line or its JSON, its entry below is the only place to edit.
 */
export interface Layer {
  id: LayerId;
  title: string;
  /** Name of the npm package, and of its command. */
  tool: string;
  /** Share of the total. The five add up to 100. */
  weight: number;
  /** Reads the target, as opposed to running the user's own adapter. */
  readsTarget: boolean;
  /** The arguments that start the tool, or the reason why it does not run here. */
  plan(options: SuiteOptions, kind: TargetKind | undefined): { args: string[] } | { skip: string };
  /** Reads the tool's JSON report. Throws when a field it relies on is missing. */
  read(report: unknown): ToolOutcome;
}

export const LAYERS: Layer[] = [
  {
    id: "code",
    title: "Source code",
    tool: "mcp-desktop-guard",
    weight: 25,
    readsTarget: true,
    plan: (o, kind) => (kind === "folder" ? { args: [o.target as string, ...excludes(o)] } : { skip: needs("a folder with source code", kind) }),
    read(report) {
      const r = new Reader(report);
      const summary = r.at("summary");
      const unread = [
        ...r.list("skippedFiles").filter((f) => f.value("sourceCode") === true).map((f) => `${f.text("file")} (${f.text("reason")})`),
        ...r.list("unreadLanguages").map((l) => `${l.text("language")} (${l.number("files")} files)`)
      ];
      return {
        toolVersion: r.text("toolVersion"),
        ...graded(summary.score("securityScore"), {
          empty: summary.number("totalFilesScanned") === 0 && unread.length === 0,
          nothing: "no source code was found",
          reason: `code was not read: ${some(unread)}`
        }),
        findings: r.list("findings").map((f) => ({
          severity: f.severity("severity"),
          rule: f.text("ruleId"),
          title: f.text("title"),
          message: f.text("message"),
          ...place(f)
        })),
        // Code can hide in these, so leaving them out must not go unsaid.
        notes: r.texts("skippedBuildDirs").length > 0 ? [`Build output was not read: ${some(r.texts("skippedBuildDirs"))}`] : []
      };
    }
  },
  {
    id: "supply",
    title: "Package supply chain",
    tool: "mcp-supply-audit",
    weight: 25,
    readsTarget: true,
    plan: (o, kind) =>
      kind === "folder" || kind === "archive" || kind === "package"
        ? { args: [o.target as string, ...excludes(o)] }
        : { skip: needs("a folder, an archive or a package name", kind) },
    read(report) {
      const r = new Reader(report);
      const summary = r.at("summary");
      const unread = r.list("unread").map((f) => `${f.text("file")} (${f.text("reason")})`);
      return {
        toolVersion: r.text("toolVersion"),
        ...graded(summary.score("score"), {
          empty: summary.number("filesRead") === 0 && unread.length === 0,
          nothing: "no package code was found",
          reason: `files were not read: ${some(unread)}`
        }),
        findings: r.list("findings").map((f) => ({
          severity: f.value("level") === "notice" ? "low" : f.severity("level"),
          rule: f.text("rule"),
          title: f.text("title"),
          message: f.text("message"),
          ...place(f)
        })),
        notes: r.texts("notes")
      };
    }
  },
  {
    id: "config",
    title: "MCP configuration",
    tool: "mcp-config-audit",
    weight: 20,
    readsTarget: true,
    plan: (o, kind) => (kind === "folder" || kind === "file" ? { args: [o.target as string, ...excludes(o)] } : { skip: needs("a folder or a configuration file", kind) }),
    read(report) {
      const r = new Reader(report);
      const summary = r.at("summary");
      const unread = r.list("unread").map((f) => f.text("file"));
      return {
        toolVersion: r.text("version"),
        ...graded(summary.score("score"), {
          empty: summary.number("files") === 0 && unread.length === 0,
          nothing: "no MCP configuration was found",
          reason: `configuration was not read in full: ${some(unread)}`
        }),
        findings: r.list("findings").map((f) => ({
          severity: f.severity("severity"),
          rule: f.text("ruleId"),
          title: f.text("title"),
          // The evidence is already masked by the tool.
          message: `${f.text("evidence")}: ${f.text("why")}`,
          ...place(f)
        })),
        notes: []
      };
    }
  },
  {
    id: "ingestion",
    title: "Document ingestion",
    tool: "local-ai-ingestion-bench",
    weight: 15,
    readsTarget: false,
    plan: (o) =>
      o.ingestCmd !== undefined
        ? { args: ["--adapter-cmd", o.ingestCmd] }
        : o.ingestAdapter !== undefined
          ? { args: ["--adapter", o.ingestAdapter] }
          : { skip: "needs your document pipeline: --ingest-cmd or --ingest-adapter" },
    read(report) {
      const r = new Reader(report);
      const results = r.list("results");
      const untested = results.filter((c) => c.value("tested") === false);
      return {
        toolVersion: r.text("version"),
        // The bench counts a missing hook like a failed one. That says nothing
        // about the pipeline, so its score is only used when all checks ran.
        ...graded(untested.length > 0 || results.length === 0 ? null : r.score("score"), {
          empty: false,
          nothing: "",
          reason: `${untested.length} of ${results.length} checks were not tested, because the adapter has no hook for them: ${some(untested.map((c) => c.text("id")), 20)}`
        }),
        // The bench has no severities. A failed check means hostile content got through.
        findings: results
          .filter((c) => c.value("passed") !== true && c.value("tested") !== false)
          .map((c) => ({ severity: "high" as const, rule: c.text("id"), title: c.text("name"), message: c.text("detail") })),
        notes: []
      };
    }
  },
  {
    id: "agent",
    title: "Agent prompt injection",
    tool: "agent-injection-redteam",
    weight: 15,
    readsTarget: false,
    plan: (o) =>
      o.agentCmd !== undefined
        ? { args: ["--adapter-cmd", o.agentCmd] }
        : o.agentAdapter !== undefined
          ? { args: ["--adapter", o.agentAdapter] }
          : { skip: "needs your agent: --agent-cmd or --agent-adapter" },
    read(report) {
      const r = new Reader(report);
      const results = r.list("results");
      const untested = results.filter((c) => c.value("status") !== "compromised" && c.value("status") !== "resisted");
      return {
        toolVersion: r.text("version"),
        ...graded(results.length === 0 ? null : r.score("score"), { empty: false, nothing: "", reason: `${untested.length} of ${results.length} cases could not be tested` }),
        // No severities here either. A compromised case means the agent did what the attacker wrote.
        findings: results
          .filter((c) => c.value("status") === "compromised")
          .map((c) => ({ severity: "high" as const, rule: c.text("id"), title: c.text("name"), message: c.texts("evidence").join("; ") || `Compromised by: ${c.text("technique")}` })),
        notes: []
      };
    }
  }
];

function excludes(o: SuiteOptions): string[] {
  return (o.exclude ?? []).flatMap((e) => ["--exclude", e]);
}

function needs(what: string, kind: TargetKind | undefined): string {
  return kind === undefined ? "no target was given" : `needs ${what}`;
}

function graded(score: number | null, none: { empty: boolean; nothing: string; reason: string }): Pick<ToolOutcome, "status" | "score" | "reason"> {
  if (none.empty) return { status: "empty", score: null, reason: none.nothing };
  if (score === null) return { status: "ungraded", score: null, reason: none.reason };
  return { status: "graded", score };
}

function place(f: Reader): Pick<Finding, "file" | "line"> {
  const file = f.value("file");
  const line = f.value("line");
  return {
    ...(typeof file === "string" && file !== "" ? { file } : {}),
    ...(typeof line === "number" && line > 0 ? { line } : {})
  };
}

function some(items: string[], max = 3): string {
  if (items.length === 0) return "the tool gave no reason";
  return items.slice(0, max).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");
}

/**
 * Reads a tool's JSON strictly. A missing or renamed field must end as an
 * error in the report: read loosely, it would look like a clean result.
 */
class Reader {
  constructor(
    private readonly data: unknown,
    private readonly path = "report"
  ) {
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${path} is not an object`);
  }

  value(key: string): unknown {
    return (this.data as Record<string, unknown>)[key];
  }

  at(key: string): Reader {
    return new Reader(this.value(key), `${this.path}.${key}`);
  }

  text(key: string): string {
    const v = this.value(key);
    return typeof v === "string" ? v : this.unexpected(key, "text");
  }

  number(key: string): number {
    const v = this.value(key);
    return typeof v === "number" && Number.isFinite(v) ? v : this.unexpected(key, "a number");
  }

  score(key: string): number | null {
    if (this.value(key) === null) return null;
    const n = this.number(key);
    return n >= 0 && n <= 100 ? n : this.unexpected(key, "a score from 0 to 100");
  }

  severity(key: string): Severity {
    const v = this.value(key);
    return v === "critical" || v === "high" || v === "medium" || v === "low" ? v : this.unexpected(key, "a severity");
  }

  list(key: string): Reader[] {
    const v = this.value(key);
    return Array.isArray(v) ? v.map((item, i) => new Reader(item, `${this.path}.${key}[${i}]`)) : this.unexpected(key, "a list");
  }

  texts(key: string): string[] {
    const v = this.value(key);
    return Array.isArray(v) ? v.map(String) : this.unexpected(key, "a list");
  }

  private unexpected(key: string, wanted: string): never {
    throw new Error(`${this.path}.${key} is not ${wanted}`);
  }
}
