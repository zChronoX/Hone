import fs from "node:fs";
import path from "node:path";
import { loadDomainPacksFromDir, resolveWorkspaceDomainPacks } from "./core/router.js";
import { SERVER_NAME, SERVER_VERSION } from "./server.js";

export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 19;

export const INIT_CLIENTS = ["vscode", "cursor", "claude", "all"] as const;
export type InitClientTarget = (typeof INIT_CLIENTS)[number];

export const HONE_RULES_START_MARKER = "<!-- hone-mcp:start -->";
export const HONE_RULES_END_MARKER = "<!-- hone-mcp:end -->";

const HONE_MANAGED_RULES_BLOCK = [
  HONE_RULES_START_MARKER,
  "## Hone MCP Workflow Rules",
  "",
  "- When a user request is vague or underspecified, invoke the Hone `refine_prompt` tool in `quick` mode (`mode: \"quick\"`) before writing implementation code. Populate `workspace_path`, `detected_domain` (and `secondary_domain` when cross-domain), `already_specified_facts`, and `detected_constraints`, then present `# Hone Refined Specification` verbatim in chat.",
  "- After user approval, optionally export the specification to `SPEC.md` using `export_spec`.",
  "- After implementing changes in a workspace that contains `SPEC.md`, invoke `verify_against_spec` to audit every checklist item and hard constraint against actual workspace changes before finishing.",
  HONE_RULES_END_MARKER,
].join("\n");

export interface NodeVersionCheck {
  readonly ok: boolean;
  readonly current: string;
  readonly required: string;
}

export interface CliExecutionResult {
  readonly handled: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunCliOptions {
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly nodeVersion?: string | undefined;
}

/**
 * Checks whether the running Node.js runtime satisfies `>= 22.19.0`.
 */
export function checkNodeVersion(versionStr: string = process.versions.node): NodeVersionCheck {
  const clean = versionStr.replace(/^v/i, "");
  const [majorRaw, minorRaw] = clean.split(".");
  const major = Number.parseInt(majorRaw ?? "0", 10);
  const minor = Number.parseInt(minorRaw ?? "0", 10);
  const ok =
    Number.isFinite(major) &&
    Number.isFinite(minor) &&
    (major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR));

  return {
    ok,
    current: clean,
    required: `${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0`,
  };
}

function formatHelpText(): string {
  return [
    `${SERVER_NAME} v${SERVER_VERSION} - Local MCP server for prompt refinement`,
    "",
    "Usage:",
    "  hone-mcp                        Start the MCP server over stdio (default for MCP clients)",
    "  hone-mcp init [options]         Configure MCP client integration and optional agent rules",
    "  hone-mcp --version | -v         Print package version and exit",
    "  hone-mcp --help | -h            Show this help output and exit",
    "  hone-mcp --check [options]      Verify Node.js runtime, bundled Domain Packs, and local packs",
    "",
    "Init options:",
    "  --client <vscode|cursor|claude|all>  Target client configuration (default: vscode)",
    "  --workspace <dir>                    Target workspace directory (default: HONE_WORKSPACE or cwd)",
    "  --with-rules                         Idempotently upsert agent rules (.github/copilot-instructions.md / CLAUDE.md)",
    "  --local                              Point config to 'node ./server/dist/index.js' instead of 'npx -y hone-mcp'",
    "  --dry-run                            Show planned file changes without writing to disk",
    "",
    "Check options:",
    "  --workspace <dir>               Validate optional local '.hone/packs/*.yaml' overrides in <dir>",
    "",
    "Environment:",
    "  HONE_WORKSPACE                  Fallback workspace directory when clients omit workspace_path",
  ].join("\n") + "\n";
}

