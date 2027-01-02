import assert from "node:assert/strict";
import test from "node:test";
import { npmVersion, pypiVersion } from "../src/versions.js";

const NPM = ["0.0.3", "0.1.1", "0.1.2", "0.2.0", "1.0.0-beta.2", "1.0.0", "1.0.1", "1.2.0", "1.2.10", "1.3.0-rc.1", "2.0.0-0", "2.0.0-beta.1", "2.0.0", "2.1.0", "3.0.0-alpha.1"];

test("the version of a dependency is the one that npm picks", () => {
  // Each of them is what npm itself takes from this list.
  const cases: [string, string | undefined][] = [
    ["^1.0.0", "1.2.10"], ["~1.0.0", "1.0.1"], ["^0.1.1", "0.1.2"], ["^0.0.3", "0.0.3"], ["^0", "0.2.0"], ["~0", "0.2.0"],
    ["1", "1.2.10"], ["1.x", "1.2.10"], ["1.2.*", "1.2.10"], ["1.0.0", "1.0.0"], ["=v1.0.0", "1.0.0"], [">=1.0.0 <1.2.0", "1.0.1"], ["> 2.0.0", "2.1.0"], ["<=1", "1.2.10"], ["<1", "0.2.0"],
    ["1.0.0 - 1.2", "1.2.10"], ["1.0.0 - 1.2.0", "1.2.0"], ["^0.1.0 || ^1.0.0", "1.2.10"], ["~> 1.2.0", "1.2.10"],
    // `latest` goes before the highest, and a beta only comes when it is asked for.
    ["*", "2.0.0"], ["", "2.0.0"], [">=1", "2.0.0"], ["^2.0.0", "2.0.0"], ["^2.1.0", "2.1.0"], ["^1.3.0-rc.0", "1.3.0-rc.1"], ["^3.0.0-alpha", "3.0.0-alpha.1"], [">=3.0.0", undefined], ["3.0.0-alpha.0 || >=0", "2.0.0"], ["^2.0.0-beta || *", "2.0.0"], [">=3.0.0-alpha || >=0 <0.1.0", "3.0.0-alpha.1"], ["next", "3.0.0-alpha.1"], ["latest", "2.0.0"],
    ["^4.0.0", undefined], ["nonsense", undefined], ["__proto__", undefined], ["1.2.3.4", undefined], ["99999999999999999999", undefined]
  ];
  for (const [range, wanted] of cases) assert.equal(npmVersion(range, NPM, { latest: "2.0.0", next: "3.0.0-alpha.1", odd: "9.9.9" }), wanted, range);
  // npm passes over the part that it cannot read. That could be one it reads in another way, so nothing is picked.
  assert.equal(npmVersion("1.0.0 || nonsense", NPM, { latest: "2.0.0" }), undefined);
  // A deprecated one only when there is no other.
  const old = (v: string) => v === "2.0.0" || v === "1.2.10";
  assert.equal(npmVersion("^1.0.0", NPM, { latest: "2.0.0" }, old), "1.2.0");
  assert.equal(npmVersion("^2.0.0", NPM, { latest: "2.0.0" }, old), "2.1.0");
  assert.equal(npmVersion("1.2.10", NPM, { latest: "2.0.0" }, old), "1.2.10");
  // Next to "any version", a beta is not asked for.
  assert.equal(npmVersion("3.0.0-alpha.1 || >=0", NPM, { latest: "2.0.0" }, old), "2.1.0");
});

const PYPI = ["0.9", "1.0", "1.0.post1", "1.0.1", "1.1a1", "1.1", "1.2.dev3", "1.10", "2.0b1", "2.0rc1", "2.0", "2.0+local.1", "2.1b2", "1!0.1"];

