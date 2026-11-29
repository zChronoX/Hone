#!/usr/bin/env node

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { SERVER_NAME, SERVER_VERSION, createHoneServer } from "./server.js";

/**
 * Starts the Hone MCP server over standard input/output.
 * Diagnostic logs are written exclusively to stderr so stdout remains reserved for JSON-RPC frames.
 */
async function main(): Promise<void> {
  const server = createHoneServer();
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error(`[${SERVER_NAME}] Server v${SERVER_VERSION} listening on stdio.`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`[${SERVER_NAME}] Fatal startup error: ${message}`);
  process.exit(1);
});
