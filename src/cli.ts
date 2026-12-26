#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { LAYERS } from "./layers.js";
import { formatJson, formatText } from "./report.js";
import { runSelfTest } from "./selfTest.js";
import { runSuite } from "./suite.js";
import { UsageError, type LayerId } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `ai-sec-suite v${VERSION}
Runs five defensive scanners over an AI project and puts the results in one report.

Usage:
  ai-sec-suite <target> [options]
  ai-sec-suite --self-test

Target:
  <folder>                    An MCP server, agent or AI app
  <file>                      An MCP configuration file, or a .tgz, .tar.gz, .whl or .zip package
  npm:<name>, pypi:<name>     A published package. It is downloaded and read, never installed

Layers:
${LAYERS.map((l) => `  ${l.id.padEnd(12)}${l.title.padEnd(24)}${l.tool}`).join("\n")}

Options:
  --ingest-cmd "<command>"    Program that wraps your document pipeline, for the ingestion layer
  --ingest-adapter <file>     The same as an ES module
  --agent-cmd "<command>"     Program that wraps your agent, for the agent layer
  --agent-adapter <file>      The same as an ES module
  --layers <a,b>              Run only these layers
  --exclude <path>            Handed to the code, supply and config layers (repeatable)
  --format <text|json>        Report format (default: text)
  --output <file>             Write the report to a file and still print it as text
  --fail-under <score>        Exit with 1 when the total is lower, or when there is no total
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
        layers: { type: "string" },
        exclude: { type: "string", multiple: true },
        format: { type: "string", default: "text" },
        output: { type: "string" },
        "fail-under": { type: "string" },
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
  if (format !== "text" && format !== "json") throw new UsageError(`--format takes text or json, not "${format}"`);
  if (positionals.length > 1) throw new UsageError(`Only one target is allowed, and "${positionals[1]}" is a second one`);
  if (values["ingest-cmd"] !== undefined && values["ingest-adapter"] !== undefined) throw new UsageError("Use only one of --ingest-cmd and --ingest-adapter");
  if (values["agent-cmd"] !== undefined && values["agent-adapter"] !== undefined) throw new UsageError("Use only one of --agent-cmd and --agent-adapter");
  const failUnder = wholeNumber("fail-under", values["fail-under"], 0, 100);
  const timeout = wholeNumber("timeout", values.timeout, 1, 86_400);

  if (values["self-test"]) {
    const cases = await runSelfTest({ toolsDir: values["tools-dir"], onLayer: progress });
    for (const c of cases) console.log(`${formatText(c.report)}\n\n${c.problems.length === 0 ? "pass" : "FAIL"}  ${[c.name, ...c.problems].join("\n      ")}\n`);
    return cases.every((c) => c.problems.length === 0) ? 0 : 1;
  }

  const report = await runSuite({
    target: positionals[0],
    layers: readLayers(values.layers),
    exclude: values.exclude,
    ingestCmd: values["ingest-cmd"],
    ingestAdapter: values["ingest-adapter"],
    agentCmd: values["agent-cmd"],
    agentAdapter: values["agent-adapter"],
    timeoutMs: timeout === undefined ? undefined : timeout * 1000,
    toolsDir: values["tools-dir"],
    onLayer: progress
  });
  const text = format === "json" ? formatJson(report) : formatText(report);
  if (output === undefined) {
    console.log(text);
  } else {
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, `${text}\n`);
    console.log(formatText(report));
    console.error(`Report written to ${output}`);
  }
  if (failUnder === undefined) return 0;
  const { score } = report.summary;
  if (score !== null && score >= failUnder) return 0;
  console.error(score === null ? "Failing: there is no total to compare" : `Failing: the total is ${score}, below ${failUnder}`);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof UsageError ? `${err.message}\nRun ai-sec-suite --help for usage.` : `ai-sec-suite failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  }
);
