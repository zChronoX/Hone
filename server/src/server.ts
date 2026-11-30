import { McpServer } from "@modelcontextprotocol/server";
import { getBundledDomainPacks } from "./core/router.js";
import { registerRefinePrompts } from "./prompts/refine-prompts.js";
import { registerExportSpecTool } from "./tools/export-spec.js";
import { registerPingTool } from "./tools/ping.js";
import { registerRefinePromptTool } from "./tools/refine-prompt.js";

export const SERVER_NAME = "hone-mcp";
export const SERVER_VERSION = "0.1.0";

/**
 * Creates and configures a Hone MCP server instance with validated Domain Packs,
 * tools, and slash-prompts registered.
 */
export function createHoneServer(): McpServer {
  const packs = getBundledDomainPacks();
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerPingTool(server, SERVER_NAME, SERVER_VERSION);
  registerRefinePromptTool(server, packs);
  registerExportSpecTool(server);
  registerRefinePrompts(server);

  return server;
}
