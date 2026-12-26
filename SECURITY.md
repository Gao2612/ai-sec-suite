# Security Policy

`ai-sec-suite` is a **defensive tool**. It starts the five scanners it depends on and puts their results in one report. The code, supply and config layers only read the target; they never run it. The ingestion and agent layers run the adapter you name, and nothing else.

The files under `samples/` are inert test data. Their hosts are reserved names and addresses, and the install script in `samples/risky-server` is never run.

To report a bug in the suite, please open a private **GitHub Security Advisory** in this repository. For a rule that misses something, use the repository of the tool that owns the rule.