test("the version of a Python dependency is the one that pip picks", () => {
  const cases: [string, string | undefined][] = [
    [">=1,<2", "1.10"], ["~=1.0", "1.10"], ["~=1.0.0", "1.0.1"], ["==1.0", "1.0"], ["==1.0.*", "1.0.1"], ["==1.*", "1.10"], ["(>=1.0,<1.1)", "1.0.1"], ["<2.0", "1.10"], ["<=2.0,>=2.0b1", "2.0+local.1"],
    [">1.0,<1.0.1", undefined], ["===1.0", "1.0"], ["== 1.0.0", "1.0"], ["!=1!0.1,<1!0", "2.0+local.1"], ["", "1!0.1"], ["== 2.1b2", "2.1b2"], ["<2.0rc1,!=1.10", "2.0b1"], ["==2.0+local.1", "2.0+local.1"], [">=1.1a1,<1.1", undefined], [">=1.1a1,<1.1rc1", "1.1a1"],
    [">=2!0", undefined], ["nonsense", undefined], ["@ https://x.example/y.whl", undefined], [">=1.*", undefined], ["~=1", undefined], ["^1", undefined]
  ];
  for (const [range, wanted] of cases) assert.equal(pypiVersion(range, PYPI), wanted, range);
  // An early version next to `<` or `>` asks for early ones as well, as in `protobuf>=3,<7.0.0.dev0`. Next to `!=` it does not.
  const more: [string, string[], string | undefined][] = [
    [">=3,<7.0.0.dev0", ["6.0", "6.1rc1", "7.0.0rc1"], "6.1rc1"], [">1.0rc1", ["1.0", "1.1b1"], "1.1b1"], ["!=1.0rc1", ["1.0", "1.1b1"], "1.0"],
    ["<2.3.post1", ["2.3rc1"], "2.3rc1"], ["<1.3.post1", ["1.3.0.dev1", "1.3.post1.dev0"], "1.3.0.dev1"], ["<1.3", ["1.3.dev1", "1.2"], "1.2"],
    [">3.2a1", ["3.2.post1"], "3.2.post1"], [">3.1.0rc1", ["3.1.0+cu1"], "3.1.0+cu1"], [">2.3.dev1", ["2.3.0+cu1"], "2.3.0+cu1"],
    [">3.2", ["3.2.post1", "3.2+cu1"], undefined], [">3.2a1", ["3.2a1.post1", "3.2a1+cu1"], undefined], [">3.2.post1", ["3.2.post1+cu1", "3.2.post2.dev0"], "3.2.post2.dev0"], [">3.2.dev1", ["3.2.dev1+cu1", "3.2.dev2"], "3.2.dev2"]
  ];
  for (const [range, versions, wanted] of more) assert.equal(pypiVersion(range, versions), wanted, range);
  // One that was withdrawn is for those who name it.
  const yanked = (v: string) => v === "1.10" || v === "1!0.1";
  assert.equal(pypiVersion(">=1,<2", PYPI, yanked), "1.1");
  assert.equal(pypiVersion("==1.10", PYPI, yanked), "1.10");
  assert.equal(pypiVersion("==1.10", ["1.10"], () => true), "1.10");
  // No final version fits.
  assert.equal(pypiVersion("", ["1.0a1", "1.0b2"]), "1.0b2");
  // Names that are no versions stand in the way of nothing.
  assert.equal(pypiVersion(">=1", ["banana", "1.0"]), "1.0");
});

test("a range made to be slow is read in time, or not at all", () => {
  const start = Date.now();
  for (const part of ["1", "1.", "1.1.1-", "1.1.1-a.", "x", "x.", "v", "=", ">", "^", "~", " ", "||", " - ", "1 - ", "-", "1.1.1-1a", ",", "==", "==1,", ">=1", "!", "1!", "(", ".dev", "a", "+a", "+a.", "*", "1.1.1+", "\n", "v=", "1 "]) {
    for (const long of [part.repeat(3e5), `1.1.1-${part.repeat(900)}!`, `>=1${part.repeat(900)}!`, part.repeat(900)]) {
      npmVersion(long, NPM, { latest: "2.0.0" });
      npmVersion("*", [long, "1.0.0"], {});
      pypiVersion(long, PYPI);
      pypiVersion("", [long, "1.0"]);
    }
  }
  assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});
