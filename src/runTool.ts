import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

/** How long a tool gets to clean up after itself before it is killed. */
const GRACE_MS = 2000;
/** On Windows there are no process groups, and only the tool itself is stopped. */
const GROUPS = process.platform !== "win32";

const running = new Set<{ child: ChildProcess; dir: string }>();

/** The tool's own command, from a local checkout or from this package's dependencies. */
function commandOf(tool: string, toolsDir: string | undefined): string {
  const manifest = toolsDir === undefined ? require.resolve(`${tool}/package.json`) : path.resolve(toolsDir, tool, "package.json");
  const { bin } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { bin: Record<string, string> };
  const command = path.join(path.dirname(manifest), bin[tool]);
  if (!fs.existsSync(command)) throw new Error(`${command} is missing, so the tool has not been built`);
  return command;
}

/** Signals the tool and everything it started. */
function signal(child: ChildProcess, name: NodeJS.Signals): void {
  try {
    if (GROUPS && child.pid !== undefined) process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    // Already gone.
  }
}

/** Stops every tool that is still running, for when the suite itself is interrupted. */
export function stopTools(): void {
  for (const { child, dir } of running) {
    signal(child, "SIGTERM");
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.on("exit", stopTools);

export interface RunToolOptions {
  toolsDir?: string;
  timeoutMs: number;
  /**
   * Start the tool in an empty folder. Needed for every tool that reads a
   * target: an interpreter it uses may load code from the current folder, and
   * that folder is often the project under test.
   */
  isolated: boolean;
}

/**
 * Runs a tool in a process of its own and returns its JSON report. The report
 * goes through a file, so nothing an adapter prints can end up in it. Exit
 * codes are not looked at: some tools leave with 1 when they find something.
 */
export async function runTool(tool: string, args: string[], options: RunToolOptions): Promise<unknown> {
  const command = commandOf(tool, options.toolsDir);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-sec-suite-"));
  const file = path.join(dir, "report.json");
  const empty = path.join(dir, "empty");
  try {
    fs.mkdirSync(empty);
    const { ending, stderr, timedOut } = await new Promise<{ ending: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
      const child = spawn(process.execPath, [command, ...args, "--format", "json", "--output", file], {
        cwd: options.isolated ? empty : undefined,
        stdio: ["ignore", "ignore", "pipe"],
        detached: GROUPS
      });
      const entry = { child, dir };
      running.add(entry);
      let stderr = "";
      let timedOut = false;
      child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-4000)));
      const timer = setTimeout(() => {
        timedOut = true;
        signal(child, "SIGTERM");
        setTimeout(() => signal(child, "SIGKILL"), GRACE_MS).unref();
      }, options.timeoutMs);
      child.on("error", (err) => {
        clearTimeout(timer);
        running.delete(entry);
        reject(err);
      });
      child.on("exit", (code, name) => {
        clearTimeout(timer);
        running.delete(entry);
        // Helpers that an adapter left behind.
        if (GROUPS) signal(child, "SIGKILL");
        child.stderr.destroy();
        resolve({ ending: name === null ? `exit code ${code}` : name, stderr, timedOut });
      });
    });
    if (timedOut) throw new Error(`no result within ${options.timeoutMs / 1000} seconds`);
    if (!fs.existsSync(file)) throw new Error(stderr.trim().split("\n")[0] || `ended with ${ending} and no report`);
    return parse(fs.readFileSync(file, "utf8"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(text.trim() === "" ? "its report is empty" : "its report is not valid JSON");
  }
}