interface PlannedFileOperation {
  readonly filePath: string;
  readonly relativePath: string;
  readonly action: "create" | "update" | "unchanged";
  readonly nextContent: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInitClientTarget(value: string): value is InitClientTarget {
  return (INIT_CLIENTS as readonly string[]).includes(value);
}

function resolveWorkspaceCandidate(
  explicitWorkspace: string | undefined,
  options: RunCliOptions | undefined,
): string {
  const env = options?.env ?? process.env;
  const envWorkspace = env["HONE_WORKSPACE"];
  const candidate =
    explicitWorkspace ??
    (envWorkspace !== undefined && envWorkspace.trim().length > 0
      ? envWorkspace.trim()
      : (options?.cwd ?? process.cwd()));

  return path.resolve(candidate);
}

function isFilesystemRoot(resolvedPath: string): boolean {
  const parsedRoot = path.resolve(path.parse(resolvedPath).root);
  if (process.platform === "win32") {
    return resolvedPath.toLowerCase() === parsedRoot.toLowerCase();
  }
  return resolvedPath === parsedRoot;
}

function assertNotSymlinkOrDir(filePath: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    if (code === "ENOENT") {
      return false;
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to modify symbolic link '${filePath}'.`);
  }
  if (!stat.isFile()) {
    throw new Error(`Target path '${filePath}' exists and is not a regular file.`);
  }
  return true;
}

function planMcpJsonMerge(
  workspaceRoot: string,
  relativePath: string,
  honeEntry: { readonly command: string; readonly args: readonly string[] },
): PlannedFileOperation {
  const filePath = path.join(workspaceRoot, ...relativePath.split("/"));
  const exists = assertNotSymlinkOrDir(filePath);

  let existingRaw = "";
  let rootRecord: Record<string, unknown> = {};

  if (exists) {
    existingRaw = fs.readFileSync(filePath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Malformed JSON in '${filePath}' (${detail}). Refusing to overwrite existing configuration.`,
        { cause: error },
      );
    }

    if (!isPlainRecord(parsed)) {
      throw new Error(
        `Invalid MCP configuration in '${filePath}': root JSON value must be an object. Refusing to overwrite.`,
      );
    }

    const existingServers = parsed["mcpServers"];
    if (existingServers !== undefined && !isPlainRecord(existingServers)) {
      throw new Error(
        `Invalid MCP configuration in '${filePath}': 'mcpServers' must be a JSON object. Refusing to overwrite.`,
      );
    }

    rootRecord = parsed;
  }

  const currentServers = isPlainRecord(rootRecord["mcpServers"]) ? rootRecord["mcpServers"] : {};
  const mergedConfig: Record<string, unknown> = {
    ...rootRecord,
    mcpServers: {
      ...currentServers,
      hone: {
        command: honeEntry.command,
        args: [...honeEntry.args],
      },
    },
  };

  const nextContent = `${JSON.stringify(mergedConfig, null, 2)}\n`;
  const action: PlannedFileOperation["action"] = !exists
    ? "create"
    : existingRaw === nextContent
      ? "unchanged"
      : "update";

  return {
    filePath,
    relativePath,
    action,
    nextContent,
  };
}

function planRulesFileUpsert(
  workspaceRoot: string,
  relativePath: string,
): PlannedFileOperation {
  const filePath = path.join(workspaceRoot, ...relativePath.split("/"));
  const exists = assertNotSymlinkOrDir(filePath);

  if (!exists) {
    return {
      filePath,
      relativePath,
      action: "create",
      nextContent: `${HONE_MANAGED_RULES_BLOCK}\n`,
    };
  }

  const existingRaw = fs.readFileSync(filePath, "utf8");
  const normalizedExisting = existingRaw.replace(/\r\n/g, "\n");

  if (normalizedExisting.trim().length === 0) {
    const nextContent = `${HONE_MANAGED_RULES_BLOCK}\n`;
    return {
      filePath,
      relativePath,
      action: existingRaw === nextContent ? "unchanged" : "update",
      nextContent,
    };
  }

  const startIdx = normalizedExisting.indexOf(HONE_RULES_START_MARKER);
  const endIdx = normalizedExisting.indexOf(HONE_RULES_END_MARKER);

  let nextContent: string;
  if (startIdx === -1 && endIdx === -1) {
    nextContent = `${normalizedExisting.trimEnd()}\n\n${HONE_MANAGED_RULES_BLOCK}\n`;
  } else if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = normalizedExisting.slice(0, startIdx);
    const after = normalizedExisting.slice(endIdx + HONE_RULES_END_MARKER.length);
    const combined = `${before}${HONE_MANAGED_RULES_BLOCK}${after}`;
    nextContent = combined.endsWith("\n") ? combined : `${combined}\n`;
  } else {
    throw new Error(
      `Mismatched Hone rule markers in '${filePath}'. Expected both '${HONE_RULES_START_MARKER}' and '${HONE_RULES_END_MARKER}' in order.`,
    );
  }

  const lineEnding = existingRaw.includes("\r\n") ? "\r\n" : "\n";
  const finalContent =
    lineEnding === "\r\n" ? nextContent.replace(/\n/g, "\r\n") : nextContent;

  return {
    filePath,
    relativePath,
    action: existingRaw === finalContent ? "unchanged" : "update",
    nextContent: finalContent,
  };
}

