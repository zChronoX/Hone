import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVER_NAME, SERVER_VERSION, createHoneServer } from "../src/server.js";

interface TextContentItem {
  type: string;
  text: string;
}

function extractFirstTextJson(content: unknown): Record<string, unknown> {
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("Expected non-empty content array from tool result.");
  }
  const first = content[0] as TextContentItem | undefined;
  if (first === undefined || first.type !== "text") {
    throw new Error("Expected first content item to have type 'text'.");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("Hone MCP server (in-memory transport)", () => {
  let server: ReturnType<typeof createHoneServer>;
  let client: Client;

  beforeEach(async () => {
    server = createHoneServer();
    client = new Client({
      name: "hone-test-client",
      version: "0.1.0",
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it("registers ping and refine_prompt tools with schemas", async () => {
    const result = await client.listTools();
    const names = result.tools.map((tool) => tool.name).sort();

    expect(names).toEqual(["ping", "refine_prompt"]);

    const refineTool = result.tools.find((tool) => tool.name === "refine_prompt");
    expect(refineTool?.description).toBeTruthy();
    expect(refineTool?.inputSchema).toBeDefined();
  });

  it("responds to ping without arguments and echoes optional message", async () => {
    const bareResult = await client.callTool({
      name: "ping",
      arguments: {},
    });
    expect(bareResult.isError).toBeFalsy();
    expect(extractFirstTextJson(bareResult.content)).toEqual({
      status: "ok",
      server: SERVER_NAME,
      version: SERVER_VERSION,
      echo: null,
    });

    const echoResult = await client.callTool({
      name: "ping",
      arguments: { message: "phase-0-check" },
    });
    expect(echoResult.isError).toBeFalsy();
    expect(extractFirstTextJson(echoResult.content)).toEqual({
      status: "ok",
      server: SERVER_NAME,
      version: SERVER_VERSION,
      echo: "phase-0-check",
    });
  });

  it("executes refine_prompt stub with default quick mode and explicit parameters", async () => {
    const defaultResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build an analytics dashboard",
      },
    });
    expect(defaultResult.isError).toBeFalsy();
    const defaultPayload = extractFirstTextJson(defaultResult.content);
    expect(defaultPayload["status"]).toBe("stub_ready");
    expect(defaultPayload["phase"]).toBe(0);
    expect(defaultPayload["mode"]).toBe("quick");
    expect(defaultPayload["prompt_length"]).toBe("Build an analytics dashboard".length);
    expect(typeof defaultPayload["resolved_workspace"]).toBe("string");

    const explicitResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Design REST API for billing",
        mode: "deep",
        workspace_path: "/tmp/demo-workspace",
      },
    });
    expect(explicitResult.isError).toBeFalsy();
    const explicitPayload = extractFirstTextJson(explicitResult.content);
    expect(explicitPayload["mode"]).toBe("deep");
    expect(explicitPayload["resolved_workspace"]).toBe("/tmp/demo-workspace");
  });

  it("rejects empty or whitespace-only prompts in refine_prompt", async () => {
    const invalidResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "   ",
      },
    });
    expect(invalidResult.isError).toBe(true);
  });
});

describe("Hone MCP server (stdio transport)", () => {
  it("completes JSON-RPC handshake and tool call over real stdio without stdout pollution", async () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const serverRoot = path.resolve(currentDir, "..");
    const entryScript = path.join(serverRoot, "src", "index.ts");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entryScript],
      cwd: serverRoot,
      stderr: "pipe",
    });

    const client = new Client({
      name: "hone-stdio-test-client",
      version: "0.1.0",
    });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain("ping");

      const pingResult = await client.callTool({
        name: "ping",
        arguments: { message: "stdio-ok" },
      });
      expect(pingResult.isError).toBeFalsy();
      expect(extractFirstTextJson(pingResult.content)).toEqual({
        status: "ok",
        server: SERVER_NAME,
        version: SERVER_VERSION,
        echo: "stdio-ok",
      });
    } finally {
      await client.close();
      await transport.close();
    }
  });
});
