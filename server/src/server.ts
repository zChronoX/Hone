import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { getBundledDomainPacks } from "./core/router.js";
import { registerRefinePrompts } from "./prompts/refine-prompts.js";
import { registerExportSpecTool } from "./tools/export-spec.js";
import { registerPingTool } from "./tools/ping.js";
import { registerRefinePromptTool } from "./tools/refine-prompt.js";
import { registerVerifyAgainstSpecTool } from "./tools/verify-against-spec.js";

interface PackageMetadata {
  readonly name: string;
  readonly version: string;
}

function loadPackageMetadata(): PackageMetadata {
  const packageJsonPath = fileURLToPath(new URL("../package.json", import.meta.url));
  const raw = fs.readFileSync(packageJsonPath, "utf8");
  const parsed: unknown = JSON.parse(raw);

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid package metadata in '${packageJsonPath}'.`);
  }

  const record = parsed as Record<string, unknown>;
  const name = record["name"];
  const version = record["version"];

  if (typeof name !== "string" || name.trim().length === 0) {
    throw new Error(`Missing package name in '${packageJsonPath}'.`);
  }
  if (typeof version !== "string" || version.trim().length === 0) {
    throw new Error(`Missing package version in '${packageJsonPath}'.`);
  }

  return { name, version };
}

const PACKAGE_METADATA = loadPackageMetadata();

export const SERVER_NAME = PACKAGE_METADATA.name;
export const SERVER_VERSION = PACKAGE_METADATA.version;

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
  registerVerifyAgainstSpecTool(server);
  registerRefinePrompts(server);

  return server;
}