function formatOperationLabel(action: PlannedFileOperation["action"], dryRun: boolean): string {
  if (dryRun) {
    if (action === "create") {
      return "would create";
    }
    if (action === "update") {
      return "would update";
    }
    return "would keep unchanged";
  }

  if (action === "create") {
    return "created";
  }
  if (action === "update") {
    return "updated";
  }
  return "unchanged";
}

function executeInitCommand(params: {
  readonly client: InitClientTarget;
  readonly explicitWorkspace: string | undefined;
  readonly withRules: boolean;
  readonly local: boolean;
  readonly dryRun: boolean;
  readonly options: RunCliOptions | undefined;
}): CliExecutionResult {
  try {
    const resolvedWorkspace = resolveWorkspaceCandidate(params.explicitWorkspace, params.options);
    if (isFilesystemRoot(resolvedWorkspace)) {
      return {
        handled: true,
        exitCode: 1,
        stdout: "",
        stderr: `Refusing to initialize Hone at filesystem root '${resolvedWorkspace}'.\n`,
      };
    }

    if (!fs.existsSync(resolvedWorkspace) || !fs.statSync(resolvedWorkspace).isDirectory()) {
      return {
        handled: true,
        exitCode: 1,
        stdout: "",
        stderr: `Workspace directory '${resolvedWorkspace}' does not exist or is not a directory.\n`,
      };
    }

    const honeEntry = params.local
      ? { command: "node", args: ["./server/dist/index.js"] }
      : { command: "npx", args: ["-y", "hone-mcp"] };

    const plannedOps: PlannedFileOperation[] = [];
    if (params.client === "vscode" || params.client === "all") {
      plannedOps.push(planMcpJsonMerge(resolvedWorkspace, ".mcp.json", honeEntry));
    }
    if (params.client === "cursor" || params.client === "all") {
      plannedOps.push(planMcpJsonMerge(resolvedWorkspace, ".cursor/mcp.json", honeEntry));
    }

    if (params.withRules) {
      if (params.client === "vscode" || params.client === "all") {
        plannedOps.push(
          planRulesFileUpsert(resolvedWorkspace, ".github/copilot-instructions.md"),
        );
      }
      if (params.client === "claude" || params.client === "all") {
        plannedOps.push(planRulesFileUpsert(resolvedWorkspace, "CLAUDE.md"));
      }
    }

    if (!params.dryRun) {
      for (const op of plannedOps) {
        if (op.action === "unchanged") {
          continue;
        }
        fs.mkdirSync(path.dirname(op.filePath), { recursive: true });
        fs.writeFileSync(op.filePath, op.nextContent, "utf8");
      }
    }

    const headerSuffix = params.dryRun ? " [dry-run]" : "";
    const lines: string[] = [
      `${SERVER_NAME} v${SERVER_VERSION} init${headerSuffix} (client: ${params.client}, workspace: ${resolvedWorkspace})`,
    ];

    for (const op of plannedOps) {
      lines.push(`  - ${formatOperationLabel(op.action, params.dryRun)}: ${op.relativePath}`);
    }

    if (params.client === "cursor" && params.withRules) {
      lines.push(
        "  - note: --with-rules currently updates only .github/copilot-instructions.md (vscode) and CLAUDE.md (claude); no rules file was modified for cursor.",
      );
    }

    if (params.client === "claude" || params.client === "all") {
      const claudeCmd = params.local
        ? "claude mcp add hone -- node ./server/dist/index.js"
        : "claude mcp add hone -- npx -y hone-mcp";
      lines.push(`  - Claude Code MCP command: ${claudeCmd}`);
    }

    return {
      handled: true,
      exitCode: 0,
      stdout: `${lines.join("\n")}\n`,
      stderr: "",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: `${SERVER_NAME} init failed: ${message}\n`,
    };
  }
}

/**
 * Handles terminal commands and diagnostic flags (`init`, `--version`, `--help`, `--check`)
 * synchronously before launching the stdio MCP transport. Returns `{ handled: false }` when
 * invoked with no arguments.
 */
