import fs from "node:fs";
import path from "node:path";
import { loadDomainPacksFromDir, resolveWorkspaceDomainPacks } from "./core/router.js";
import { SERVER_NAME, SERVER_VERSION } from "./server.js";

export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 19;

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
    "  hone-mcp --version | -v         Print package version and exit",
    "  hone-mcp --help | -h            Show this help output and exit",
    "  hone-mcp --check [options]      Verify Node.js runtime, bundled Domain Packs, and local packs",
    "",
    "Check options:",
    "  --workspace <dir>               Validate optional local '.hone/packs/*.yaml' overrides in <dir>",
    "",
    "Environment:",
    "  HONE_WORKSPACE                  Fallback workspace directory when clients omit workspace_path",
  ].join("\n") + "\n";
}

/**
 * Handles terminal diagnostic flags (`--version`, `--help`, `--check`) synchronously before
 * launching the stdio MCP transport. Returns `{ handled: false }` when invoked with no flags.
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
  let explicitWorkspace: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) {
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

  if (!runCheck) {
    return {
      handled: true,
      exitCode: 1,
      stdout: "",
      stderr: "'--workspace' must be paired with '--check'. Run 'hone-mcp --help' for usage.\n",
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
    const env = options?.env ?? process.env;
    const candidateWorkspace =
      explicitWorkspace ??
      (env.HONE_WORKSPACE !== undefined && env.HONE_WORKSPACE.trim().length > 0
        ? env.HONE_WORKSPACE.trim()
        : (options?.cwd ?? process.cwd()));

    const resolvedWorkspace = path.resolve(candidateWorkspace);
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
