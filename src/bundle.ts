import path from "node:path";

/**
 * MCP bundles, the `.mcpb` files (once `.dxt`) that a desktop app installs with
 * a double-click. Unlike a package, a bundle brings its dependencies along, and
 * its manifest.json says which command the app starts.
 */
export const BUNDLE = /\.(?:mcpb|dxt)$/i;

type Files = ReadonlyMap<string, { data: Buffer }>;

export interface Started {
  /** Files that the start command names, and that are in the bundle or the package. */
  starts: string[];
  /** What it runs, but the source scanner cannot read. */
  unread: { file: string; reason: string }[];
}

/** Undefined when there is no manifest that a desktop app could start a server from. */
export function readBundle(files: Files): Started | undefined {
  const server = manifest(files);
  if (server === undefined) return undefined;
  const base = object(server.mcp_config);
  const entry = typeof server.entry_point === "string" ? [server.entry_point] : [];
  const commands = [base, ...Object.values(object(base.platform_overrides)).map((o) => ({ ...base, ...object(o) }))];

  const starts = new Set<string>();
  const unread = new Map<string, string>();
  /** Says whether the file is a program, or at least could be one by its name. */
  const see = (file: string): boolean => {
    starts.add(file);
    if (/\.min\.[cm]?js$/i.test(file)) unread.set(file, "minified");
    else if (!SOURCE.test(file)) unread.set(file, "not a source file");
    return SOURCE.test(file);
  };
  for (const config of commands) {
    const command = typeof config.command === "string" ? config.command : undefined;
    const args = strings(config.args);
    const program = command ?? entry[0];
    const own = program === undefined ? undefined : inside(program);
    if (own !== undefined && (command === undefined || command.startsWith(HERE) || files.has(own))) {
      const file = [own, `${own}.exe`].find((f) => files.has(f));
      if (file !== undefined) see(file);
      else unread.set(own, "not in the bundle");
    } else {
      // An interpreter runs the first file it is given, whatever its name.
      let found = false;
      let absent: string | undefined;
      const module = args.includes("-m") ? args[args.indexOf("-m") + 1] : undefined;
      if (module !== undefined) found = modules(files, module).map(see).includes(true);
      for (const [i, arg] of args.entries()) {
        if (found || TAKES_A_FILE.test(args[i - 1] ?? "") || TAKES_A_FILE.test(arg.split("=")[0])) continue;
        const file = inside(arg);
        if (file === undefined) found = mentioned(arg).filter((f) => files.has(f)).map(see).includes(true);
        else if (files.has(file)) found = see(file);
        else if (arg.startsWith(HERE) && ![...files.keys()].some((f) => f.startsWith(file === "" ? "" : `${file}/`))) absent ??= file;
      }
      if (!found && absent !== undefined) unread.set(absent, "not in the bundle");
      const fetched = command === undefined ? undefined : downloaded(command, args);
      if (!found && fetched !== undefined) unread.set(fetched, "downloaded when it starts");
    }
    // Code that is loaded along with it, or that the program is told to use.
    const env = object(config.env);
    for (const file of [...args, ...strings(Object.values(env)), ...entry.map((e) => (e.startsWith(HERE) ? e : `${HERE}/${e}`))].flatMap(mentioned)) {
      if (files.has(file) && SOURCE.test(file)) see(file);
    }
    for (const file of strings([env.NODE_OPTIONS, env.BASH_ENV]).flatMap(mentioned)) if (files.has(file)) see(file);
  }
  return { starts: [...starts], unread: [...unread].map(([file, reason]) => ({ file, reason })) };
}

/**
 * Files of installed Python packages with the folder they were installed to,
 * by the list that pip leaves next to them. They are to a bundle what
 * node_modules is, but have no folder name to go by. A file that is in no list
 * stays with the bundle's own code.
 */
export function installedFiles(files: Files): Map<string, string> {
  const installed = new Map<string, string>();
  for (const [name, { data }] of files) {
    const folder = /^(.*?)[^/]+\.dist-info\/RECORD$/.exec(name)?.[1];
    if (folder === undefined) continue;
    for (const line of data.toString("utf8").split(/\r?\n/)) {
      const file = /^"((?:[^"]|"")*)"|^([^,]+)/.exec(line);
      if (file !== null) installed.set(clean(folder + (file[1]?.replaceAll('""', '"') ?? file[2])), folder);
    }
  }
  return installed;
}

/** The dependency that holds a file: its folder, with a slash at the end, or only the file. */
export function dependencyOf(file: string, installed: ReadonlyMap<string, string>): string | undefined {
  const npm = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(file)?.[0];
  const folder = installed.get(file);
  if (npm !== undefined || folder === undefined) return npm;
  const inFolder = file.startsWith(folder) ? /^[^/]+\//.exec(file.slice(folder.length))?.[0] : undefined;
  return inFolder === undefined ? file : folder + inFolder;
}

const HERE = "${__dirname}";
/** What the source scanner reads as code. */
export const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|py|go|sh|bash|zsh)$/i;
/** Options in front of a file that is not run. */
const TAKES_A_FILE = /^--(?:env-file(?:-if-exists)?|directory|project|config|with-requirements)$/;

/** The path of a file in the bundle, "" for its folder. Undefined when that depends on the user's settings. */
function inside(text: string): string | undefined {
  const rest = (text.startsWith(HERE) ? text.slice(HERE.length) : text).replaceAll("${/}", "/");
  if (rest.includes("${") || rest.startsWith("-") || (!text.startsWith(HERE) && /^[\\/]|^\w:|:\/\//.test(text))) return undefined;
  return clean(rest);
}

/** The files of the bundle that a longer text names. */
function mentioned(text: string): string[] {
  return [...text.replaceAll("${/}", "/").matchAll(/\$\{__dirname\}[\\/]+([^\s"';,:]+)/g)].map(([, name]) => clean(name));
}

export function clean(file: string): string {
  return path.posix.normalize(file.replaceAll("\\", "/")).replace(/^(?:\.{0,2}\/)+|^\.$|\/$/g, "");
}

/** The package or image that a command such as `npx` fetches and runs. */
function downloaded(command: string, args: string[]): string | undefined {
  const tool = path.posix.basename(command.replaceAll("\\", "/")).replace(/\.(?:exe|cmd)$/i, "");
  const words = [tool, ...args.filter((a) => !a.startsWith("-"))].join(" ");
  // No more than the package: the words behind it can hold a password.
  const [, runner, name] = /^(npx|pnpx|bunx|uvx|npm exec|npm x|pnpm dlx|yarn dlx|bun x|uv tool run|pipx run) (\S{1,80})/.exec(words) ?? [];
  if (runner !== undefined) return `${runner} ${name}`;
  return /^(?:docker|podman) run /.test(words) ? `${tool} run` : undefined;
}

function modules(files: Files, module: string): string[] {
  const at = module.replaceAll(".", "/");
  return [...files.keys()].filter((f) => [`${at}.py`, `${at}/__main__.py`].some((end) => f === end || f.endsWith(`/${end}`)));
}

function manifest(files: Files): Record<string, unknown> | undefined {
  try {
    const { server } = JSON.parse((files.get("manifest.json")?.data.toString("utf8") ?? "").replace(/^\uFEFF/, "")) as { server?: unknown };
    const found = object(server);
    return typeof found.entry_point === "string" || typeof object(found.mcp_config).command === "string" ? found : undefined;
  } catch {
    return undefined;
  }
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
}
