#!/usr/bin/env node

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { runCliArgs } from "./cli.js";
import { SERVER_NAME, SERVER_VERSION, createHoneServer } from "./server.js";

/**
 * Handles terminal diagnostic flags first (`--version`, `--help`, `--check`); otherwise
 * starts the Hone MCP server over standard input/output using `serveStdio`, supporting both
 * 2025-era (`initialize`) and 2026-07-28 (`server/discover`) clients. Diagnostic logs are
 * written exclusively to stderr so stdout remains reserved for JSON-RPC frames.
 */
function main(): void {
  const cli = runCliArgs(process.argv.slice(2));
  if (cli.handled) {
    if (cli.stdout.length > 0) {
      process.stdout.write(cli.stdout);
    }
    if (cli.stderr.length > 0) {
      process.stderr.write(cli.stderr);
    }
    process.exit(cli.exitCode);
  }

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
