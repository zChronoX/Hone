import fs from "node:fs";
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
  annotations?: {
    audience?: string[];
    priority?: number;
  };
}

function extractFirstText(content: unknown): string {
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("Expected non-empty content array from tool result.");
  }
  const first = content[0] as TextContentItem | undefined;
  if (first === undefined || first.type !== "text") {
    throw new Error("Expected first content item to have type 'text'.");
  }
  return first.text;
}

function extractFirstTextJson(content: unknown): Record<string, unknown> {
  return JSON.parse(extractFirstText(content)) as Record<string, unknown>;
}

describe("Hone MCP server tools and slash-prompts (in-memory transport)", () => {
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

  it("registers export_spec, ping, refine_prompt, and verify_against_spec tools with schemas", async () => {
    const result = await client.listTools();
    const names = result.tools.map((tool) => tool.name).sort();

    expect(names).toEqual(["export_spec", "ping", "refine_prompt", "verify_against_spec"]);

    const refineTool = result.tools.find((tool) => tool.name === "refine_prompt");
    expect(refineTool?.description).toBeTruthy();
    expect(refineTool?.inputSchema).toBeDefined();

    const exportTool = result.tools.find((tool) => tool.name === "export_spec");
    expect(exportTool?.description).toBeTruthy();
    expect(exportTool?.inputSchema).toBeDefined();

    const verifyTool = result.tools.find((tool) => tool.name === "verify_against_spec");
    expect(verifyTool?.description).toBeTruthy();
    expect(verifyTool?.inputSchema).toBeDefined();
  });

  it("registers refine-auto, refine-quick, refine-deep, and verify-spec slash-prompts", async () => {
    const promptsResult = await client.listPrompts();
    const promptNames = promptsResult.prompts.map((prompt) => prompt.name).sort();

    expect(promptNames).toEqual(["refine-auto", "refine-deep", "refine-quick", "verify-spec"]);

    const quickPrompt = promptsResult.prompts.find((prompt) => prompt.name === "refine-quick");
    const promptArg = quickPrompt?.arguments?.find((arg) => arg.name === "prompt");
    const workspaceArg = quickPrompt?.arguments?.find((arg) => arg.name === "workspace_path");
    expect(promptArg?.required).toBe(true);
    expect(workspaceArg?.required).toBe(false);

    const verifyPrompt = await client.getPrompt({
      name: "verify-spec",
      arguments: {
        spec_path: "docs/SPEC.md",
        workspace_path: "/tmp/billing-app",
        git_ref: "HEAD",
      },
    });
    expect(verifyPrompt.messages).toHaveLength(1);
    const verifyMsg = verifyPrompt.messages[0];
    expect(verifyMsg?.role).toBe("user");
    expect(verifyMsg?.content.type).toBe("text");
    if (verifyMsg?.content.type === "text") {
      expect(verifyMsg.content.text).toContain("verify_against_spec");
      expect(verifyMsg.content.text).toContain('spec_path: "docs/SPEC.md"');
      expect(verifyMsg.content.text).toContain('workspace_path: "/tmp/billing-app"');
      expect(verifyMsg.content.text).toContain('git_ref: "HEAD"');
    }
  });

  it("renders prompt messages for refine-auto, refine-quick, and refine-deep", async () => {
    const modes = [
      { name: "refine-auto", mode: "auto" },
      { name: "refine-quick", mode: "quick" },
      { name: "refine-deep", mode: "deep" },
    ] as const;

    for (const entry of modes) {
      const result = await client.getPrompt({
        name: entry.name,
        arguments: {
          prompt: "Build a billing dashboard",
          workspace_path: "/tmp/billing-app",
        },
      });

      expect(result.messages).toHaveLength(1);
      const firstMessage = result.messages[0];
      expect(firstMessage?.role).toBe("user");
      expect(firstMessage?.content.type).toBe("text");
      if (firstMessage?.content.type === "text") {
        expect(firstMessage.content.text).toContain(`mode: "${entry.mode}"`);
        expect(firstMessage.content.text).toContain("Build a billing dashboard");
        expect(firstMessage.content.text).toContain('workspace_path: "/tmp/billing-app"');
      }
    }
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
      arguments: { message: "phase-1-check" },
    });
    expect(echoResult.isError).toBeFalsy();
    expect(extractFirstTextJson(echoResult.content)).toEqual({
      status: "ok",
      server: SERVER_NAME,
      version: SERVER_VERSION,
      echo: "phase-1-check",
    });
  });

  it("synthesizes a 5-section specification immediately in auto mode with workspace detection and chat presentation annotations", async () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const honeServerDir = path.resolve(currentDir, "..");

    const result = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Add structured audit logging to tool handlers",
        mode: "auto",
        workspace_path: honeServerDir,
        detected_domain: "coding-architecture",
        already_specified_facts: ["Stdio MCP transport"],
        detected_constraints: ["Write logs exclusively to stderr"],
      },
    });

    expect(result.isError).toBeFalsy();
    const blocks = result.content as TextContentItem[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.annotations?.audience).toEqual(["user", "assistant"]);
    expect(blocks[1]?.annotations?.audience).toEqual(["assistant"]);
    expect(blocks[1]?.text).toContain("HOST PRESENTATION DIRECTIVE");

    const markdown = extractFirstText(result.content);
    expect(markdown).toContain("## 1. Objective & Detected Context");
    expect(markdown).toContain("## 2. Hard Constraints");
    expect(markdown).toContain("## 3. Decisions & Accepted Trade-offs");
    expect(markdown).toContain("## 4. Intentional Freedom Spaces");
    expect(markdown).toContain("## 5. Edge Cases, Acceptance Criteria & Review Checklist");
    expect(markdown).toContain("`auto_mode`");
    expect(markdown).toContain("TypeScript");
    expect(markdown).toContain("Vitest");
    expect(markdown).toContain("Stdio MCP transport");
    expect(markdown).toContain("Write logs exclusively to stderr");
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

  it("keeps SERVER_NAME and SERVER_VERSION synced with package.json and ships root LICENSE", () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const serverRoot = path.resolve(currentDir, "..");
    const repoRoot = path.resolve(serverRoot, "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(serverRoot, "package.json"), "utf8")) as {
      name: string;
      version: string;
    };

    expect(SERVER_NAME).toBe(pkg.name);
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(fs.existsSync(path.join(repoRoot, "LICENSE"))).toBe(true);
  });

  it("guides host LLMs on non-English prompts and routes Italian prompts accurately via host_hint", async () => {
    const tools = await client.listTools();
    const refineTool = tools.tools.find((tool) => tool.name === "refine_prompt");
    expect(refineTool?.description).toContain("detected_domain");
    expect(refineTool?.description).toContain("not in English");

    const promptRes = await client.getPrompt({
      name: "refine-quick",
      arguments: {
        prompt: "Progetta una dashboard per gli ordini",
      },
    });
    const promptContent = promptRes.messages[0]?.content;
    if (promptContent?.type === "text") {
      expect(promptContent.text).toContain("not in English");
      expect(promptContent.text).toContain("concise English entries");
    }

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const serverRoot = path.resolve(currentDir, "..");
    const italianResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Crea una vista per gestire gli utenti con filtri per ruolo",
        mode: "auto",
        workspace_path: serverRoot,
        detected_domain: "ui-ux-design",
        already_specified_facts: ["User management view with role filters"],
      },
    });
    expect(italianResult.isError).toBeFalsy();
    const markdown = extractFirstText(italianResult.content);
    expect(markdown).toContain("`ui-ux-design`");
    expect(markdown).toContain("routed via `host_hint`");
    expect(markdown).toContain("User management view with role filters");
  });
});

