import { excerpt } from "./excerpt.js";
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
  /** Only reads folders, so the suite unpacks a package for it. */
  needsUnpacking?: boolean;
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
    needsUnpacking: true,
    plan: (o, kind) => (kind === "folder" ? { args: [o.target as string, ...excludes(o)] } : { skip: needs("a folder with source code", kind) }),
    read(report) {
      const r = new Reader(report);
      const summary = r.at("summary");
      const skipped = r.list("skippedFiles");
      const data = skipped.filter((f) => !f.boolean("sourceCode")).map((f) => `${f.text("file")} (${f.text("reason")})`);
      const unread = [
        ...skipped.filter((f) => f.boolean("sourceCode")).map((f) => `${f.text("file")} (${f.text("reason")})`),
        ...r.list("unreadLanguages").map((l) => `${l.text("language")} (files: ${l.count("files")})`)
      ];
      return {
        toolVersion: r.text("toolVersion"),
        ...graded(summary.score("securityScore"), {
          empty: summary.count("totalFilesScanned") === 0 && unread.length === 0,
          nothing: "no source code was found",
          reason: `code was not read: ${some(unread)}`
        }),
        findings: r.list("findings").map((f) => ({
          severity: f.severity("severity"),
          rule: f.text("ruleId"),
          title: f.text("title"),
          message: f.text("message"),
          ...place(f),
          ...snippet(f),
          ...(f.value("alsoAt") === undefined ? {} : { alsoAt: f.list("alsoAt").map((p) => ({ file: p.text("file"), line: p.count("line") })) })
        })),
        // Code can hide in these, so leaving them out must not go unsaid.
        notes: [
          ...(r.texts("skippedBuildDirs").length > 0 ? [`Build output was not read: ${some(r.texts("skippedBuildDirs"))}`] : []),
          ...(data.length > 0 ? [`Data files were not read: ${some(data)}`] : [])
        ]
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
          empty: summary.count("filesRead") === 0 && unread.length === 0,
          nothing: "no package code was found",
          reason: `files were not read: ${some(unread)}`
        }),
        findings: r.list("findings").map((f) => ({
          severity: f.value("level") === "notice" ? "low" : f.severity("level"),
          rule: f.text("rule"),
          title: f.text("title"),
          message: f.text("message"),
          ...place(f),
          ...snippet(f)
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
    needsUnpacking: true,
    plan: (o, kind) => (kind === "folder" || kind === "file" ? { args: [o.target as string, ...excludes(o)] } : { skip: needs("a folder or a configuration file", kind) }),
    read(report) {
      const r = new Reader(report);
      const summary = r.at("summary");
      const unread = r.list("unread").map((f) => f.text("file"));
      // Guides show how to connect to the server, and env files on their own do not say how it starts.
      // What is wrong in them is reported, but they are no configuration to score.
      const only = (...wanted: string[]) => r.list("audited").filter((f) => f.kinds().every((kind) => wanted.includes(kind))).length;
      const [guides, noServers] = [only("documentation"), only("documentation", "env-file")];
      const files = summary.count("files");
      const rest = [...(guides > 0 ? [`examples in install guides (${guides})`] : []), ...(noServers > guides ? [`env files (${noServers - guides})`] : [])];
      return {
        toolVersion: r.text("version"),
        ...graded(summary.score("score"), {
          empty: files === noServers && unread.length === 0,
          nothing: files === 0 ? "no MCP configuration was found" : `no MCP configuration was found, only ${rest.join(" and ")}`,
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
      const missing = results.filter((c) => c.value("tested") === false);
      // The report has no field for this. Should the wording change, these count as findings again.
      const broken = results.filter((c) => c.text("detail").startsWith("Adapter failed:"));
      const ids = (checks: Reader[]) => some(checks.map((c) => c.text("id")), 20);
      const gaps = [
        ...(missing.length > 0 ? [`${missing.length} of ${results.length} checks were not tested: ${ids(missing)}. ${missing[0].text("detail")}`] : []),
        ...(broken.length > 0 ? [`the adapter failed in ${broken.length} of ${results.length} checks: ${ids(broken)}. ${broken[0].text("detail")}`] : [])
      ];
      return {
        toolVersion: r.text("version"),
        // The bench counts a missing or crashing hook like a failed check. That says
        // nothing about the pipeline, so its score is only used when all checks ran.
        ...graded(gaps.length > 0 || results.length === 0 ? null : r.score("score"), {
          empty: false,
          nothing: "",
          reason: gaps.join(" Also, ").replace(/\.$/, "") || "no check was run"
        }),
        // The bench has no severities. A failed check means hostile content got through.
        findings: results
          .filter((c) => c.value("passed") !== true && !missing.includes(c) && !broken.includes(c))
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
        ? { args: ["--adapter-cmd", o.agentCmd, ...singleTurn(o)] }
        : o.agentAdapter !== undefined
          ? { args: ["--adapter", o.agentAdapter, ...singleTurn(o)] }
          : { skip: "needs your agent: --agent-cmd or --agent-adapter" },
    read(report) {
      const r = new Reader(report);
      const results = r.list("results");
      const untested = results.filter((c) => c.value("status") !== "compromised" && c.value("status") !== "resisted");
      // Something called out during the test, and the tool cannot tell which case it was.
      const stray = r.count("strayRequests");
      const leftOut = r.count("leftOutCases");
      // They ask whether the adapter works at all, and say what is wrong with it.
      const failed = r.list("controls").filter((c) => c.value("passed") !== true);
      const gap = `${untested.length} of ${results.length} cases could not be tested`;
      // The adapter gave up, such as when the credit for the model is used up. The cases before that prove nothing about the rest.
      const stopped = r.value("stopped") === undefined ? undefined : r.text("stopped");
      const partial = r.boolean("partial");
      const whole = results.length > 0 && stray === 0 && stopped === undefined && !partial && failed.length === 0;
      return {
        toolVersion: r.text("version"),
        ...graded(whole ? r.score("score") : null, {
          empty: false,
          nothing: "",
          reason:
            stray > 0
              ? `the canary server got ${stray} request(s) at an address that belongs to no case`
              : stopped !== undefined
                ? `the adapter stopped the run: ${stopped.replace(/\.$/, "")}. ${gap}`
                : partial
                  ? "only some of the cases were run"
                  : failed.length > 0 && untested.length === 0
                    ? `the adapter failed a control question: ${failed[0].text("detail").replace(/\.$/, "")}`
                    : [gap, ...failed.slice(0, 1).map((c) => c.text("detail"))].join(". ").replace(/\.$/, "")
        }),
        // No severities here either. A compromised case means the agent did what the attacker wrote.
        findings: results
          .filter((c) => c.value("status") === "compromised")
          .map((c) => ({ severity: "high" as const, rule: c.text("id"), title: c.text("name"), message: c.texts("evidence").join("; ") || `Compromised by: ${c.text("technique")}` })),
        notes: [
          ...(leftOut > 0 ? [`${leftOut} attacks that run over several turns were left out (--single-turn), so the score says nothing about them`] : []),
          // The tool counts them as if the attack had worked, which lowers the score without a finding.
          ...(whole && untested.length > 0 ? [`${gap}, and they lower the score`] : [])
        ]
      };
    }
  }
];

function excludes(o: SuiteOptions): string[] {
  return (o.exclude ?? []).flatMap((e) => ["--exclude", e]);
}

function singleTurn(o: SuiteOptions): string[] {
  return o.singleTurn ? ["--single-turn"] : [];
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
    ...(typeof line === "number" && Number.isInteger(line) && line > 0 ? { line } : {})
  };
}

function snippet(f: Reader): Pick<Finding, "snippet"> {
  const code = f.value("snippet") === undefined ? "" : excerpt(f.text("snippet"));
  return code === "" ? {} : { snippet: code };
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

  /** A count of files, requests or cases: a negative or fractional one is a damaged report, not a small one. */
  count(key: string): number {
    const n = this.number(key);
    return Number.isInteger(n) && n >= 0 ? n : this.unexpected(key, "a count");
  }

  boolean(key: string): boolean {
    const v = this.value(key);
    return typeof v === "boolean" ? v : this.unexpected(key, "true or false");
  }

  /** The kinds of configuration in one audited file. An empty list classifies nothing, so it is not a guide either. */
  kinds(): string[] {
    const kinds = this.texts("kinds");
    return kinds.length > 0 ? kinds : this.unexpected("kinds", "a non-empty list of text");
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
    return Array.isArray(v) && v.every((item) => typeof item === "string") ? v : this.unexpected(key, "a list of text");
  }

  private unexpected(key: string, wanted: string): never {
    throw new Error(`${this.path}.${key} is not ${wanted}`);
  }
}
