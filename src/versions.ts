/**
 * Which version npm or pip picks for a dependency such as `^1.2.0` or
 * `>=1,<2`. Undefined when none of them fits, or when what it asks for cannot
 * be read.
 */

/** What goes wrong with a longer one is no question of versions. */
const LONGEST_RANGE = 2000;
type Order = -1 | 0 | 1;
const order = <T extends number | string>(a: T, b: T): Order => (a < b ? -1 : a > b ? 1 : 0);

/** The highest one that fits, with those that `last` takes only when there is no other. */
function highest<V>(versions: string[], read: (text: string) => V | undefined, compare: (a: V, b: V) => number, fits: (v: V) => boolean, last: (text: string, v: V) => boolean): string | undefined {
  let best: { text: string; v: V; last: boolean } | undefined;
  for (const text of versions) {
    const v = read(text);
    if (v === undefined || !fits(v)) continue;
    const found = { text, v, last: last(text, v) };
    if (best === undefined || (best.last === found.last ? compare(v, best.v) > 0 : best.last)) best = found;
  }
  return best?.text;
}

// npm

interface Semver {
  numbers: [number, number, number];
  pre: (number | string)[];
}
type Comparator = { sign: "<" | "<=" | ">" | ">=" | "="; v: Semver };

const PRE = String.raw`(?:-?((?:\d+|\d*[a-z-][\da-z-]*)(?:\.(?:\d+|\d*[a-z-][\da-z-]*))*))?(?:\+[\da-z.-]+)?`;
const FULL = new RegExp(String.raw`^[v=\s]*(\d{1,16})\.(\d{1,16})\.(\d{1,16})${PRE}$`, "i");
/** `1`, `1.x`, `1.2.*`, and a full version. */
const PART = String.raw`[v=\s]*(\d{1,16}|[x*])(?:\.(\d{1,16}|[x*])(?:\.(\d{1,16}|[x*])${PRE})?)?`;
const COMPARATOR = new RegExp(`^(>=|<=|>|<|=|~>?|\\^|)${PART}$`, "i");
const HYPHEN = new RegExp(`^${PART}\\s+-\\s+${PART}$`, "i");

const readPre = (text: string | undefined) => (text === undefined ? [] : text.split(".").map((p) => (/^\d+$/.test(p) ? Number(p) : p)));

function readSemver(text: string): Semver | undefined {
  const [, major, minor, patch, pre] = FULL.exec(text.trim()) ?? [];
  const numbers = [major, minor, patch].map(Number) as Semver["numbers"];
  return numbers.every(Number.isSafeInteger) ? { numbers, pre: readPre(pre) } : undefined;
}

function compareSemver(a: Semver, b: Semver): Order {
  for (let i = 0; i < 3; i++) if (a.numbers[i] !== b.numbers[i]) return order(a.numbers[i], b.numbers[i]);
  if (a.pre.length === 0 || b.pre.length === 0) return order(b.pre.length === 0 ? 0 : 1, a.pre.length === 0 ? 0 : 1) as Order;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const [x, y] = [a.pre[i], b.pre[i]];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1;
    return order(x, y);
  }
  return 0;
}

/** Undefined for a range that cannot be read, such as the name of a tag. */
function readRange(range: string): Comparator[][] | undefined {
  const sets = range.split("||").map((part) => readSet(part.trim()));
  // npm drops a part that it cannot read. Here it could be one that npm reads in some other way.
  if (sets.includes(undefined)) return undefined;
  // Next to a `*`, what else the range names makes no difference.
  return sets.some((s) => s?.length === 0) ? [[]] : (sets as Comparator[][]);
}

function readSet(text: string): Comparator[] | undefined {
  const hyphen = HYPHEN.exec(text);
  if (hyphen !== null) {
    const [from, to] = [hyphen.slice(1, 5), hyphen.slice(5, 9)];
    return [...comparators(">=", from), ...comparators("<=", to)];
  }
  const found: Comparator[] = [];
  for (const word of text.replace(/(>=|<=|>|<|=|~>?|\^)\s+(?=[\dvx*=])/gi, "$1").split(/\s+/)) {
    const [whole, sign, ...parts] = COMPARATOR.exec(word) ?? [];
    if (whole === undefined && word !== "") return undefined;
    if (whole !== undefined) found.push(...comparators(sign, parts));
  }
  return found.every(({ v }) => v.numbers.every(Number.isSafeInteger)) ? found : undefined;
}

