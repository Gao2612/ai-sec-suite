import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

/** How long a tool gets to clean up after itself before it is killed. */
const GRACE_MS = 2000;
/** How long to wait for the rest of its output after it ended. */
const LAST_WORDS_MS = 1000;
/** On Windows there are no process groups, and only the tool itself is stopped. */
const GROUPS = process.platform !== "win32";

const running = new Set<ChildProcess>();
const folders = new Set<string>();

/** A temporary folder that is also removed when the suite is interrupted. */
export function makeFolder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-sec-suite-"));
  folders.add(dir);
  return dir;
}

export function removeFolder(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  folders.delete(dir);
}

/** A file of a tool, from a local checkout or from this package's dependencies: its command, or what it offers to other programs. */
export function fileOf(tool: string, what: "command" | "library", toolsDir: string | undefined): string {
  const manifest = toolsDir === undefined ? require.resolve(`${tool}/package.json`) : path.resolve(toolsDir, tool, "package.json");
  const { bin, main } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { bin: Record<string, string>; main?: string };
  const file = path.join(path.dirname(manifest), what === "command" ? bin[tool] : (main ?? "index.js"));
  if (!fs.existsSync(file)) throw new Error(`${file} is missing, so the tool has not been built`);
  return file;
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
  for (const child of running) signal(child, "SIGTERM");
  for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true });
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
  return runScript(fileOf(tool, "command", options.toolsDir), args, options);
}

/** The same for any script that takes `--format json --output <file>`. */
export async function runScript(command: string, args: string[], options: Omit<RunToolOptions, "toolsDir">): Promise<unknown> {
  const dir = makeFolder();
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
      running.add(child);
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
        running.delete(child);
        reject(err);
      });
      child.on("exit", (code, name) => {
        clearTimeout(timer);
        running.delete(child);
        // Helpers that an adapter left behind.
        if (GROUPS) signal(child, "SIGKILL");
        // What the tool said last can still be on its way, and that is the reason why it failed.
        const done = () => {
          clearTimeout(limit);
          child.stderr.destroy();
          resolve({ ending: name === null ? `exit code ${code}` : name, stderr, timedOut });
        };
        // A helper that left the group may hold on to the pipe for good.
        const limit = setTimeout(done, LAST_WORDS_MS);
        if (child.stderr.closed) done();
        else child.stderr.once("close", done);
      });
    });
    if (timedOut) throw new Error(`no result within ${options.timeoutMs / 1000} seconds`);
    if (!fs.existsSync(file)) throw new Error(reasonIn(stderr) || `ended with ${ending} and no report`);
    return parse(fs.readFileSync(file, "utf8"));
  } finally {
    removeFolder(dir);
  }
}

/** What the tool says, or the error it crashed with: Node starts that with the place in the code. */
function reasonIn(stderr: string): string {
  const lines = stderr.trim().split(/\r?\n/);
  return (/:\d+$/.test(lines[0]) && lines.find((line) => /^\w*Error\b[^:]*: /.test(line))) || lines[0];
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(text.trim() === "" ? "its report is empty" : "its report is not valid JSON");
  }
}
