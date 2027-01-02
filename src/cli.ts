#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { readReport, whatIsNew } from "./compare.js";
import { LAYERS } from "./layers.js";
import { formatJson, formatText } from "./report.js";
import { formatSarif, type SarifContext } from "./sarif.js";
import { runSelfTest } from "./selfTest.js";
import { runSuite } from "./suite.js";
import { kindOf } from "./target.js";
import { SEVERITIES, UsageError, type LayerId } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `ai-sec-suite v${VERSION}
Runs five defensive scanners over an AI project and puts the results in one report.

Usage:
  ai-sec-suite <target> [options]
  ai-sec-suite --self-test

Target:
  <folder>                    An MCP server, agent or AI app
  <file>                      An MCP configuration file, a .tgz, .tar.gz, .whl or .zip package,
                              or an MCP bundle (.mcpb, .dxt)
  npm:<name>, pypi:<name>     A published package. It is downloaded and read, never installed

Layers:
${LAYERS.map((l) => `  ${l.id.padEnd(12)}${l.title.padEnd(24)}${l.tool}`).join("\n")}

Options:
  --ingest-cmd "<command>"    Program that wraps your document pipeline, for the ingestion layer
  --ingest-adapter <file>     The same as an ES module
  --agent-cmd "<command>"     Program that wraps your agent, for the agent layer
  --agent-adapter <file>      The same as an ES module
  --single-turn               Leave out attacks over several turns, for an agent without conversations
  --layers <a,b>              Run only these layers
  --exclude <path>            Handed to the code, supply and config layers (repeatable)
  --show-code                 Show the lines of code behind the findings for a folder or a file too,
                              as for a published package. Known kinds of credentials are masked
  --format <text|json|sarif>  Report format (default: text)
  --output <file>             Write the report to a file and still print it as text
  --fail-under <score>        Exit with 1 when the total is lower, or when there is no total
  --compare <report|target>   Say what is new since an earlier JSON report, or since another target such
                              as npm:<name>@<version in use>. Score and verdict stay as they are. The new
                              dependencies of a published package are read as well, and so is what is new or
                              updated in the lockfiles of a project
  --fail-on-new <severity>    With --compare: exit with 1 when a finding is new that is critical, high,
                              medium or low, or worse, also in a new dependency, and when a layer failed or
                              lost its result, or a new dependency or a lockfile could not be read in full
  --timeout <seconds>         Time allowed per layer (default: 900)
  --tools-dir <folder>        Use built checkouts of the tools from this folder
  --self-test                 Run the whole chain on the bundled samples
  -h, --help                  Show this help
  -v, --version               Show the version

Exit codes: 0 done, 1 --fail-under or --self-test failed, 2 wrong usage.`;

function readArgs(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "ingest-cmd": { type: "string" },
        "ingest-adapter": { type: "string" },
        "agent-cmd": { type: "string" },
        "agent-adapter": { type: "string" },
        "single-turn": { type: "boolean" },
        layers: { type: "string" },
        "show-code": { type: "boolean" },
        exclude: { type: "string", multiple: true },
        format: { type: "string", default: "text" },
        output: { type: "string" },
        "fail-under": { type: "string" },
        compare: { type: "string" },
        "fail-on-new": { type: "string" },
        timeout: { type: "string" },
        "tools-dir": { type: "string" },
        "self-test": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" }
      }
    });
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

function wholeNumber(name: string, value: string | undefined, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const n = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(n >= min && n <= max)) throw new UsageError(`--${name} takes a whole number from ${min} to ${max}, not "${value}"`);
  return n;
}

function readLayers(value: string | undefined): LayerId[] | undefined {
  return value?.split(",").map((part) => {
    const layer = LAYERS.find((l) => l.id === part.trim());
    if (!layer) throw new UsageError(`--layers takes ${LAYERS.map((l) => l.id).join(", ")}, not "${part.trim()}"`);
    return layer.id;
  });
}

/**
 * Finds out about a wrong --output before the scan and not after it, and
 * removes the last run's report. That report quotes the problems it found, so
 * inside the target they would be found again, and after a crash an old pass
 * would still lie there.
 */
