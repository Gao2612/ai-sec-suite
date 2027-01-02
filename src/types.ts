export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export type Grade = "A" | "B" | "C" | "D" | "F" | "N/A";

export type LayerId = "code" | "supply" | "config" | "ingestion" | "agent";

/**
 * - `graded`: the tool ran and gave a score
 * - `ungraded`: the tool ran but withheld its score, because part of the target was not read or tested
 * - `empty`: the target holds nothing of the kind this tool reads
 * - `skipped`: the tool was not started
 * - `error`: the tool crashed, timed out, or answered in a shape this version does not know
 */
export type LayerStatus = "graded" | "ungraded" | "empty" | "skipped" | "error";

export type Verdict = "ok" | "review" | "do-not-use" | "incomplete";

/** What the suite keeps of a finding, whichever tool it comes from. */
export interface Finding {
  severity: Severity;
  rule: string;
  title: string;
  message: string;
  file?: string;
  line?: number;
  /** The code in question, on one line, cut and without what looks like a credential. Only for a published package, or with `showCode`. */
  snippet?: string;
  /** Where else the same code stands, such as in a second module format. It counts once. */
  alsoAt?: Place[];
}

export interface Place {
  file: string;
  line: number;
}

/** What a tool's own report comes down to. */
export interface ToolOutcome {
  toolVersion: string;
  status: "graded" | "ungraded" | "empty";
  /** 0 to 100, exactly as the tool gave it. null unless `status` is `graded`. */
  score: number | null;
  /** Why there is no score. */
  reason?: string;
  findings: Finding[];
  /** Limits of this result that the reader should know. */
  notes: string[];
}

export interface LayerReport {
  id: LayerId;
  title: string;
  tool: string;
  toolVersion: string | null;
  status: LayerStatus;
  score: number | null;
  grade: Grade;
  /** Share of the total in percent, after layers without a score have dropped out. */
  weight: number;
  reason?: string;
  bySeverity: Record<Severity, number>;
  /** Most severe first. */
  findings: Finding[];
  notes: string[];
}

export interface SuiteReport {
  tool: "ai-sec-suite";
  version: string;
  /** Goes up when a field is removed or changes its meaning. */
  schemaVersion: 1;
  target: string | null;
  /** For a published package, the exact version that was read, as in `npm:name@1.2.3`. */
  resolved?: string;
  /** What a package installs along with it, and with which version. The score says nothing about these. */
  dependencies?: Record<string, string>;
  /** What the lockfiles of a folder install. */
  locked?: LockedPackages;
  timestamp: string;
  verdict: Verdict;
  /** The verdict in a sentence, with its reason. */
  verdictText: string;
  summary: {
    /** null when a layer that ran has no score. */
    score: number | null;
    grade: Grade;
    /** Set when a severe finding holds the total below the weighted average. */
    cappedFrom?: number;
    bySeverity: Record<Severity, number>;
  };
  layers: LayerReport[];
  /** Lines that more than one layer reports. All of these findings are also in `layers`. */
  overlaps: Overlap[];
  /** Only with `compare`. It changes neither the score nor the verdict. */
  comparison?: Comparison;
}

/** What is different from an earlier report, or from another version. */
export interface Comparison {
  target: string | null;
  timestamp: string;
  verdict: Verdict;
  score: number | null;
  /** Most severe first, like `gone`. */
  added: Change[];
  gone: Change[];
  /** How many findings are in both. */
  unchanged: number;
  /** What the package installs now and did not then, or the other way round. Only when both reports say what it installs. */
  dependencies?: {
    added: Record<string, string>;
    gone: Record<string, string>;
    /** What the supply chain tool says about the added ones. Only for a published package, and not when that layer was left out. */
    read?: DependencyReport[];
  };
  /** What the lockfiles of a folder install now and did not then, or the other way round. Only when both reports say so. */
  packages?: {
    added: string[];
    gone: string[];
    /** Lockfiles that are not read now, and were then, or were not there. */
    notRead: Record<string, string>;
    /** What the supply chain tool says about the added ones, not when that layer was left out. */
    read?: DependencyReport[];
  };
  /** Layers that failed, or that had a result or a score then and have none now. Something new could hide there. */
  lost: LayerId[];
  notes: string[];
}

export interface LockedPackages {
  /** Each as `npm:name@1.2.3` or `pypi:name==1.2.3`. One that is not from npm or PyPI itself ends in ` from <address>`, or ` from ?` when that is not known. */
  packages: string[];
  /** Lockfiles that were not read, each with the reason. */
  notRead: Record<string, string>;
}

/** A new dependency. Its findings count for `--fail-on-new`, and never for the score and verdict of the target. */
export interface DependencyReport {
  name: string;
  /** The version as the package asks for it. */
  wanted: string;
  /** What was read: the version that gets installed now, as in `npm:name@1.2.3`. */
  target?: string;
  /** `empty` when it holds no code, and `error` when it was not read at all. */
  status: "graded" | "ungraded" | "empty" | "error";
  score: number | null;
  reason?: string;
  /** Most severe first. For an update, only those that the version before did not have. */
  findings: Finding[];
  /** For an update in a lockfile: the version before, as in `npm:name@1.2.2`. */
  replaces?: string;
  /** The version before had no score either, so this one brings nothing new to hide in. */
  unreadBefore?: boolean;
}

export interface Change extends Finding {
  layer: LayerId;
}

/** One line of the target, and what several layers report there. The most severe comes first. */
export interface Overlap {
  file: string;
  line: number;
  findings: { layer: LayerId; severity: Severity; rule: string }[];
}

export interface SuiteOptions {
  /** A folder, a file, or a package written as `npm:name` or `pypi:name`. */
  target?: string;
  /** Run only these layers. */
  layers?: LayerId[];
  /** Handed to the three static scanners unchanged. */
  exclude?: string[];
  ingestCmd?: string;
  ingestAdapter?: string;
  agentCmd?: string;
  agentAdapter?: string;
  /** Leave out the attacks that run over several turns, for an agent that only answers single questions. */
  singleTurn?: boolean;
  /** Per layer. */
  timeoutMs?: number;
  /** Folder with local checkouts of the tools, used instead of the installed ones. */
  toolsDir?: string;
  /** Show lines of code from a project or a file on this computer too. Without it, only those of published packages are shown. */
  showCode?: boolean;
  /** An earlier report, or another target that is read as well, such as the version in use. */
  compare?: string | SuiteReport;
  onLayer?: (title: string, tool: string) => void;
}

export class UsageError extends Error {}
