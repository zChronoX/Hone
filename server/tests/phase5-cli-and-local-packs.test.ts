import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkNodeVersion, runCliArgs } from "../src/cli.js";
import {
  clearDomainPackCache,
  getBundledDomainPacks,
  resolveWorkspaceDomainPacks,
} from "../src/core/router.js";
import { clearWorkspaceScanCache } from "../src/core/scanner.js";
import { createHoneServer } from "../src/server.js";

const DEVOPS_PACK_YAML = [
  "id: devops-platform",
  "name: Cloud Infrastructure & Kubernetes Delivery",
  "description: Guides Terraform, Kubernetes, and Helm delivery specifications.",
  "intent_keywords:",
  "  - terraform",
  "  - kubernetes",
  "  - helm",
  "  - cluster",
  "trigger_keywords:",
  "  - deployment",
  "  - ingress",
  "  - rollback",
  "  - staging",
  "workspace_detectors:",
  "  dir_hints:",
  "    - infra",
  "    - charts",
  "slots:",
  "  - id: rollout_strategy",
  "    label: Rollout Strategy",
  "    priority: critical",
  "    mode_min: quick",
  "    question: Which deployment rollout strategy should be enforced?",
  "    default: rolling-with-readiness",
  "    allow_creative_freedom: false",
  "    options:",
  "      - value: rolling-with-readiness",
  "        label: Rolling Update With Readiness Gates",
  "        tradeoff_note: Zero extra duplicate footprint; slower instant cutback than blue-green.",
  "      - value: canary-progressive",
  "        label: Progressive Canary Cutover",
  "        tradeoff_note: Limits blast radius on metrics regressions; requires traffic splitting rules.",
  "  - id: environment_isolation",
  "    label: Environment Isolation",
  "    priority: high",
  "    mode_min: quick",
  "    question: How should staging and production configuration differ?",
  "    default: per-env-values",
  "    allow_creative_freedom: true",
  "    options:",
  "      - value: per-env-values",
  "        label: Shared Chart + Per-Env Values Overlay",
  "        tradeoff_note: Keeps topology DRY while parameterizing replicas and quotas.",
  "      - value: isolated-stacks",
  "        label: Separate Independent Stacks",
  "        tradeoff_note: Strict blast-radius boundary; more drift risk if unautomated.",
  "output_sections:",
  "  objective_framing: Frame the infrastructure change with deterministic provisioning and safe rollback gates.",
  "  hard_constraint_rules:",
  "    - Never hardcode cloud credentials, kubeconfigs, or plain-text secrets in manifests.",
  "    - Require health readiness probes and explicit rollback steps before promotion.",
  "  freedom_guidance:",
  "    - Structure Terraform modules and Helm helper templates cleanly for reuse across environments.",
  "  edge_cases_to_consider:",
  "    - Partial apply failures, state lock contention, and zero-capacity pod eviction windows.",
  "  review_checklist:",
  "    - Terraform plan / Helm template renders cleanly without plain-text secret literals.",
  "    - Readiness probes, resource limits, and rollback trigger thresholds are defined.",
].join("\n");

