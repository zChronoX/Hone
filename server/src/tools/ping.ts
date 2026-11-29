import type { McpServer } from "@modelcontextprotocol/server";
import { PingInputSchema } from "../schemas/tool-inputs.js";

/**
 * Registers the `ping` health-check tool for verifying client-to-server MCP connectivity.
 */
export function registerPingTool(server: McpServer, serverName: string, version: string): void {
  server.registerTool(
    "ping",
    {
      title: "Ping Hone Server",
      description: "Verify MCP server connectivity and protocol round-trip health.",
      inputSchema: PingInputSchema,
    },
    async ({ message }) => {
      const payload = {
        status: "ok",
        server: serverName,
        version,
        echo: message ?? null,
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );
}
