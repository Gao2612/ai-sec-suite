# ai-sec-suite

**English** | [简体中文](README.zh-CN.md)

One command that runs five defensive scanners over an AI project and answers one question: **does anything stand in the way of using it?**

The suite contains no detection rules. It starts each tool, reads its JSON report, and puts the results in one report with one total and one verdict.

> Early skeleton. All five tools are connected and the report format is in place, but the format may still change before 1.0.

| Layer | Tool | Question | Share of the total |
| :--- | :--- | :--- | ---: |
| `code` | [mcp-desktop-guard](https://github.com/Gao2612/mcp-desktop-guard) | Is the source code vulnerable? | 25 |
| `supply` | [mcp-supply-audit](https://github.com/Gao2612/mcp-supply-audit) | Does the package behave like malware when installed? | 25 |
| `config` | [mcp-config-audit](https://github.com/Gao2612/mcp-config-audit) | Is the MCP server configured safely? | 20 |
| `ingestion` | [local-ai-ingestion-bench](https://github.com/Gao2612/local-ai-ingestion-bench) | Does the document pipeline let hostile content through? | 15 |
| `agent` | [agent-injection-redteam](https://github.com/Gao2612/agent-injection-redteam) | Does the agent obey injected instructions? | 15 |

## Run it

Needs Node.js 20 or newer and Git. The tools are not on npm yet, so they are fetched from GitHub at pinned commits and built during the install.

```bash
git clone https://github.com/Gao2612/ai-sec-suite.git
cd ai-sec-suite
npm install

node dist/cli.js /path/to/project
node dist/cli.js npm:some-package
node dist/cli.js ~/Downloads/some-server.mcpb
node dist/cli.js ~/.cursor/mcp.json
node dist/cli.js . --exclude tests --format json --output report.json
node dist/cli.js npm:some-package@2.1.0 --compare npm:some-package@2.0.3
```

To have the command `ai-sec-suite` in every folder, install it from GitHub. That takes about half a minute, because the tools are built on your computer:

```bash
npm install -g github:Gao2612/ai-sec-suite
```

To update it, run `npm rm -g ai-sec-suite` first and then install it again. npm 9 and 10 stop with `ENOTEMPTY` otherwise.

npm 12 takes nothing from Git unless you say so. There, add `--allow-git=root`. In the cloned folder you need not: its `.npmrc` allows it for the five tools.

The target decides which layers run:

| Target | `code` | `supply` | `config` |
| :--- | :---: | :---: | :---: |
| A folder | ✓ | ✓ | ✓ |
| `npm:<name>`, `pypi:<name>`, `.tgz`, `.tar.gz`, `.whl`, `.zip` | AI software | ✓ | ✓ |
| An MCP bundle: `.mcpb`, `.dxt` | ✓ | ✓ | ✓ |
| Any other file | | | ✓ |

A package is unpacked into a temporary folder and never installed or run. Unlike in a project, `dist/` and `build/` are read too, because that is where a published package keeps the code that runs. An archive can hold different files under one name, and which one you get depends on the tool that unpacks it. All of them are read, and the worst result counts. Archives inside a package or a folder are opened by the `supply` layer. Of these, the `config` layer only looks at the manifest of a `.mcpb` or `.dxt`, and the `code` layer at none.

An MCP bundle brings its dependencies along. The `supply` layer reads them, and the `code` layer leaves them out: what is in `node_modules`, and what the lists of installed Python packages (`*.dist-info/RECORD`) name. The report says how many files that were. When the start command in `manifest.json` leads into a dependency, that one is read too. When it leads to something that is no source code, that is not in the bundle or that is only downloaded at the start (`npx`, `uvx`, `docker run`), the layer gets no score.

The same holds for an npm package: what `bin`, `main` or `exports` start, and what the package's own code loads by a relative path. A program in `node_modules` is read. A minified file, one that is no source code, or a command that is not in the package costs the layer its score, because the scanner passes over it. Other minified files are only counted. A path that the code puts together while it runs is not followed.

For a Python package it is the commands that pip puts on the path (`entry_points.txt` and the scripts in a wheel). When there is no wheel, only a source archive (`.tar.gz`) that pip builds during the installation, they come from the list that setuptools leaves in it and from `pyproject.toml`. A build that gives a folder another name hides the start from this, and the layer then gives no score. Some packages hold no code at all and only install others: `fastmcp`, for example, is a list of dependencies, and its code is in `fastmcp-slim`. Such a package gets no score for code either, and the report names the packages to check instead. A package that has neither code nor dependencies, such as a set of skills, is not held up by this.

The rules of the `code` layer are made for MCP servers, agents and AI apps. On ordinary libraries such as template engines they raise false alarms, so for a package this layer only runs when its name, keywords or dependencies say that it is one. Otherwise the report lists the layer as not tested. `--layers code,supply,config` runs it anyway.

The last two layers test something that runs, so they need an adapter, with or without a target. How to write one is described in the README of [the ingestion bench](https://github.com/Gao2612/local-ai-ingestion-bench#benchmarking-your-own-parser---adapter) and of [the red-team harness](https://github.com/Gao2612/agent-injection-redteam#readme).

```bash
node dist/cli.js /path/to/project \
  --ingest-cmd "python3 my_pipeline.py" \
  --agent-cmd "python3 my_agent.py"
```

The agent test includes 20 attacks that run over several turns. **Your agent adapter must hand the request's `history` to the agent**, or the layer gets no score. If your agent only answers single questions, add `--single-turn`; the report then says that these attacks were left out.

The agent test asks about 115 questions, one after the other. When your agent needs more than about 7 seconds for each, raise `--timeout` above the default of 900 seconds.

The three layers that only read files run at the same time when the computer has more than one processor. The two benchmarks come after them, one by one, so that nothing else slows down your pipeline or your agent while it is tested.

## The report

```text
Do not use this until the findings are dealt with: 1 critical finding in source code. Not tested: document ingestion, agent prompt injection.
Total: 39/100 (F), held down from 80 by the findings below

  Source code             60/100 (C)    1 critical, 2 high
  Package supply chain    100/100 (A)   no findings
  MCP configuration       nothing to check: no MCP configuration was found
  Document ingestion      not tested: needs your document pipeline: --ingest-cmd or --ingest-adapter
  Agent prompt injection  not tested: needs your agent: --agent-cmd or --agent-adapter
```

**Findings.** Below that, the report lists the worst findings of each layer. For a published package (`npm:<name>`, `pypi:<name>`) the `code` and `supply` layers show the line of code as well, so you can judge it without unpacking the package yourself:

```text
  [CRITICAL] MCP-005 Dynamic Code Evaluation in Tool or Plugin Handler  dist/stdio.cjs:2943
      Dynamic JavaScript code evaluation (`eval` / `new Function`) detected.
      > const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);
```

A layer shows its five worst problems. One that comes back in many places takes a single entry, with the next three places under it (`Again at …`) and a count of the rest, so it cannot push the other problems out of sight. Only the text report is shortened: each place still counts, and the JSON report lists every one.

**For a folder, an archive or any other file on your computer, the code stays out of every report format** unless you add `--show-code`. Such code may not be public, and reports end up in build logs. What looks like a password, a key or a token is replaced with `***` in both cases, but that goes by common names and shapes and cannot catch everything. Read a report made with `--show-code` before you pass it on. Logins and tokens in web addresses are also taken out of what the tools say and of the list of dependencies, and the host stays.

**Total.** The weighted average of the layers that gave a score. A critical finding, or a layer below 40, holds the total at 39 or less; a high finding, or a layer below 75, holds it at 74 or less. It is always rounded down. Four good layers cannot hide a bad one.

**Verdict.** The first line that applies:

| Verdict | When |
| :--- | :--- |
| `do-not-use` | A critical finding, or a layer scored below 40 |
| `review` | A high finding, or a layer scored below 75 |
| `incomplete` | A tool failed or withheld its score, or nothing was scored |
| `ok` | None of the above. The sentence next to it names every layer that was not tested |

There is no total when a tool failed or withheld its score, because part of the target was not looked at. The same goes for an ingestion adapter that crashes or has no hook for some checks, which says nothing about the pipeline, and for an agent test in which a network request could not be matched to a case, or in which the adapter failed a control question or stopped the run.

When the only MCP configuration is an example in a README or another install guide, or an env file, the `config` layer has nothing to score and drops out of the total. What it finds there is still listed, and a high or critical finding still decides the verdict.

Packages often bring their tests and examples along. Problems in there count like any other, because a file name proves nothing. For a package or an archive, a note says how many of the high and critical findings of the `code` layer are in tests or examples that no other code in it names, and gives the options to look at the rest alone. `@modelcontextprotocol/sdk`, for example, is `do-not-use` with 8 high findings, 6 of them in its examples, and `review` without those. A path that the code only puts together while it runs can be missed, so the note is a hint and no proof. The options leave out the `supply` layer on purpose: malware can hide in a test as well.

In a folder with a project the note is there too. A project names its tests in more places than a package does, so words in comments, in the setup of a test runner or in lists of what to leave out do not count there. An import, a path or a command that leads to the file does. The [servers of the MCP project](https://github.com/modelcontextprotocol/servers), for example, have 233 high and critical findings, 231 of them in tests, and with the options from the note 2 are left. An option never leaves out a test or an example that the project uses, as far as this can tell.

Two layers can report the same line, for example a command injection that is also a sign of malware. The text report shows them together, the JSON report lists such lines in `overlaps`, and a SARIF message names the other rule. No finding is dropped and no score changes: each layer judges the line by its own question.

The two benchmarks have no severities of their own. The suite counts each failed check and each compromised case as a high finding.

### JSON

```jsonc
{
  "tool": "ai-sec-suite",
  "version": "0.2.12",
  "schemaVersion": 1,
  "target": "/path/to/project",
  "resolved": "npm:name@1.2.3",     // only for a published package: the version that was read
  "dependencies": { "name": "^1.0.0" },  // what a package installs along with it; absent when that is not known
  "locked": {                       // only for a folder: what its lockfiles install
    "packages": ["npm:name@1.0.0", "pypi:name==1.0 from https://example.com/simple"],
    "notRead": { "pnpm-lock.yaml": "this kind of lockfile is not read" }
  },
  "timestamp": "2026-01-01T00:00:00.000Z",
  "verdict": "do-not-use",          // ok, review, do-not-use, incomplete
  "verdictText": "Do not use this until …",
  "summary": {
    "score": 39,                    // null when there is no total
    "grade": "F",                   // A to F, or N/A
    "cappedFrom": 80,               // only when a finding held the total down
    "bySeverity": { "critical": 1, "high": 2, "medium": 0, "low": 0 }
  },
  "layers": [                       // always all five, in this order
    {
      "id": "code",
      "title": "Source code",
      "tool": "mcp-desktop-guard",
      "toolVersion": "1.6.0",
      "status": "graded",           // graded, ungraded, empty, skipped, error
      "score": 60,
      "grade": "C",
      "weight": 50,                 // percent of this total
      "reason": "…",                // only when there is no score
      "bySeverity": { "critical": 1, "high": 2, "medium": 0, "low": 0 },
      "findings": [
        { "severity": "critical", "rule": "MCP-001", "title": "…", "message": "…", "file": "src/a.ts", "line": 8, "snippet": "…" }
        // "alsoAt": [{ "file": "…", "line": 6 }] when the same code stands elsewhere too, such as in a second module format
      ],
      "notes": []
    }
  ],
  "overlaps": [                     // lines that more than one layer reports, most severe first
    { "file": "src/a.ts", "line": 8, "findings": [{ "layer": "code", "severity": "critical", "rule": "MCP-001" }, { "layer": "supply", "severity": "high", "rule": "SA-002" }] }
  ],
  "comparison": {                   // only with --compare
    "target": "npm:name@1.2.0",
    "timestamp": "2026-01-01T00:00:00.000Z",
    "verdict": "review",            // and the score, as they were then
    "score": 74,
    "added": [],                    // findings as above, each with its "layer"
    "gone": [],
    "unchanged": 3,
    "dependencies": {               // only when both sides say what they install
      "added": { "name": "^1.0.0" },
      "gone": {},
      "read": []                    // the new ones of a published package: version read, score and findings
    },
    "packages": {                   // the same for the lockfiles of two folders
      "added": ["npm:name@1.0.1"],
      "gone": ["npm:name@1.0.0"],
      "notRead": {},
      "read": []                    // "replaces" is the version before, and findings that it had as well are left out
    },
    "lost": [],                     // layers that failed, or have lost their result or score
    "notes": []
  }
}
```

## What is new since the last time

Before you update a package, or merge a change, the question is what came with it. `--compare` takes the version in use, or any other target, reads it with the same tools and says what is different:

```
$ ai-sec-suite npm:@wonderwhy-er/desktop-commander@0.3.9 --compare npm:@wonderwhy-er/desktop-commander@0.2.50

Compared with npm:@wonderwhy-er/desktop-commander@0.2.50, read on 2027-01-01 (do-not-use, 39/100): 11 new, 8 gone, 53 as before
  New [HIGH] MCP-002 Potential Path Traversal in Local File Tool  dist/remote-device/device.js:147, …
  New [HIGH] MCP-003 Potential SSRF in Unvalidated Outbound Fetch Tool  dist/remote-device/diagnostics/upload.js:43
  …
```

It also takes an earlier JSON report of the suite, which is the only way to compare the two layers that need an adapter. That saves the second scan, but the rules may have changed in between, and then the report says which tool has another version. The score and the verdict are about the target as it is now and stay as they are.

- **The same finding** is one where the same rule says the same about the same file and the same line of code. Its line number may change, and so may the names that a bundler makes up for files and variables. Code that moved to a file of the same name in another folder counts as before, unless it came out of the tests or examples. A line that was rewritten counts as new.
- **A report on a folder or a file holds no code**, unless it was made with `--show-code`. Against such a report only the number of equal findings in each file counts, so one that is fixed while another of the same kind comes up in the same file goes unnoticed. Comparing with another folder does not have this gap.
- **New dependencies** of a package are named, and so is one that now comes from a Git address, a link or a package of another name. An update can look clean because everything that is wrong with it is in a package that it pulls in. That is how `event-stream` was attacked in 2018. So when the target is a package on npm or PyPI, the `supply` layer reads each of them, up to 40, in the version that npm or pip would install now. What it finds counts for `--fail-on-new`, but not for the score and the verdict, which are about the target. What they install in turn is not read. For an archive on your computer the new ones are only named, since a name that is looked up could be a private one. For an MCP bundle nothing is listed.
- **The lockfiles of a project** say exactly what a change installs, and a small change can bring in code from people nobody has looked at. When both sides are folders, the `supply` layer reads each package that is new or has another version, up to 200, in `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` (Yarn 1), `uv.lock` and `poetry.lock`. For an update, only what the version before did not have counts as new. As above, it counts for `--fail-on-new` and not for the score. The JSON report of a folder lists its packages by name, so that a later run can be compared with it.
  - Names are sent to npm or PyPI only when the lockfile says that the package comes from there. A package from a registry of your own, from Git or from another address is named and counts as not read. So does one whose address is that of another package: a lockfile can say `tidy` and fetch `evil`.
  - `pnpm-lock.yaml`, `bun.lock` and the lockfiles of later Yarn versions do not say where packages come from. They are not read, and a note says so. A `requirements.txt` or a `package.json` without a lockfile is not looked at either.
- **A layer that has no result any more** is listed, and its findings are not taken for fixed. When a layer could not read everything, neither then nor now, a note says what was left out.

## As a gate

`--fail-under <score>` exits with 1 when the total is lower **or when there is no total**. 75 lets through exactly the runs with the verdict `ok`, 40 stops exactly those with `do-not-use`. Exit code 2 means wrong usage.

`--fail-on-new <severity>` goes with `--compare` and is for a project that cannot get to 75 yet. It exits with 1 when a finding is new that is this severe or worse, **or when a layer failed, or has lost the result or the score that it had then, or when a new dependency or a lockfile could not be read in full**, because something new could hide there. One with compiled files counts as not read in full, unless the version before it had some too.

A report from the last run is removed from `--output` before the scan. It would be scanned along with the project, and after a crash an old pass would still lie there.

Pin the commit of a [release](https://github.com/Gao2612/ai-sec-suite/releases):

```yaml
- uses: Gao2612/ai-sec-suite@<commit-sha>
  with:
    target: "."
    fail-under: "75"
    exclude: |
      tests
```

The action prints the report and writes the JSON to `ai-sec-suite.json`.

On a pull request, this stops only what the change itself brings in:

```yaml
- uses: actions/checkout@v4
  with:
    path: now
- uses: actions/checkout@v4
  with:
    ref: ${{ github.base_ref }}
    path: before
- uses: Gao2612/ai-sec-suite@<commit-sha>
  with:
    target: now
    compare: before
    fail-on-new: high
    fail-under: ""
```

Do not compare with a report that lies in the repository itself: a pull request could change it along with the code.

### GitHub code scanning

`--format sarif` writes one SARIF 2.1.0 file for the whole suite, so the findings show up in the Security tab and on pull requests:

```yaml
permissions:
  contents: read
  security-events: write

steps:
  - uses: actions/checkout@v4
  - uses: Gao2612/ai-sec-suite@<commit-sha>
    with:
      target: "."
      format: sarif
  - uses: github/codeql-action/upload-sarif@v4
    if: always()
    with:
      sarif_file: ai-sec-suite.sarif
```

`if: always()` uploads the report also when `fail-under` stops the job. Paths are relative to the folder the suite runs in, so run it from the root of the repository. Findings of the ingestion and agent layers point at your adapter, because they have no file of their own. A layer that failed, has no score or was not tested is listed as a notification, and so are the notes of the text report. Above 5,000 findings, only the most severe are kept, and a notification says so.

## Keeping up with the tools

Each tool is pinned to a commit in `package.json`. To move to a newer one, change the commit, run `npm install`, then `npm test` and `npm run self-test`. Commit `package.json` and `package-lock.json` together: the GitHub Action installs with `npm ci`, which stops when the two do not match.

To try versions that are not merged yet, point the suite at a folder with built checkouts: `--tools-dir ~/src` uses `~/src/mcp-desktop-guard` and so on.

Everything specific to one tool (its arguments and the fields read from its JSON) is in a single entry in [`src/layers.ts`](src/layers.ts). A field that is missing or renamed ends as `error`, never as a clean result.

## Self-test

```bash
npm run self-test
```

Runs the whole chain on four sample sets, one for each verdict. See [`samples/`](samples). `npm test` also feeds damaged tool reports and random results through the suite; `FUZZ_ROUNDS=1000000 npm test` does it for longer.

## Limits

- **It is as good as its tools.** A false alarm in one of them can turn the verdict to `do-not-use`. Read the finding before you act on it.
- **`ok` is not proof.** It means that the layers that ran found nothing.
- **Links out of the project are not followed.** Code behind one is not read, so there is no score for that layer.
- **Dependencies are not followed.** Only with `--compare` are the new and the updated ones read. Audit any other with `npm:<name>`.
- **Bundled code in a package is hard to judge.** Findings of the `code` layer can come from a library that was bundled into `dist/`. From PyPI, `code` and `config` read the wheel only, or the source archive when there is no wheel; `supply` always reads both.
- **The same problem can count twice**, for example an open port that both `code` and `config` report.
- `--exclude` is handed on as it is, and the tools read patterns differently. A plain path works in all three.

## License

[MIT](LICENSE)