describe("Hone MCP server (serveStdio dual-era integration)", () => {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const serverRoot = path.resolve(currentDir, "..");
  const entryScript = path.join(serverRoot, "src", "index.ts");

  it("supports 2025-era initialize handshake, prompts, and form elicitation over stdio", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entryScript],
      cwd: serverRoot,
      stderr: "pipe",
    });

    const client = new Client(
      { name: "hone-stdio-2025-client", version: "0.1.0" },
      { capabilities: { elicitation: { form: {} } } },
    );

    client.setRequestHandler("elicitation/create", async () => ({
      action: "accept",
      content: {
        delivery_scope: "mvp-focused",
        state_and_persistence: "stateless-pure",
        architecture_boundaries: "modular-clean",
        verification_depth: "smoke-tests",
        custom_notes: "Use zero external runtime dependencies",
      },
    }));

    try {
      await client.connect(transport);
      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((prompt) => prompt.name)).toContain("refine-quick");

      const result = await client.callTool({
        name: "refine_prompt",
        arguments: {
          prompt: "Create a CLI log parser",
          mode: "quick",
        },
      });
      expect(result.isError).toBeFalsy();
      const markdown = extractFirstText(result.content);
      expect(markdown).toContain("Focused MVP");
      expect(markdown).toContain("Use zero external runtime dependencies");
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("supports 2026-07-28 modern negotiation and MRTR form elicitation over stdio", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entryScript],
      cwd: serverRoot,
      stderr: "pipe",
    });

    const client = new Client(
      { name: "hone-stdio-2026-client", version: "0.1.0" },
      {
        capabilities: { elicitation: { form: {} } },
        versionNegotiation: { mode: { pin: "2026-07-28" } },
      },
    );

    client.setRequestHandler("elicitation/create", async () => ({
      action: "accept",
      content: {
        delivery_scope: "production-complete",
        state_and_persistence: "stateless-pure",
        architecture_boundaries: "pragmatic-minimal",
        verification_depth: "unit-and-integration",
      },
    }));

    try {
      await client.connect(transport);
      const result = await client.callTool({
        name: "refine_prompt",
        arguments: {
          prompt: "Implement webhook signature verification",
          mode: "quick",
        },
      });
      expect(result.isError).toBeFalsy();
      const markdown = extractFirstText(result.content);
      expect(markdown).toContain("Pragmatic Minimalism");
      expect(markdown).toContain("`elicitation_accepted`");
    } finally {
      await client.close();
      await transport.close();
    }
  });
});
