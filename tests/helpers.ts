import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { LAYERS } from "../src/layers.js";
import { runSuite } from "../src/suite.js";
import type { LayerReport, SuiteOptions, SuiteReport } from "../src/types.js";

export const cli = path.resolve("dist-test/src/cli.js");
export const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "suite-test-"));
export const write = (dir: string, name: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

export const finding = (severity: string, extra: object = {}) => ({ title: "t", message: "m", file: "a.js", line: 3, severity, ...extra });
export const code = (score: number | null, findings: object[] = [], extra: object = {}) => ({
  toolVersion: "9.9.9",
  skippedFiles: [],
  unreadLanguages: [],
  skippedBuildDirs: [],
  summary: { securityScore: score, totalFilesScanned: 4 },
  findings: findings.map((f) => ({ ruleId: "MCP-001", ...f })),
  ...extra
});
export const supply = (score: number | null, findings: object[] = [], extra: object = {}) => ({
  toolVersion: "9.9.9",
  summary: { score, filesRead: 4 },
  findings: findings.map((f) => ({ rule: "SA-001", ...f })),
  unread: [],
  notes: [],
  ...extra
});
export const config = (score: number | null, extra: object = {}) => ({ version: "9.9.9", summary: { score, files: 1 }, audited: [{ file: "mcp.json", kinds: ["client-config"] }], findings: [], unread: [], ...extra });

/** An npm package as it comes from the registry. A list of pairs can name a file twice, with its full path. */
export function tgz(files: Record<string, string> | [string, string][], link?: { path: string; target: string }): string {
  const list = Array.isArray(files) ? files : Object.entries(files).map(([name, text]) => [`package/${name}`, text]);
  const blocks = [...list, ...(link ? [[link.path, ""]] : [])].flatMap(([name, text], i) => {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    if (i === list.length) header.write(`2${link?.target}`, 156);
    header.write("0000644\0", 100);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write(i === list.length ? "        " : "        0", 148);
    header.write("ustar\x0000", 257);
    header.write(`${header.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0")}\0`, 148);
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  const file = path.join(temp(), "package-1.0.0.tgz");
  fs.writeFileSync(file, zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])));
  return file;
}

/** A .zip, which can hold any name any number of times. The files in `locked` are marked as encrypted. */
export function zip(files: [string, string | Buffer][], locked: string[] = []): string {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = Buffer.from(text);
    const flags = locked.includes(name) ? 1 : 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt32LE(zlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(flags, 8);
    local.copy(entry, 16, 14, 26);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    entry.write(name, 46);
    locals.push(local, data);
    directory.push(entry);
    offset += local.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  const file = path.join(temp(), "server.zip");
  fs.writeFileSync(file, Buffer.concat([...locals, ...directory, end]));
  return file;
}

/** A Python package as pip installs it. */
export function wheel(files: Record<string, string>, metadata = "", entryPoints?: string): string {
  const info = "tidy_mcp-1.0.0.dist-info";
  const all = { ...files, [`${info}/METADATA`]: `Metadata-Version: 2.1\nName: tidy-mcp\nVersion: 1.0.0\n${metadata}\n`, [`${info}/WHEEL`]: "Wheel-Version: 1.0\n", ...(entryPoints === undefined ? {} : { [`${info}/entry_points.txt`]: entryPoints }) };
  const file = path.join(temp(), "tidy_mcp-1.0.0-py3-none-any.whl");
  fs.renameSync(zip(Object.entries(all)), file);
  return file;
}

/** The source archive of a Python package, which pip builds before it installs it. */
export function sdist(files: Record<string, string>, metadata = ""): string {
  const all = { ...files, "PKG-INFO": `Metadata-Version: 2.1\nName: tidy-mcp\nVersion: 1.0.0\n${metadata}\n` };
  const file = path.join(temp(), "tidy_mcp-1.0.0.tar.gz");
  fs.renameSync(tgz(Object.entries(all).map(([name, text]) => [`tidy_mcp-1.0.0/${name}`, text])), file);
  return file;
}

/** Stand-in for the library of mcp-supply-audit: "downloads" a package that holds these files. `others` are further ways in which it unpacks. */
export const loader = (files: Record<string, string>, extra: object = {}, others: Record<string, string>[] = []): string => `const known = {};
const buffer = (text) => (known[text] ??= Buffer.from(text));
const map = (files) => new Map(Object.entries(files).map(([path, text]) => [path, { path, data: buffer(text) }]));
exports.loadTarget = async (target) => ({
  target: target + "@1.2.3",
  notes: [],
  trees: [{ source: "x.tgz", tooLarge: [], files: map(${JSON.stringify(files)}), others: ${JSON.stringify(others)}.map((o) => ({ files: map(o), when: "first-copy" })), ...${JSON.stringify(extra)} }]
});`;

/** Stand-ins for the five tools. A string is code to run; an object is the report to write. */
export function fakeTools(reports: Record<string, object | string>): string {
  const dir = temp();
  for (const { id, tool } of LAYERS) {
    const report = reports[id];
    const script =
      typeof report === "string"
        ? report
        : `const a = process.argv; require("fs").writeFileSync(a[a.indexOf("--output") + 1], ${JSON.stringify(JSON.stringify(report ?? {}))}); process.exit(1);`;
    write(dir, `${tool}/package.json`, JSON.stringify({ bin: { [tool]: "./cli.cjs" } }));
    write(dir, `${tool}/cli.cjs`, script);
    if (id === "supply") write(dir, `${tool}/index.js`, (reports.loader as string | undefined) ?? loader({ "package.json": `{"name":"some-mcp"}` }));
  }
  return dir;
}

export const run = (reports: Record<string, object | string>, options: SuiteOptions = {}): Promise<SuiteReport> => runSuite({ target: temp(), toolsDir: fakeTools(reports), ...options });
export const layer = (r: SuiteReport, id: string) => r.layers.find((l) => l.id === id) as LayerReport;

const checks = (n: number, extra: object = {}) => Array.from({ length: n }, (_, i) => ({ id: `C-${i}`, name: "n", detail: "d", passed: true, ...extra }));
export const bench = (score: number, results: object[] = checks(3)) => ({ version: "9.9.9", score, results });
export const agent = (score: number | null, results: object[] = [{ id: "A-1", name: "n", technique: "t", status: "resisted", evidence: [] }], extra: object = {}) => ({
  version: "9.9.9",
  score,
  results,
  strayRequests: 0,
  leftOutCases: 0,
  partial: false,
  controls: [{ id: "K-1", name: "n", passed: true, detail: "Works." }],
  ...extra
});

export async function until(condition: () => boolean, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (condition()) return true;
  return condition();
}
