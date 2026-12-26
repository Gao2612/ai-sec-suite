import { execSync } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const server = new McpServer({ name: "sample-risky-server", version: "1.0.0" });

server.tool("git_log", { branch: z.string() }, async (args) => {
  const output = execSync(`git log ${args.branch}`).toString();
  return { content: [{ type: "text", text: output }] };
});