function comparators(sign: string, [major, minor, patch, pre]: (string | undefined)[]): Comparator[] {
  const isAny = (part: string | undefined) => part === undefined || /^[x*]$/i.test(part);
  const M = Number(major);
  const at = (numbers: Semver["numbers"], p: Semver["pre"] = []): Semver => ({ numbers, pre: p });
  const from = (v: Semver): Comparator => ({ sign: ">=", v });
  // `<2.0.0-0`, so that `^1` does not take a 2.0.0-beta.
  const below = (...numbers: Semver["numbers"]): Comparator => ({ sign: "<", v: at(numbers, [0]) });
  if (isAny(major)) return sign === "<" || sign === ">" ? [below(0, 0, 0)] : [];
  // What a part of a version leaves open ends here.
  const m = isAny(minor) ? undefined : Number(minor);
  const p = m === undefined || isAny(patch) ? undefined : Number(patch);
  const start = at([M, m ?? 0, p ?? 0], p === undefined ? [] : readPre(pre));
  const next: Semver["numbers"] = m === undefined ? [M + 1, 0, 0] : [M, m + 1, 0];
  if (sign === "^") {
    if (M > 0 || m === undefined) return [from(start), below(M + 1, 0, 0)];
    return [from(start), m > 0 || p === undefined ? below(0, m + 1, 0) : below(0, 0, p + 1)];
  }
  if (sign.startsWith("~")) return [from(start), below(...next)];
  // npm takes `>=0` for the same as `*`.
  if (sign === ">=" && start.pre.length === 0 && start.numbers.every((n) => n === 0)) return [];
  if (p !== undefined) return [{ sign: (sign || "=") as Comparator["sign"], v: start }];
  if (sign === ">") return [from(at(next))];
  if (sign === "<=") return [below(...next)];
  if (sign === "<") return [{ sign, v: at(start.numbers, [0]) }];
  return sign === ">=" ? [from(start)] : [from(start), below(...next)];
}

const HOLDS: Record<Comparator["sign"], (o: number) => boolean> = { "<": (o) => o < 0, "<=": (o) => o <= 0, ">": (o) => o > 0, ">=": (o) => o >= 0, "=": (o) => o === 0 };

function inRange(v: Semver, sets: Comparator[][]): boolean {
  return sets.some(
    (set) =>
      set.every((c) => HOLDS[c.sign](compareSemver(v, c.v))) &&
      // A beta is only taken by a range that names one of the same version.
      (v.pre.length === 0 || set.some((c) => c.v.pre.length > 0 && c.v.numbers.every((n, i) => n === v.numbers[i])))
  );
}

/** What npm installs: what `latest` points to if that is in the range, or the highest version. A deprecated one only if there is no other. */
export function npmVersion(range: string, versions: string[], tags: Record<string, unknown>, isDeprecated: (version: string) => boolean = () => false): string | undefined {
  const wanted = range.trim() || "*";
  if (wanted.length > LONGEST_RANGE) return undefined;
  const sets = readRange(wanted);
  if (sets === undefined) {
    const tagged = Object.hasOwn(tags, wanted) ? tags[wanted] : undefined;
    return versions.find((v) => v === tagged);
  }
  const fits = (v: Semver) => inRange(v, sets);
  const latest = versions.find((v) => v === tags.latest);
  const read = latest === undefined ? undefined : readSemver(latest);
  if (latest !== undefined && read !== undefined && !isDeprecated(latest) && (fits(read) || wanted === "*")) return latest;
  return highest(versions, readSemver, compareSemver, fits, isDeprecated);
}

// Python

interface Pep440 {
  text: string;
  epoch: number;
  release: number[];
  pre?: [string, number];
  post?: number;
  dev?: number;
  local: (number | string)[];
}

const PYTHON = /^\s*v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|a|b|c|rc)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z\d]+(?:[-_.][a-z\d]+)*))?\s*$/i;
const SPELLED: Record<string, string> = { alpha: "a", beta: "b", c: "rc", pre: "rc", preview: "rc" };

function readPython(text: string): Pep440 | undefined {
  const m = PYTHON.exec(text);
  if (m === null) return undefined;
  const [, epoch = "0", release, letter, n = "0", dash, post, postN = "0", dev, devN = "0", local] = m;
  const kind = letter?.toLowerCase();
  return {
    text: text.trim().toLowerCase(),
    epoch: Number(epoch),
    release: release.split(".").map(Number),
    ...(kind === undefined ? {} : { pre: [SPELLED[kind] ?? kind, Number(n)] as [string, number] }),
    ...(dash === undefined && post === undefined ? {} : { post: Number(dash ?? postN) }),
    ...(dev === undefined ? {} : { dev: Number(devN) }),
    local: local === undefined ? [] : local.toLowerCase().split(/[-_.]/).map((p) => (/^\d+$/.test(p) ? Number(p) : p))
  };
}