export function runCliArgs(
  argv: readonly string[],
  options?: RunCliOptions,
): CliExecutionResult {
  if (argv.length === 0) {
    return { handled: false, exitCode: 0, stdout: "", stderr: "" };
  }

  let showHelp = false;
  let showVersion = false;
  let runCheck = false;
  let runInit = false;
  let initClient: InitClientTarget = "vscode";
  let hasInitClientFlag = false;
  let withRules = false;
  let useLocal = false;
  let dryRun = false;
  let explicitWorkspace: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
      continue;
    }

    if (arg === "init") {
      runInit = true;
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      showHelp = true;
      continue;
    }

    if (arg === "--version" || arg === "-v") {
      showVersion = true;
      continue;
    }

    if (arg === "--check") {
      runCheck = true;
      continue;
    }

    if (arg === "--with-rules") {
      withRules = true;
      continue;
    }

    if (arg === "--local") {
      useLocal = true;
      continue;
    }

    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }

    if (arg === "--client") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: `Missing client target after '--client'. Expected one of: ${INIT_CLIENTS.join(", ")}.\n`,
        };
      }
      if (!isInitClientTarget(value)) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: `Unsupported client '${value}'. Expected one of: ${INIT_CLIENTS.join(", ")}.\n`,
        };
      }
      initClient = value;
      hasInitClientFlag = true;
      index += 1;
      continue;
    }

    if (arg.startsWith("--client=")) {
      const value = arg.slice("--client=".length).trim();
      if (!isInitClientTarget(value)) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: `Unsupported client '${value}'. Expected one of: ${INIT_CLIENTS.join(", ")}.\n`,
        };
      }
      initClient = value;
      hasInitClientFlag = true;
      continue;
    }

    if (arg === "--workspace") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: "Missing directory path after '--workspace'.\n",
        };
      }
      explicitWorkspace = value;
      index += 1;
      continue;
    }

    if (arg.startsWith("--workspace=")) {
      const value = arg.slice("--workspace=".length).trim();
      if (value.length === 0) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: "Empty directory path in '--workspace='.\n",
        };
      }
      explicitWorkspace = value;
      continue;
    }

    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: `Unknown argument '${arg}'. Run 'hone-mcp --help' for usage.\n`,
    };
  }

  if (showHelp) {
    return {
      handled: true,
      exitCode: 0,
      stdout: formatHelpText(),
      stderr: "",
    };
  }

  if (showVersion) {
    return {
      handled: true,
      exitCode: 0,
      stdout: `${SERVER_NAME} v${SERVER_VERSION}\n`,
      stderr: "",
    };
  }

  if (runInit && runCheck) {
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: "Cannot combine 'init' with '--check'. Run 'hone-mcp --help' for usage.\n",
    };
  }

  if (!runInit && (hasInitClientFlag || withRules || useLocal || dryRun)) {
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: "'--client', '--with-rules', '--local', and '--dry-run' require the 'init' subcommand.\n",
    };
  }

  if (runInit) {
    return executeInitCommand({
      client: initClient,
      explicitWorkspace,
      withRules,
      local: useLocal,
      dryRun,
      options,
    });
  }

  if (!runCheck) {
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: "'--workspace' must be paired with 'init' or '--check'. Run 'hone-mcp --help' for usage.\n",
    };
  }

  const nodeCheck = checkNodeVersion(options?.nodeVersion);
  if (!nodeCheck.ok) {
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: `Node.js v${nodeCheck.current} does not meet minimum requirement >=${nodeCheck.required}.\n`,
    };
  }

  try {
    const bundledPacks = loadDomainPacksFromDir();
    const bundledIds = [...bundledPacks.keys()].sort();
    const resolvedWorkspace = resolveWorkspaceCandidate(explicitWorkspace, options);
    if (explicitWorkspace !== undefined) {
      if (!fs.existsSync(resolvedWorkspace) || !fs.statSync(resolvedWorkspace).isDirectory()) {
        return {
          handled: true,
          exitCode: 1,
          stdout: "",
          stderr: `Workspace directory '${resolvedWorkspace}' does not exist or is not a directory.\n`,
        };
      }
    }

    const localResolution = resolveWorkspaceDomainPacks(bundledPacks, resolvedWorkspace, {
      strict: true,
    });

    const lines = [
      `${SERVER_NAME} v${SERVER_VERSION} check: OK`,
      `Node.js: v${nodeCheck.current} (required >=${nodeCheck.required})`,
      `Bundled Domain Packs (${bundledIds.length}): ${bundledIds.join(", ")}`,
      localResolution.local_pack_ids.length > 0
        ? `Local Domain Packs (${localResolution.local_pack_ids.length}) in ${resolvedWorkspace}: ${localResolution.local_pack_ids.join(", ")}`
        : `Local Domain Packs: none found in ${resolvedWorkspace}`,
    ];

    return {
      handled: true,
      exitCode: 0,
      stdout: `${lines.join("\n")}\n`,
      stderr: "",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: `${SERVER_NAME} check failed: ${message}\n`,
    };
  }
}
