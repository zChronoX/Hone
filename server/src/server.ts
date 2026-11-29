import { McpServer } from "@modelcontextprotocol/server";
import { registerRefinePrompts } from "./prompts/refine-prompts.js";
import { registerPingTool } from "./tools/ping.js";
import { registerRefinePromptTool } from "./tools/refine-prompt.js";

export const SERVER_NAME = "hone-mcp";
export const SERVER_VERSION = "0.1.0";

/**
 * Creates and configures a Hone MCP server instance with all Phase 1 tools and prompts registered.
 */
export function createHoneServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerPingTool(server, SERVER_NAME, SERVER_VERSION);
  registerRefinePromptTool(server);
  registerRefinePrompts(server);

  return server;
}
