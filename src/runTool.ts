import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);

/** The tool's own command, from a local checkout or from this package's dependencies. */
function commandOf(tool: string, toolsDir: string | undefined): string {
  const manifest = toolsDir === undefined ? require.resolve(`${tool}/package.json`) : path.resolve(toolsDir, tool, "package.json");
  const { bin } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { bin: Record<string, string> };
  const command = path.join(path.dirname(manifest), bin[tool]);
  if (!fs.existsSync(command)) throw new Error(`${command} is missing, so the tool has not been built`);
  return command;
}

/**
 * Runs a tool in a process of its own and returns its JSON report. The report
 * goes through a file, so nothing an adapter prints can end up in it. Exit
 * codes are not looked at: some tools leave with 1 when they find something.
 */
export async function runTool(tool: string, args: string[], options: { toolsDir?: string; timeoutMs: number }): Promise<unknown> {
  const command = commandOf(tool, options.toolsDir);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-sec-suite-"));
  const file = path.join(dir, "report.json");
  try {
    const { code, stderr, timedOut } = await new Promise<{ code: number | null; stderr: string; timedOut: boolean }>((resolve, reject) => {
      const child = spawn(process.execPath, [command, ...args, "--format", "json", "--output", file], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      let timedOut = false;
      child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-4000)));
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5000).unref();
      }, options.timeoutMs);
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        child.stderr.destroy();
        resolve({ code, stderr, timedOut });
      });
    });
    if (timedOut) throw new Error(`no result within ${options.timeoutMs / 1000} seconds`);
    if (!fs.existsSync(file)) throw new Error(stderr.trim().split("\n")[0] || `ended with exit code ${code} and no report`);
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