describe("Phase 5: CLI Diagnostic Flags & Project-Local .hone/packs Support", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    clearDomainPackCache();
    clearWorkspaceScanCache();
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("handles --version, --help, --check, and invalid CLI flags deterministically", async () => {
    expect(runCliArgs([]).handled).toBe(false);

    const versionRes = runCliArgs(["--version"]);
    expect(versionRes.handled).toBe(true);
    expect(versionRes.exitCode).toBe(0);
    expect(versionRes.stdout.trim()).toBe("hone-mcp v0.1.0");

    const helpRes = runCliArgs(["-h"]);
    expect(helpRes.handled).toBe(true);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("--check");
    expect(helpRes.stdout).toContain("HONE_WORKSPACE");

    const unknownRes = runCliArgs(["--unknown-flag"]);
    expect(unknownRes.handled).toBe(true);
    expect(unknownRes.exitCode).toBe(1);
    expect(unknownRes.stderr).toContain("Unknown argument '--unknown-flag'");

    expect(checkNodeVersion("20.18.0").ok).toBe(false);
    expect(checkNodeVersion("22.19.0").ok).toBe(true);
    expect(checkNodeVersion("26.13.1").ok).toBe(true);

    const oldNodeCheck = runCliArgs(["--check"], { nodeVersion: "20.10.0" });
    expect(oldNodeCheck.exitCode).toBe(1);
    expect(oldNodeCheck.stderr).toContain("does not meet minimum requirement");

    const workspaceDir = await makeTempDir("hone-cli-check-");
    await fs.mkdir(path.join(workspaceDir, ".hone", "packs"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, ".hone", "packs", "devops-platform.yaml"),
      DEVOPS_PACK_YAML,
      "utf8",
    );

    const checkOk = runCliArgs(["--check", "--workspace", workspaceDir]);
    expect(checkOk.exitCode).toBe(0);
    expect(checkOk.stdout).toContain("check: OK");
    expect(checkOk.stdout).toContain("Bundled Domain Packs (5):");
    expect(checkOk.stdout).toContain("Local Domain Packs (1)");
    expect(checkOk.stdout).toContain("devops-platform");

    await fs.writeFile(
      path.join(workspaceDir, ".hone", "packs", "broken.yaml"),
      "id: broken_bad\nname: Broken\n",
      "utf8",
    );
    const checkBroken = runCliArgs(["--check", `--workspace=${workspaceDir}`]);
    expect(checkBroken.exitCode).toBe(1);
    expect(checkBroken.stderr).toContain("check failed:");

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const serverRoot = path.resolve(currentDir, "..");
    const cliStdout = execFileSync(
      process.execPath,
      ["--import", "tsx", path.join(serverRoot, "src", "index.ts"), "--version"],
      { cwd: serverRoot, encoding: "utf8" },
    );
    expect(cliStdout.trim()).toBe("hone-mcp v0.1.0");
  });

  it("loads project-local .hone/packs/*.yaml extensions and overrides without mutating global packs", async () => {
    const customWorkspace = await makeTempDir("hone-local-pack-");
    await fs.mkdir(path.join(customWorkspace, ".hone", "packs"), { recursive: true });
    await fs.writeFile(
      path.join(customWorkspace, ".hone", "packs", "devops-platform.yaml"),
      DEVOPS_PACK_YAML,
      "utf8",
    );

    const bundled = getBundledDomainPacks();
    const resolved = resolveWorkspaceDomainPacks(bundled, customWorkspace);
    expect(resolved.local_pack_ids).toEqual(["devops-platform"]);
    expect(resolved.packs.size).toBe(6);
    expect(bundled.has("devops-platform")).toBe(false);

    const server = createHoneServer();
    const client = new Client({ name: "hone-local-pack-client", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const customResult = await client.callTool({
        name: "refine_prompt",
        arguments: {
          prompt: "Provision a Kubernetes Helm deployment with Terraform staging ingress",
          mode: "auto",
          workspace_path: customWorkspace,
        },
      });
      expect(customResult.isError).toBeFalsy();
      const customText = (customResult.content as { type: string; text: string }[])[0]?.text ?? "";
      expect(customText).toContain("Cloud Infrastructure & Kubernetes Delivery (`devops-platform`");
      expect(customText).toContain("Rollout Strategy");

      // Local pack overriding built-in coding-architecture inside another workspace
      const overrideWorkspace = await makeTempDir("hone-override-pack-");
      await fs.mkdir(path.join(overrideWorkspace, ".hone", "packs"), { recursive: true });
      await fs.writeFile(
        path.join(overrideWorkspace, ".hone", "packs", "coding-override.yaml"),
        [
          "id: coding-architecture",
          "name: Custom Fintech Engineering",
          "description: Workspace override enforcing ledger invariants.",
          "intent_keywords:",
          "  - ledger",
          "  - service",
          "trigger_keywords:",
          "  - service",
          "  - architecture",
          "workspace_detectors: {}",
          "slots:",
          "  - id: ledger_precision",
          "    label: Monetary Precision",
          "    priority: critical",
          "    mode_min: quick",
          "    question: Which arithmetic representation should ledger entries use?",
          "    default: integer-minor-units",
          "    allow_creative_freedom: false",
          "    options:",
          "      - value: integer-minor-units",
          "        label: Integer Minor Units (Cents)",
          "        tradeoff_note: Zero floating-point drift; requires explicit currency exponent scaling.",
          "output_sections:",
          "  objective_framing: Frame fintech services around strict double-entry invariants.",
          "  hard_constraint_rules:",
          "    - Never represent currency balances with binary floating-point numbers.",
          "  freedom_guidance:",
          "    - Keep repository transactions modular and auditable.",
          "  edge_cases_to_consider:",
          "    - Idempotent retries across concurrent transfers.",
          "  review_checklist:",
          "    - Ledger balances sum to zero per transaction.",
        ].join("\n"),
        "utf8",
      );

      const overrideResult = await client.callTool({
        name: "refine_prompt",
        arguments: {
          prompt: "Build a ledger transfer service",
          mode: "auto",
          workspace_path: overrideWorkspace,
        },
      });
      const overrideText =
        (overrideResult.content as { type: string; text: string }[])[0]?.text ?? "";
      expect(overrideText).toContain("Custom Fintech Engineering (`coding-architecture`");
      expect(overrideText).toContain("Integer Minor Units");

      // Malformed local pack in non-strict runtime logs warning on stderr and degrades gracefully
      const brokenWorkspace = await makeTempDir("hone-broken-local-pack-");
      await fs.mkdir(path.join(brokenWorkspace, ".hone", "packs"), { recursive: true });
      await fs.writeFile(
        path.join(brokenWorkspace, ".hone", "packs", "broken.yaml"),
        "id: Invalid_Upper_ID\n",
        "utf8",
      );
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const brokenResult = await client.callTool({
        name: "refine_prompt",
        arguments: {
          prompt: "Implement a backend queue worker service",
          mode: "auto",
          workspace_path: brokenWorkspace,
        },
      });
      expect(stderrSpy).toHaveBeenCalled();
      expect(brokenResult.isError).toBeFalsy();
      const brokenText =
        (brokenResult.content as { type: string; text: string }[])[0]?.text ?? "";
      expect(brokenText).toContain("Software Engineering & Architecture (`coding-architecture`");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