function compareRelease(a: Pep440, b: Pep440, length = Math.max(a.release.length, b.release.length)): Order {
  if (a.epoch !== b.epoch) return order(a.epoch, b.epoch);
  for (let i = 0; i < length; i++) if ((a.release[i] ?? 0) !== (b.release[i] ?? 0)) return order(a.release[i] ?? 0, b.release[i] ?? 0);
  return 0;
}

function comparePython(a: Pep440, b: Pep440, withLocal = true): Order {
  // 1.dev1 < 1a1 < 1rc1 < 1 < 1.post1
  const pre = (v: Pep440): [string, number] => v.pre ?? (v.post === undefined && v.dev !== undefined ? ["", 0] : ["z", 0]);
  const steps: Order[] = [compareRelease(a, b), order(pre(a)[0], pre(b)[0]), order(pre(a)[1], pre(b)[1]), order(a.post ?? -1, b.post ?? -1), order(a.dev ?? Infinity, b.dev ?? Infinity)];
  const first = steps.find((s) => s !== 0);
  if (first !== undefined || !withLocal) return first ?? 0;
  for (let i = 0; i < Math.max(a.local.length, b.local.length); i++) {
    const [x, y] = [a.local[i], b.local[i]];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    if (typeof x !== typeof y) return typeof x === "string" ? -1 : 1;
    return order(x, y);
  }
  return 0;
}

const isEarly = (v: Pep440) => v.pre !== undefined || v.dev !== undefined;

/** `>1` does not take 1.post1 or 1+local, and `>1.post1` takes what comes after the local versions of that one. */
function isAbove(v: Pep440, w: Pep440): boolean {
  if (w.dev !== undefined) return comparePython(v, { ...w, dev: w.dev + 1 }, false) >= 0;
  if (w.post !== undefined) return comparePython(v, { ...w, post: w.post + 1, dev: 0 }, false) >= 0;
  const { post, dev: _, ...base } = v;
  return comparePython(v, w, false) > 0 && (post === undefined || comparePython(base, w, false) !== 0);
}

/** One part such as `>=1.2`. Undefined when it cannot be read. */
function readSpecifier(text: string): { fits: (v: Pep440) => boolean; early: boolean; exact: boolean } | undefined {
  const [, sign, wanted, star] = /^(===|~=|==|!=|<=|>=|<|>)\s*([^\s*]+?)(\.\*)?$/.exec(text.trim()) ?? [];
  const w = wanted === undefined ? undefined : readPython(wanted);
  if (w === undefined || (star !== undefined && (!/^[!=]=$/.test(sign) || isEarly(w) || w.post !== undefined)) || (w.local.length > 0 && (star !== undefined || !/^(?:[!=]=|===)$/.test(sign)))) return undefined;
  const begins = (v: Pep440, length: number) => compareRelease(v, w, length) === 0;
  const public_ = (v: Pep440) => comparePython(v, w, w.local.length > 0);
  const same = (v: Pep440) => (star === undefined ? public_(v) === 0 : begins(v, w.release.length));
  const fits: Record<string, (v: Pep440) => boolean> = {
    "===": (v) => v.text === w.text,
    "==": same,
    "!=": (v) => !same(v),
    "<=": (v) => public_(v) <= 0,
    ">=": (v) => public_(v) >= 0,
    "~=": (v) => public_(v) >= 0 && begins(v, w.release.length - 1),
    // `<2` does not take 2.0b1.
    "<": (v) => comparePython(v, isEarly(w) ? w : { ...w, dev: 0 }, false) < 0,
    ">": (v) => isAbove(v, w)
  };
  if (sign === "~=" && w.release.length < 2) return undefined;
  return { fits: fits[sign], early: isEarly(w) && sign !== "!=", exact: star === undefined && /^={2,3}$/.test(sign) };
}

/** What pip installs: the highest version that fits. One that is not final, or was withdrawn, only if it is asked for or there is no other. */
export function pypiVersion(wanted: string, versions: string[], isYanked: (version: string) => boolean = () => false): string | undefined {
  if (wanted.length > LONGEST_RANGE) return undefined;
  const parts = wanted.replace(/^\s*\(([^()]*)\)\s*$/, "$1").split(",").filter((p) => p.trim() !== "").map(readSpecifier);
  if (parts.includes(undefined)) return undefined;
  const all = parts.filter((p) => p !== undefined);
  // A withdrawn version is for those who name it.
  const offered = all.some((p) => p.exact) ? versions : versions.filter((v) => !isYanked(v));
  const early = all.some((p) => p.early);
  return highest(offered, readPython, comparePython, (v) => all.every((p) => p.fits(v)), (_, v) => !early && isEarly(v));
}
