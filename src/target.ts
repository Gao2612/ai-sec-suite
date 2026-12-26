import fs from "node:fs";
import { UsageError } from "./types.js";

export type TargetKind = "folder" | "archive" | "file" | "package";

export function kindOf(target: string): TargetKind {
  if (/^(?:npm|pypi):./.test(target)) return "package";
  if (!fs.existsSync(target)) throw new UsageError(`No such file or folder: ${target}\nFor a published package, write npm:<name> or pypi:<name>.`);
  if (fs.statSync(target).isDirectory()) return "folder";
  return /\.(?:tgz|tar\.gz|whl|zip)$/i.test(target) ? "archive" : "file";
}
