#!/usr/bin/env node

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { SERVER_NAME, SERVER_VERSION, createHoneServer } from "./server.js";

/**
 * Starts the Hone MCP server over standard input/output using `serveStdio`,
 * supporting both 2025-era (`initialize`) and 2026-07-28 (`server/discover`) clients.
 * Diagnostic logs are written exclusively to stderr so stdout remains reserved for JSON-RPC frames.
 */
function main(): void {
  serveStdio(() => createHoneServer(), {
    onerror: (error: Error) => {
      console.error(`[${SERVER_NAME}] Transport error: ${error.message}`);
    },
  });
  console.error(`[${SERVER_NAME}] Server v${SERVER_VERSION} listening on stdio.`);
}

try {
  main();
} catch (error: unknown) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`[${SERVER_NAME}] Fatal startup error: ${message}`);
  process.exit(1);
}