function prepareOutput(output: string): void {
  try {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    if (!fs.existsSync(output)) return fs.accessSync(path.dirname(path.resolve(output)), fs.constants.W_OK);
    const stat = fs.statSync(output);
    if (stat.isDirectory()) throw new Error("it is a folder");
    fs.accessSync(output, fs.constants.W_OK);
    if (stat.isFile() && isOwnReport(output)) fs.rmSync(output);
  } catch (err) {
    throw new UsageError(`Cannot write the report to ${output}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function isOwnReport(file: string): boolean {
  const start = Buffer.alloc(400);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, start);
  } finally {
    fs.closeSync(fd);
  }
  return /^(?:ai-sec-suite v\d|\{\s*"tool": "ai-sec-suite"|\{\s*"\$schema": "[^"]*sarif[^"]*"[^]*"name": "ai-sec-suite")/.test(start.toString("utf8"));
}

/** The file behind an adapter. For a command it is the first word that is a file, as in `python3 my_agent.py`. */
function adapterFile(module: string | undefined, command: string | undefined): string | undefined {
  const words = module !== undefined ? [module] : (command?.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
  return words.find((w) => fs.statSync(w, { throwIfNoEntry: false })?.isFile());
}

function progress(title: string, tool: string): void {
  console.error(`Checking ${title} with ${tool}`);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = readArgs(argv);
  if (values.help || argv.length === 0) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  const { format, output } = values;
  if (format !== "text" && format !== "json" && format !== "sarif") throw new UsageError(`--format takes text, json or sarif, not "${format}"`);
  if (positionals.length > 1) throw new UsageError(`Only one target is allowed, and "${positionals[1]}" is a second one`);
  if (values["ingest-cmd"] !== undefined && values["ingest-adapter"] !== undefined) throw new UsageError("Use only one of --ingest-cmd and --ingest-adapter");
  if (values["agent-cmd"] !== undefined && values["agent-adapter"] !== undefined) throw new UsageError("Use only one of --agent-cmd and --agent-adapter");
  if (values["single-turn"] && values["agent-cmd"] === undefined && values["agent-adapter"] === undefined) throw new UsageError("--single-turn needs --agent-cmd or --agent-adapter");
  const failOnNew = SEVERITIES.find((s) => s === values["fail-on-new"]);
  if (values["fail-on-new"] !== undefined && failOnNew === undefined) throw new UsageError(`--fail-on-new takes ${SEVERITIES.join(", ")}, not "${values["fail-on-new"]}"`);
  if (failOnNew !== undefined && values.compare === undefined) throw new UsageError("--fail-on-new needs --compare");
  const failUnder = wholeNumber("fail-under", values["fail-under"], 0, 100);
  const timeout = wholeNumber("timeout", values.timeout, 1, 86_400);
  for (const name of ["ingest-cmd", "ingest-adapter", "agent-cmd", "agent-adapter", "output", "tools-dir", "compare"] as const) {
    if (values[name]?.trim() === "") throw new UsageError(`--${name} is empty`);
  }

  if (values["self-test"]) {
    const cases = await runSelfTest({ toolsDir: values["tools-dir"], onLayer: progress });
    for (const c of cases) console.log(`${formatText(c.report)}\n\n${c.problems.length === 0 ? "pass" : "FAIL"}  ${[c.name, ...c.problems].join("\n      ")}\n`);
    return cases.every((c) => c.problems.length === 0) ? 0 : 1;
  }

  // Before the last report is removed, which can be the same file.
  const compare = values.compare === undefined ? undefined : (readReport(values.compare) ?? values.compare);
  if (typeof compare === "string") kindOf(compare);
  if (output !== undefined) prepareOutput(output);
  const report = await runSuite({
    target: positionals[0],
    compare,
    layers: readLayers(values.layers),
    exclude: values.exclude,
    ingestCmd: values["ingest-cmd"],
    ingestAdapter: values["ingest-adapter"],
    agentCmd: values["agent-cmd"],
    agentAdapter: values["agent-adapter"],
    singleTurn: values["single-turn"],
    timeoutMs: timeout === undefined ? undefined : timeout * 1000,
    toolsDir: values["tools-dir"],
    showCode: values["show-code"],
    onLayer: progress
  });
  const context: SarifContext = {
    cwd: process.cwd(),
    adapters: { ingestion: adapterFile(values["ingest-adapter"], values["ingest-cmd"]), agent: adapterFile(values["agent-adapter"], values["agent-cmd"]) }
  };
  const text = format === "json" ? formatJson(report) : format === "sarif" ? formatSarif(report, context) : formatText(report);
  if (output === undefined) {
    console.log(text);
  } else {
    fs.writeFileSync(output, `${text}\n`);
    console.log(formatText(report));
    console.error(`Report written to ${output}`);
  }
  const { score } = report.summary;
  const failures: string[] = [];
  if (failUnder !== undefined && score === null) failures.push("there is no total to compare");
  else if (failUnder !== undefined && (score as number) < failUnder) failures.push(`the total is ${score}, below ${failUnder}`);
  if (failOnNew !== undefined && report.comparison !== undefined) failures.push(...whatIsNew(report.comparison, failOnNew));
  for (const failure of failures) console.error(`Failing: ${failure}`);
  return failures.length > 0 ? 1 : 0;
}

// Leaving through exit() also stops the tools that are still running.
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
process.on("SIGHUP", () => process.exit(129));
// A reader that stops early, such as `| head`, must not change the exit code.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code !== "EPIPE") throw err;
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof UsageError ? `${err.message}\nRun ai-sec-suite --help for usage.` : `ai-sec-suite failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  }
);
