import fs from "node:fs";
import { BUNDLE } from "./bundle.js";
import { UsageError } from "./types.js";

export type TargetKind = "folder" | "archive" | "file" | "package";

export function kindOf(target: string): TargetKind {
  if (/^(?:npm|pypi):./.test(target)) return "package";
  if (!fs.existsSync(target)) throw new UsageError(`No such file or folder: ${target}\nFor a published package, write npm:<name> or pypi:<name>.`);
  const stat = fs.statSync(target);
  if (stat.isDirectory()) return "folder";
  // A pipe or a device could be read forever.
  if (!stat.isFile()) throw new UsageError(`Neither a file nor a folder: ${target}`);
  return /\.(?:tgz|tar\.gz|whl|zip)$/i.test(target) || BUNDLE.test(target) ? "archive" : "file";
}
