import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  HONE_RULES_END_MARKER,
  HONE_RULES_START_MARKER,
  runCliArgs,
} from "../src/cli.js";

describe("CLI: hone-mcp init", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("documents init and all init options in --help output", () => {
    const helpRes = runCliArgs(["--help"]);
    expect(helpRes.handled).toBe(true);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("hone-mcp init [options]");
    expect(helpRes.stdout).toContain("--client");
    expect(helpRes.stdout).toContain("--workspace");
    expect(helpRes.stdout).toContain("--with-rules");
    expect(helpRes.stdout).toContain("--local");
    expect(helpRes.stdout).toContain("--dry-run");

    const initHelpRes = runCliArgs(["init", "--help"]);
    expect(initHelpRes.handled).toBe(true);
    expect(initHelpRes.exitCode).toBe(0);
    expect(initHelpRes.stdout).toContain("hone-mcp init [options]");
  });

  it("creates .mcp.json for default vscode client and merges safely preserving existing servers", async () => {
    const workspace = await makeTempDir("hone-init-vscode-");

    const createRes = runCliArgs(["init", "--workspace", workspace]);
    expect(createRes.handled).toBe(true);
    expect(createRes.exitCode).toBe(0);
    expect(createRes.stdout).toContain("created: .mcp.json");

    const mcpPath = path.join(workspace, ".mcp.json");
    const createdJson = JSON.parse(await fs.readFile(mcpPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(createdJson.mcpServers["hone"]).toEqual({
      command: "npx",
      args: ["-y", "hone-mcp"],
    });

    // Add an existing MCP server and custom root field, then re-run with --local.
    const existingWithSibling = {
      customField: "keep-me",
      mcpServers: {
        filesystem: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
        },
        hone: {
          command: "npx",
          args: ["-y", "hone-mcp"],
        },
      },
    };
    await fs.writeFile(mcpPath, `${JSON.stringify(existingWithSibling, null, 2)}\n`, "utf8");

    const mergeRes = runCliArgs(["init", "--local", "--workspace", workspace]);
    expect(mergeRes.exitCode).toBe(0);
    expect(mergeRes.stdout).toContain("updated: .mcp.json");

    const mergedJson = JSON.parse(await fs.readFile(mcpPath, "utf8")) as {
      customField?: string;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(mergedJson.customField).toBe("keep-me");
    expect(mergedJson.mcpServers["filesystem"]).toEqual(existingWithSibling.mcpServers.filesystem);
    expect(mergedJson.mcpServers["hone"]).toEqual({
      command: "node",
      args: ["./server/dist/index.js"],
    });
  });

  it("supports --dry-run without creating or modifying files", async () => {
    const workspace = await makeTempDir("hone-init-dryrun-");

    const dryRes = runCliArgs([
      "init",
      "--client",
      "all",
      "--with-rules",
      "--dry-run",
      "--workspace",
      workspace,
    ]);
    expect(dryRes.exitCode).toBe(0);
    expect(dryRes.stdout).toContain("[dry-run]");
    expect(dryRes.stdout).toContain("would create: .mcp.json");
    expect(dryRes.stdout).toContain("would create: .cursor/mcp.json");
    expect(dryRes.stdout).toContain("would create: .github/copilot-instructions.md");
    expect(dryRes.stdout).toContain("would create: CLAUDE.md");
    expect(dryRes.stdout).toContain("claude mcp add hone -- npx -y hone-mcp");

    const entries = await fs.readdir(workspace);
    expect(entries).toEqual([]);
  });

  it("rejects malformed JSON and invalid mcpServers shapes without overwriting", async () => {
    const workspace = await makeTempDir("hone-init-badjson-");
    const mcpPath = path.join(workspace, ".mcp.json");
    const brokenRaw = '{ "mcpServers": { "other": } }\n';
    await fs.writeFile(mcpPath, brokenRaw, "utf8");

    const badRes = runCliArgs(["init", "--workspace", workspace]);
    expect(badRes.exitCode).toBe(1);
    expect(badRes.stderr).toContain("Malformed JSON");
    expect(badRes.stderr).toContain("Refusing to overwrite");
    expect(await fs.readFile(mcpPath, "utf8")).toBe(brokenRaw);

    const nonObjectServersRaw = JSON.stringify({ mcpServers: ["invalid"] }, null, 2);
    await fs.writeFile(mcpPath, nonObjectServersRaw, "utf8");
    const invalidShapeRes = runCliArgs(["init", "--workspace", workspace]);
    expect(invalidShapeRes.exitCode).toBe(1);
    expect(invalidShapeRes.stderr).toContain("'mcpServers' must be a JSON object");
    expect(await fs.readFile(mcpPath, "utf8")).toBe(nonObjectServersRaw);
  });

  it("idempotently upserts rules in .github/copilot-instructions.md and CLAUDE.md preserving existing content", async () => {
    const workspace = await makeTempDir("hone-init-rules-");
    const copilotPath = path.join(workspace, ".github", "copilot-instructions.md");
    await fs.mkdir(path.dirname(copilotPath), { recursive: true });
    await fs.writeFile(
      copilotPath,
      "# Existing Project Rules\n\nAlways run unit tests before committing.\n",
      "utf8",
    );

    const firstRun = runCliArgs([
      "init",
      "--client",
      "all",
      "--with-rules",
      "--local",
      "--workspace",
      workspace,
    ]);
    expect(firstRun.exitCode).toBe(0);
    expect(firstRun.stdout).toContain("created: .mcp.json");
    expect(firstRun.stdout).toContain("created: .cursor/mcp.json");
    expect(firstRun.stdout).toContain("updated: .github/copilot-instructions.md");
    expect(firstRun.stdout).toContain("created: CLAUDE.md");
    expect(firstRun.stdout).toContain("claude mcp add hone -- node ./server/dist/index.js");

    const copilotFirst = await fs.readFile(copilotPath, "utf8");
    expect(copilotFirst).toContain("# Existing Project Rules");
    expect(copilotFirst).toContain("Always run unit tests before committing.");
    expect(copilotFirst).toContain(HONE_RULES_START_MARKER);
    expect(copilotFirst).toContain("refine_prompt");
    expect(copilotFirst).toContain("quick");
    expect(copilotFirst).toContain("verify_against_spec");
    expect(copilotFirst).toContain("SPEC.md");
    expect(copilotFirst).toContain(HONE_RULES_END_MARKER);

    const claudePath = path.join(workspace, "CLAUDE.md");
    const claudeFirst = await fs.readFile(claudePath, "utf8");
    expect(claudeFirst).toContain(HONE_RULES_START_MARKER);
    expect(claudeFirst).toContain("verify_against_spec");

    // Second run must be byte-for-byte idempotent.
    const secondRun = runCliArgs([
      "init",
      "--client",
      "all",
      "--with-rules",
      "--local",
      "--workspace",
      workspace,
    ]);
    expect(secondRun.exitCode).toBe(0);
    expect(secondRun.stdout).toContain("unchanged: .mcp.json");
    expect(secondRun.stdout).toContain("unchanged: .cursor/mcp.json");
    expect(secondRun.stdout).toContain("unchanged: .github/copilot-instructions.md");
    expect(secondRun.stdout).toContain("unchanged: CLAUDE.md");
    expect(await fs.readFile(copilotPath, "utf8")).toBe(copilotFirst);
    expect(await fs.readFile(claudePath, "utf8")).toBe(claudeFirst);
  });

  it("supports cursor and claude individual client targets and rejects invalid flags", async () => {
    const cursorWorkspace = await makeTempDir("hone-init-cursor-");
    const cursorRes = runCliArgs(["init", "--client=cursor", "--workspace", cursorWorkspace]);
    expect(cursorRes.exitCode).toBe(0);
    expect(cursorRes.stdout).toContain("created: .cursor/mcp.json");
    const cursorJson = JSON.parse(
      await fs.readFile(path.join(cursorWorkspace, ".cursor", "mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, unknown> };
    expect(cursorJson.mcpServers["hone"]).toEqual({
      command: "npx",
      args: ["-y", "hone-mcp"],
    });

    const cursorRulesWorkspace = await makeTempDir("hone-init-cursor-rules-");
    const cursorRulesRes = runCliArgs([
      "init",
      "--client",
      "cursor",
      "--with-rules",
      "--workspace",
      cursorRulesWorkspace,
    ]);
    expect(cursorRulesRes.exitCode).toBe(0);
    expect(cursorRulesRes.stderr).toBe("");
    expect(cursorRulesRes.stdout).toContain("created: .cursor/mcp.json");
    expect(cursorRulesRes.stdout).toContain("--with-rules");
    expect(cursorRulesRes.stdout).toContain(".github/copilot-instructions.md (vscode)");
    expect(cursorRulesRes.stdout).toContain("CLAUDE.md (claude)");
    await expect(
      fs.access(path.join(cursorRulesWorkspace, ".github", "copilot-instructions.md")),
    ).rejects.toThrow();
    await expect(fs.access(path.join(cursorRulesWorkspace, "CLAUDE.md"))).rejects.toThrow();

    const claudeWorkspace = await makeTempDir("hone-init-claude-");
    const claudeRes = runCliArgs([
      "init",
      "--client",
      "claude",
      "--with-rules",
      "--workspace",
      claudeWorkspace,
    ]);
    expect(claudeRes.exitCode).toBe(0);
    expect(claudeRes.stdout).toContain("created: CLAUDE.md");
    expect(claudeRes.stdout).toContain("claude mcp add hone -- npx -y hone-mcp");
    expect(claudeRes.stdout).not.toContain(".mcp.json");

    const badClientRes = runCliArgs(["init", "--client", "zed", "--workspace", cursorWorkspace]);
    expect(badClientRes.exitCode).toBe(1);
    expect(badClientRes.stderr).toContain("Unsupported client 'zed'");

    const orphanFlagRes = runCliArgs(["--with-rules"]);
    expect(orphanFlagRes.exitCode).toBe(1);
    expect(orphanFlagRes.stderr).toContain("require the 'init' subcommand");
  });
});
