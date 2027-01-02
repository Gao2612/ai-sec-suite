# ai-sec-suite

[English](README.md) | **简体中文**

一条命令，用五个防御性工具把一个 AI 项目查一遍，最后回答一个问题：**有没有什么东西拦着你，让你不该用它？**

总控台自己不带任何检测规则。它只负责启动每个工具、读它的 JSON 报告，再汇成一份报告、一个总分和一个总判断。

> 目前是骨架。五个工具都接通了，报告格式也定下来了，但 1.0 之前格式还可能变。

| 层 | 工具 | 回答什么 | 占总分 |
| :--- | :--- | :--- | ---: |
| `code` | [mcp-desktop-guard](https://github.com/Gao2612/mcp-desktop-guard) | 源代码有没有漏洞？ | 25 |
| `supply` | [mcp-supply-audit](https://github.com/Gao2612/mcp-supply-audit) | 这个包装上时像不像恶意软件？ | 25 |
| `config` | [mcp-config-audit](https://github.com/Gao2612/mcp-config-audit) | MCP server 配置得安全吗？ | 20 |
| `ingestion` | [local-ai-ingestion-bench](https://github.com/Gao2612/local-ai-ingestion-bench) | 文档处理流程会不会放过有害内容？ | 15 |
| `agent` | [agent-injection-redteam](https://github.com/Gao2612/agent-injection-redteam) | Agent 会不会听从注入的指令？ | 15 |

## 使用

需要 Node.js 20 以上和 Git。五个工具还没发到 npm，安装时会从 GitHub 按固定的提交下载并构建。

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

想在任何文件夹里都能用 `ai-sec-suite` 这个命令，可以直接从 GitHub 装。工具要在你的电脑上构建，大约半分钟：

```bash
npm install -g github:Gao2612/ai-sec-suite
```

更新时，先运行 `npm rm -g ai-sec-suite` 再装一次。不先移除的话，npm 9 和 10 会停在 `ENOTEMPTY`。

npm 12 默认不从 Git 取任何包，用它时请加上 `--allow-git=root`。在克隆下来的文件夹里不用加，里面的 `.npmrc` 已经为这五个工具允许了。

跑哪几层由目标决定：

| 目标 | `code` | `supply` | `config` |
| :--- | :---: | :---: | :---: |
| 文件夹 | ✓ | ✓ | ✓ |
| `npm:<包名>`、`pypi:<包名>`、`.tgz`、`.tar.gz`、`.whl`、`.zip` | AI 类软件 | ✓ | ✓ |
| MCP 安装包：`.mcpb`、`.dxt` | ✓ | ✓ | ✓ |
| 其他文件 | | | ✓ |

包会解到临时文件夹里，不安装也不运行。和查项目时不同，这里也会读 `dist/` 和 `build/`，因为发布出来的包，真正运行的代码就在里面。压缩包里可以有几个同名但内容不同的文件，解出哪一个要看用什么工具。这里每一个都会查，按最差的结果算。包或文件夹里夹带的压缩包，由 `supply` 层打开，`config` 层只看其中 `.mcpb` 和 `.dxt` 的说明文件，`code` 层都不看。

MCP 安装包自带依赖。`supply` 层会读这些依赖，`code` 层不读：包括 `node_modules` 里的，以及 Python 安装清单（`*.dist-info/RECORD`）列出的文件，报告会写明有多少个。如果 `manifest.json` 里的启动命令指向某个依赖，那个依赖也会读。如果启动的不是源代码、不在安装包里，或者启动时才下载（`npx`、`uvx`、`docker run`），这一层不给分。

npm 包也一样：看 `bin`、`main`、`exports` 启动什么，以及包自己的代码按相对路径加载什么。程序在 `node_modules` 里就读它；如果是压缩混淆过的文件（`.min.js`）、不是源代码，或者命令对应的文件不在包里，扫描器会直接略过，所以这一层不给分。其他 `.min.js` 文件只计数。运行时才拼出来的路径查不到。

Python 包看的是 pip 会装上的命令（wheel 里的 `entry_points.txt` 和脚本）。没有 wheel、只有源码包（`.tar.gz`，pip 安装时现场构建）的，就看 setuptools 留在包里的清单和 `pyproject.toml`。如果构建时会给文件夹改名，这里就找不到启动的代码，这一层不给分。有些包自己一行代码都没有，只负责安装别的包，比如 `fastmcp` 只是一份依赖清单，代码都在 `fastmcp-slim` 里。这种包的代码层也不给分，报告会写明该去查哪些包。既没有代码也没有依赖的包（比如一组 skills）不受影响。

`code` 层的规则是为 MCP 服务器、Agent 和 AI 应用写的，用在模板引擎这类普通库上会误报。所以查包时，只有包名、关键词或依赖表明它是这类软件，才会跑这一层，否则报告里写成没测。用 `--layers code,supply,config` 可以强制跑。

后两层测的是能跑起来的东西，所以要给一个适配器，有没有目标都行。适配器怎么写，见[文档摄取基准](https://github.com/Gao2612/local-ai-ingestion-bench/blob/main/README.zh-CN.md)和[抗注入红队](https://github.com/Gao2612/agent-injection-redteam/blob/main/README.zh-CN.md)的说明。

```bash
node dist/cli.js /path/to/project \
  --ingest-cmd "python3 my_pipeline.py" \
  --agent-cmd "python3 my_agent.py"
```

Agent 测试里有 20 个多轮攻击。**你的 Agent 适配器必须把请求里的 `history` 传给 Agent**，否则这一层没有分数。如果你的 Agent 只能回答单个问题，加上 `--single-turn`，报告会写明略过了这些攻击。

Agent 测试会一个接一个地问大约 115 个问题。如果每个要超过 7 秒左右，请把 `--timeout` 调到默认的 900 秒以上。

只读文件的三层会同时跑（电脑不止一个处理器时）。两个基准测试排在后面，一个一个跑，这样测你的流程或 Agent 时，不会有别的工具拖慢它。

## 报告

```text
Do not use this until the findings are dealt with: 1 critical finding in source code. Not tested: document ingestion, agent prompt injection.
Total: 39/100 (F), held down from 80 by the findings below

  Source code             60/100 (C)    1 critical, 2 high
  Package supply chain    100/100 (A)   no findings
  MCP configuration       nothing to check: no MCP configuration was found
  Document ingestion      not tested: needs your document pipeline: --ingest-cmd or --ingest-adapter
  Agent prompt injection  not tested: needs your agent: --agent-cmd or --agent-adapter
```

**发现的问题**：下面会列出每一层最严重的几条。查已发布的包（`npm:<包名>`、`pypi:<包名>`）时，`code` 和 `supply` 两层还会直接显示出问题的那行代码，不用自己解包去翻：

```text
  [CRITICAL] MCP-005 Dynamic Code Evaluation in Tool or Plugin Handler  dist/stdio.cjs:2943
      Dynamic JavaScript code evaluation (`eval` / `new Function`) detected.
      > const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);
```

每一层显示最严重的五个问题。同一个问题在很多处出现时只占一条，下面再列接着的三处（`Again at …`）和剩下的处数，不会把别的问题挤出去。变短的只有文字报告：每一处照样计入判断，JSON 报告里也一处不少。

**查你电脑上的文件夹、压缩包或其他文件时，各种格式的报告默认都不含代码**，要加 `--show-code` 才显示。因为这些代码可能还没公开，而报告常常会进构建日志。两种情况下，像密码、密钥、令牌的内容都会换成 `***`，但判断靠的是常见的名字和格式，不可能全抓到。用了 `--show-code` 的报告，转给别人前请自己再看一遍。各工具的说明文字和依赖清单里，网址中的用户名、密码和令牌也会遮住，只留下主机名等来源信息。

**总分**：有分数的各层加权平均。只要有一条严重（critical）问题，或某一层低于 40 分，总分最高 39；有一条高危（high）问题，或某一层低于 75 分，总分最高 74。小数一律舍去。四层好成绩盖不住一层坏成绩。

**总判断**：从上往下，符合哪条算哪条。

| 判断 | 什么情况 |
| :--- | :--- |
| `do-not-use` 先别用 | 有严重问题，或某一层低于 40 分 |
| `review` 先看结果再用 | 有高危问题，或某一层低于 75 分 |
| `incomplete` 说不准 | 有工具失败或不给分，或者没有任何一层有分数 |
| `ok` 没查到拦着你的问题 | 以上都没有。旁边那句话会写明哪些层没测 |

有工具失败或不给分时，不给总分，因为目标有一部分没看到。文档摄取的适配器崩溃，或没有覆盖全部检查，也按不给分算，因为这说明不了流程好坏。测 Agent 时，如果有网络请求对不上任何一个用例，或适配器没通过对照问题、中途停下，同样不给分。

如果唯一的 MCP 配置是 README 等安装说明里的示例，或者只有 `.env` 这类文件，`config` 层就没有东西可以打分，不计入总分。里面查到的问题照样列出，其中的高危或严重问题照样影响总判断。

很多包会带着自己的测试和示例一起发布。这些文件里的问题照样算数，因为文件名证明不了什么。扫描包或压缩包时，报告会注明 `code` 层的高危和严重问题里，有几条只在测试或示例中、而且包里其他代码都没提到那些文件，并给出只看其余代码的参数。比如 `@modelcontextprotocol/sdk` 有 8 条高危，判断是 `do-not-use`，其中 6 条在示例里，去掉后是 `review`。运行时才拼出来的路径可能看不到，所以这只是提示，不是证明。给出的参数特意不含 `supply` 层，因为恶意代码也可能藏在测试里。

扫描本地项目文件夹时也有这条提示。项目里提到测试的地方比包里多，所以注释、测试工具的配置、排除列表里的字样不算数；有导入、路径或命令通向那个文件，才算用到。比如 [MCP 官方的 servers 仓库](https://github.com/modelcontextprotocol/servers) 有 233 条高危和严重问题，其中 231 条在测试里，按提示给的参数再扫只剩 2 条。只要看得出项目用到了某个测试或示例，给出的参数就不会排除它。

两层可能报出同一行，比如一处命令注入同时也像恶意代码。文字报告会把它们放在一起显示，JSON 报告在 `overlaps` 里列出这些行，SARIF 的消息会写明另一条规则。不会少报任何一条，分数也不变，因为每一层是按自己的问题来判断这一行的。

后两个基准工具自己不分严重程度。总控台把每个没通过的检查、每个失守的用例都算成一条高危。

JSON 的字段见[英文说明](README.md#json)。

## 和上次比，多了什么

升级一个包、合并一次改动之前，真正想知道的是它带来了什么。`--compare` 后面写正在用的版本，或者别的任何目标，总控台会用同一套工具把它也查一遍，说出哪里不同：

```
$ ai-sec-suite npm:@wonderwhy-er/desktop-commander@0.3.9 --compare npm:@wonderwhy-er/desktop-commander@0.2.50

Compared with npm:@wonderwhy-er/desktop-commander@0.2.50, read on 2027-01-01 (do-not-use, 39/100): 11 new, 8 gone, 53 as before
  New [HIGH] MCP-002 Potential Path Traversal in Local File Tool  dist/remote-device/device.js:147, …
  New [HIGH] MCP-003 Potential SSRF in Unvalidated Outbound Fetch Tool  dist/remote-device/diagnostics/upload.js:43
  …
```

`New` 是新增的，`Gone` 是没有了的。也可以给它一份总控台以前的 JSON 报告，省掉第二次扫描（要用适配器的两层只能这样对比）；不过这期间规则可能变了，报告会写明哪个工具换了版本。总分和判断只看目标现在的样子，不受对比影响。

- **什么算同一个问题**：同一条规则，对同一个文件里的同一行代码说了同样的话。行号可以变，打包工具给文件和变量起的名字也可以变。代码挪到别的文件夹、文件名没变，也算原来那个，除非是从测试或示例里搬出来的。改写过的那一行算新增。
- **文件夹和单个文件的报告里没有代码**，除非当时加了 `--show-code`。和这种报告对比时，只数每个文件里同样的问题有几个，所以同一个文件里修好一个、又冒出一个同类的，看不出来。直接和另一个文件夹对比就没有这个缺口。
- **新增的依赖**会列出来；某个依赖改成从 Git 地址、网址或另一个名字的包安装，也会列出来。有的更新自己看着很干净，问题全在它新拉进来的包里，2018 年的 `event-stream` 就是这样中招的。所以目标是 npm 或 PyPI 上的包时，`supply` 层会把它们逐个查一遍，最多 40 个，查的就是 npm 或 pip 现在会装上的那个版本。查出的问题会算进 `--fail-on-new`，但不影响分数和结论，因为那两样只针对目标本身。它们自己又会装哪些包，不再往下查。目标是你电脑上的压缩包时只列名字不去查，因为那可能是内部包的名字，不该拿到公开网站上搜。目标是 MCP 安装包时不列。
- **项目的锁文件**写明了一次改动到底会装上什么，而很小的改动也可能带进没人看过的代码。两边都是文件夹时，`supply` 层会把新增的、换了版本的包逐个查一遍，最多 200 个。能读 `package-lock.json`、`npm-shrinkwrap.json`、`yarn.lock`（Yarn 1）、`uv.lock` 和 `poetry.lock`。更新的包只报上一版没有的问题。和上面一样，查出的问题会算进 `--fail-on-new`，不影响分数。文件夹的 JSON 报告会列出这些包的名字，好让下次拿来对比。
  - 只有锁文件写明来自 npm 或 PyPI 的包，才会拿名字去查。来自你们自己的包仓库、Git 或其他地址的，只列出来，算没读过。地址其实属于另一个包的也一样：锁文件可以写着 `tidy`，实际下载 `evil`。
  - `pnpm-lock.yaml`、`bun.lock` 和新版 Yarn 的锁文件没写包从哪里来，所以不读，报告会注明。只有 `requirements.txt`，或者只有 `package.json` 而没有锁文件的，也不看。
- **某一层这次没有结果**时会写明，它以前的问题不会当成修好了。两次都有东西没读到时，也会注明没读的是什么。

## 当关卡用

`--fail-under <分数>`：总分低于这个数，**或者没有总分**，就以退出码 1 结束。填 75，正好只放行判断为 `ok` 的；填 40，正好只拦 `do-not-use`。退出码 2 表示用法不对。

`--fail-on-new <级别>` 要和 `--compare` 一起用，适合暂时到不了 75 分的项目。只要新增了这个级别或更严重的问题，**或者某一层出了错，或者以前有结果或分数、现在没有了，或者新增的依赖、锁文件没能完整读完**，就以退出码 1 结束，因为新问题可能就藏在没查到的地方。依赖里带编译好的文件，也算没完整读完；如果它更新前的版本就带，则不算。

开始扫描前，会先删掉 `--output` 位置上一次的报告。不删的话，它会跟项目一起被扫；万一中途崩了，旧的“通过”还留在那里。

请固定到某个[发布版本](https://github.com/Gao2612/ai-sec-suite/releases)的提交：

```yaml
- uses: Gao2612/ai-sec-suite@<commit-sha>
  with:
    target: "."
    fail-under: "75"
    exclude: |
      tests
```

Action 会打印报告，并把 JSON 写到 `ai-sec-suite.json`。

在 PR 上这样写，就只拦这次改动自己带来的问题：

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

不要拿仓库里存着的报告来对比：PR 可以把它和代码一起改掉。

### GitHub 代码扫描

`--format sarif` 会把整套结果写成一份 SARIF 2.1.0 文件，这样问题会显示在仓库的 Security 页和 PR 上：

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

加上 `if: always()`，被 `fail-under` 拦下时也会上传报告。文件路径相对于运行时所在的文件夹，所以请在仓库根目录运行。文档摄取和 Agent 两层的问题没有自己的文件，会指向你的适配器。失败、没有分数或没测的层会写成通知。文字报告里的说明（Note）也会写成通知。问题超过 5000 条时只保留最严重的，并用通知说明。

## 跟着工具升级

每个工具在 `package.json` 里固定到一个提交。要升级就改提交号，跑 `npm install`，再跑 `npm test` 和 `npm run self-test`。`package.json` 和 `package-lock.json` 要一起提交：GitHub Action 用 `npm ci` 安装，两个文件对不上就会停下。

想试还没合并的版本，用 `--tools-dir ~/src`，它会用 `~/src/mcp-desktop-guard` 这样已经构建好的本地副本。

和某个工具有关的一切（启动参数、从 JSON 里读哪些字段）都集中在 [`src/layers.ts`](src/layers.ts) 的一个条目里。字段缺了或改了名，结果是 `error`，不会当成没问题。

## 自测

```bash
npm run self-test
```

整条链路跑四组样本，每种判断一组。见 [`samples/`](samples)。`npm test` 还会把损坏的工具报告和随机结果喂给总控台；想跑久一点，用 `FUZZ_ROUNDS=1000000 npm test`。

## 局限

- **工具多准，它就多准。** 任何一个工具误报一条严重问题，总判断就会变成 `do-not-use`。先看那条结果再决定。
- **`ok` 不是证明。** 它只表示跑过的那几层没查到问题。
- **不跟随指向项目外的链接。** 链接后面的代码不会被读到，所以那一层不给分。
- **不展开查依赖。** 只有用 `--compare` 时，会查新增和更新的那些。其他的可以用 `npm:<包名>` 单独查。
- **包里打包过的代码不好判断。** `code` 层的问题可能来自打包进 `dist/` 的第三方库。PyPI 的包，`code` 和 `config` 只读 wheel，没有 wheel 时读源码包；`supply` 两种都读。
- **同一个问题可能算两次**，比如对外敞开的端口，`code` 和 `config` 都会报。
- `--exclude` 原样转给工具，各工具对通配符的理解不同。写普通路径三个都认。

## 许可证

[MIT](LICENSE)
