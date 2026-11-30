import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearDomainPackCache,
  composeDomainPacks,
  getBundledDomainPacks,
  routeDomainPack,
} from "../src/core/router.js";
import { clearWorkspaceScanCache, scanWorkspace } from "../src/core/scanner.js";
import { synthesizeSpecification } from "../src/core/synthesizer.js";
import {
  DEFAULT_MAX_DEEP_QUESTIONS,
  DEFAULT_MAX_QUICK_QUESTIONS,
  runTriageEngine,
} from "../src/core/triage.js";
import type { DomainPack } from "../src/schemas/domain-pack.js";
import { createHoneServer } from "../src/server.js";
import { exportSpecFile } from "../src/tools/export-spec.js";

describe("Phase 4: All 5 Domain Packs, Dual-Pack Composition, Weighted Routing & Safe SPEC.md Export", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    clearDomainPackCache();
    clearWorkspaceScanCache();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("loads and validates all 5 bundled YAML Domain Packs", () => {
    const packs = getBundledDomainPacks();
    expect([...packs.keys()].sort()).toEqual([
      "coding-architecture",
      "debug-refactor-review",
      "general-catchall",
      "product-api-spec",
      "ui-ux-design",
    ]);

    for (const pack of packs.values()) {
      expect(pack.slots.length).toBeGreaterThanOrEqual(5);
      expect(pack.trigger_keywords.length).toBeGreaterThan(0);
      expect(pack.output_sections.review_checklist.length).toBeGreaterThan(0);
    }
  });

  it("routes prompts accurately across debug-refactor-review, product-api-spec, and general-catchall fallback", async () => {
    const emptyDir = await makeTempDir("hone-phase4-route-");
    const workspace = await scanWorkspace(emptyDir);
    const packs = getBundledDomainPacks();

    const debugRoute = routeDomainPack({
      packs,
      prompt: "Debug the failing session race condition and write a regression fix",
      workspace,
    });
    expect(debugRoute.primary_pack.id).toBe("debug-refactor-review");
    expect(debugRoute.matched_by).toBe("keyword_routing");

    const apiRoute = routeDomainPack({
      packs,
      prompt: "Write an OpenAPI REST contract with RBAC permissions and schema versioning",
      workspace,
    });
    expect(apiRoute.primary_pack.id).toBe("product-api-spec");
    expect(apiRoute.matched_by).toBe("keyword_routing");

    const catchallRoute = routeDomainPack({
      packs,
      prompt: "Prepare a clear team runbook and onboarding guide for new hires",
      workspace,
    });
    expect(catchallRoute.primary_pack.id).toBe("general-catchall");
    expect(catchallRoute.matched_by).toBe("fallback");
  });

  it("supports automatic and explicit dual-pack composition with balanced 2+2 quick selection and deep cap", async () => {
    const emptyDir = await makeTempDir("hone-phase4-dual-");
    const workspace = await scanWorkspace(emptyDir);
    const packs = getBundledDomainPacks();

    const crossDomainRoute = routeDomainPack({
      packs,
      prompt:
        "Design a responsive analytics dashboard modal with dark mode and specify its OpenAPI REST endpoint contract",
      workspace,
    });
    expect(crossDomainRoute.secondary_pack).not.toBeNull();
    const routedIds = [
      crossDomainRoute.primary_pack.id,
      crossDomainRoute.secondary_pack?.id,
    ].sort();
    expect(routedIds).toEqual(["product-api-spec", "ui-ux-design"]);

    const codingPack = packs.get("coding-architecture");
    const debugPack = packs.get("debug-refactor-review");
    if (codingPack === undefined || debugPack === undefined) {
      throw new Error("Expected coding-architecture and debug-refactor-review packs.");
    }

    const composed = composeDomainPacks(codingPack, debugPack);
    // `regression_verification` in debug-refactor-review shares `auto_resolve_from: test_runner`
    // with `test_toolchain` in coding-architecture, so it should be deduplicated.
    const slotIds = composed.slots.map((slot) => slot.id);
    expect(slotIds).not.toContain("regression_verification");
    expect(new Set(slotIds).size).toBe(slotIds.length);

    const balancedQuickTriage = runTriageEngine({
      slots: composed.slots,
      mode: "quick",
      prompt: "Refactor the worker service after an intermittent crash",
      detected_domain: composed.id,
      workspace,
    });
    expect(balancedQuickTriage.open_questions.length).toBeLessThanOrEqual(
      DEFAULT_MAX_QUICK_QUESTIONS,
    );
    expect(balancedQuickTriage.open_questions.length).toBe(4);

    const originCounts = new Map<string, number>();
    for (const question of balancedQuickTriage.open_questions) {
      const origin = composed.slots.find((slot) => slot.id === question.id)?.origin_pack ?? "none";
      originCounts.set(origin, (originCounts.get(origin) ?? 0) + 1);
    }
    expect(originCounts.get("coding-architecture")).toBe(2);
    expect(originCounts.get("debug-refactor-review")).toBe(2);

    const deepTriage = runTriageEngine({
      slots: composed.slots,
      mode: "deep",
      prompt: "Refactor the worker service after an intermittent crash",
      detected_domain: composed.id,
      workspace,
    });
    expect(deepTriage.open_questions.length).toBeLessThanOrEqual(DEFAULT_MAX_DEEP_QUESTIONS);

    const spec = synthesizeSpecification({
      prompt: "Refactor the worker service after an intermittent crash",
      mode: "auto",
      resolution_source: "auto_mode",
      pack: composed,
      secondary_pack: debugPack,
      matched_by: "host_hint",
      workspace,
      already_specified_facts: undefined,
      detected_constraints: undefined,
      auto_resolved: [],
      decisions: [],
      defaulted_slots: [],
      custom_notes: null,
    });
    expect(spec).toContain("`coding-architecture`");
    expect(spec).toContain("`debug-refactor-review`");
  });

  it("exports SPEC.md safely inside workspace and auto-appends review checklist when absent", async () => {
    const workspaceDir = await makeTempDir("hone-export-ok-");

    const defaultExport = await exportSpecFile({
      specification_markdown: "# Custom Spec\n\nAll details finalized.",
      workspace_path: workspaceDir,
      output_path: "docs/SPEC.md",
      overwrite: true,
    });

    expect(defaultExport.status).toBe("exported");
    expect(defaultExport.relative_path).toBe("docs/SPEC.md");
    expect(defaultExport.has_review_checklist).toBe(true);
    expect(defaultExport.bytes_written).toBeGreaterThan(0);

    const writtenContent = await fs.readFile(defaultExport.path, "utf8");
    expect(writtenContent).toContain("## Verification Checklist");
    expect(writtenContent).toContain("- [ ]");

    await expect(
      exportSpecFile({
        specification_markdown: "# Updated Spec",
        workspace_path: workspaceDir,
        output_path: "docs/SPEC.md",
        overwrite: false,
      }),
    ).rejects.toThrow(/overwrite is false/);

    const withChecklist = await exportSpecFile({
      specification_markdown: "# Prechecked Spec\n\n- [ ] Existing item",
      workspace_path: workspaceDir,
      output_path: "SPEC.md",
      overwrite: true,
    });
    const preservedContent = await fs.readFile(withChecklist.path, "utf8");
    expect(preservedContent).not.toContain("## Verification Checklist");
    expect(preservedContent).toContain("- [ ] Existing item");
  });

  it("blocks path traversal, absolute paths, non-markdown extensions, protected folders, and unsafe roots via export_spec MCP tool", async () => {
    const workspaceDir = await makeTempDir("hone-export-guard-");
    const server = createHoneServer();
    const client = new Client({ name: "hone-export-test", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const invalidPaths = [
        "../outside.md",
        path.join(workspaceDir, "SPEC.md"),
        "notes.txt",
        ".env.md",
        ".git/SPEC.md",
        "node_modules/SPEC.md",
      ];

      for (const outputPath of invalidPaths) {
        const res = await client.callTool({
          name: "export_spec",
          arguments: {
            specification_markdown: "# Guard Test",
            workspace_path: workspaceDir,
            output_path: outputPath,
            overwrite: true,
          },
        });
        expect(res.isError).toBe(true);
      }

      const unsafeRootRes = await client.callTool({
        name: "export_spec",
        arguments: {
          specification_markdown: "# Unsafe Root Test",
          workspace_path: os.homedir(),
          output_path: "SPEC.md",
          overwrite: true,
        },
      });
      expect(unsafeRootRes.isError).toBe(true);

      const okRes = await client.callTool({
        name: "export_spec",
        arguments: {
          specification_markdown: "# Valid Export",
          workspace_path: workspaceDir,
          output_path: "SPEC.md",
          overwrite: true,
        },
      });
      expect(okRes.isError).not.toBe(true);
      const firstContent = Array.isArray(okRes.content) ? okRes.content[0] : undefined;
      expect(firstContent?.type).toBe("text");
      if (firstContent?.type === "text") {
        const parsed = JSON.parse(firstContent.text) as { relative_path: string; status: string };
        expect(parsed.status).toBe("exported");
        expect(parsed.relative_path).toBe("SPEC.md");
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("blocks export_spec when targetPath is a symbolic link or traverses a directory junction", async () => {
    const workspaceDir = await makeTempDir("hone-export-symlink-ws-");
    const outsideDir = await makeTempDir("hone-export-symlink-out-");
    const outsideFile = path.join(outsideDir, "outside-secret.md");
    await fs.writeFile(outsideFile, "ORIGINAL_SECRET_CONTENT", "utf8");

    const linkedDir = path.join(workspaceDir, "linked-dir");
    let createdDirLink = false;
    try {
      await fs.symlink(
        outsideDir,
        linkedDir,
        process.platform === "win32" ? "junction" : "dir",
      );
      createdDirLink = true;
    } catch {
      // Unprivileged environments may block directory symlinks; junctions work on Windows.
    }

    if (createdDirLink) {
      await expect(
        exportSpecFile({
          specification_markdown: "# Escape Attempt",
          workspace_path: workspaceDir,
          output_path: "linked-dir/SPEC.md",
          overwrite: true,
        }),
      ).rejects.toThrow(/symlink/i);
    }

    const symlinkTarget = path.join(workspaceDir, "SPEC.md");
    let createdFileSymlink = false;
    try {
      await fs.symlink(outsideFile, symlinkTarget, "file");
      createdFileSymlink = true;
    } catch {
      // Unprivileged Windows accounts without Developer Mode throw EPERM for file symlinks.
    }

    if (createdFileSymlink) {
      await expect(
        exportSpecFile({
          specification_markdown: "# Overwrite Attempt",
          workspace_path: workspaceDir,
          output_path: "SPEC.md",
          overwrite: true,
        }),
      ).rejects.toThrow(/symbolic link|symlink/i);
    } else {
      const realLstat = fs.lstat.bind(fs);
      const lstatSpy = vi
        .spyOn(fs, "lstat")
        .mockImplementation(async (target) => {
          if (path.resolve(String(target)) === path.resolve(symlinkTarget)) {
            return {
              isSymbolicLink: () => true,
            } as Awaited<ReturnType<typeof fs.lstat>>;
          }
          return realLstat(target);
        });

      await expect(
        exportSpecFile({
          specification_markdown: "# Overwrite Attempt",
          workspace_path: workspaceDir,
          output_path: "SPEC.md",
          overwrite: true,
        }),
      ).rejects.toThrow(/symbolic link/i);
      expect(lstatSpy).toHaveBeenCalled();
    }

    expect(await fs.readFile(outsideFile, "utf8")).toBe("ORIGINAL_SECRET_CONTENT");
  });

  it("does not auto-compose a vertical pack when detected_domain is explicitly general-catchall", async () => {
    const emptyDir = await makeTempDir("hone-catchall-hint-");
    const workspace = await scanWorkspace(emptyDir);
    const packs = getBundledDomainPacks();

    const catchallOnly = routeDomainPack({
      packs,
      prompt: "Prepare an onboarding guide for our REST OpenAPI API dashboard workflow",
      detected_domain: "general-catchall",
      workspace,
    });
    expect(catchallOnly.primary_pack.id).toBe("general-catchall");
    expect(catchallOnly.secondary_pack).toBeNull();
    expect(catchallOnly.matched_by).toBe("host_hint");

    const explicitSecondary = routeDomainPack({
      packs,
      prompt: "Prepare an API onboarding guide",
      detected_domain: "general-catchall",
      secondary_domain: "product-api-spec",
      workspace,
    });
    expect(explicitSecondary.primary_pack.id).toBe("general-catchall");
    expect(explicitSecondary.secondary_pack?.id).toBe("product-api-spec");
  });

  it("preserves primary_pack_id quota in selectQuickQuestionsBalanced even when secondary slots rank higher", async () => {
    const emptyDir = await makeTempDir("hone-primary-quota-");
    const workspace = await scanWorkspace(emptyDir);

    const primaryPack: DomainPack = {
      id: "primary-domain",
      name: "Primary Domain",
      description: "Primary test pack",
      trigger_keywords: ["primary"],
      workspace_detectors: {},
      slots: [
        {
          id: "p_high_1",
          label: "Primary High 1",
          priority: "high",
          mode_min: "quick",
          question: "Primary 1?",
          options: [
            { value: "a", label: "A", tradeoff_note: "A note" },
            { value: "b", label: "B", tradeoff_note: "B note" },
          ],
          default: "a",
          allow_creative_freedom: true,
        },
        {
          id: "p_high_2",
          label: "Primary High 2",
          priority: "high",
          mode_min: "quick",
          question: "Primary 2?",
          options: [
            { value: "a", label: "A", tradeoff_note: "A note" },
            { value: "b", label: "B", tradeoff_note: "B note" },
          ],
          default: "a",
          allow_creative_freedom: true,
        },
      ],
      output_sections: {
        objective_framing: "Primary framing",
        hard_constraint_rules: ["Rule"],
        freedom_guidance: ["Guide"],
        edge_cases_to_consider: ["Edge"],
        review_checklist: ["Check"],
      },
    };

    const secondaryPack: DomainPack = {
      id: "secondary-domain",
      name: "Secondary Domain",
      description: "Secondary test pack",
      trigger_keywords: ["secondary"],
      workspace_detectors: {},
      slots: [
        {
          id: "s_crit_1",
          label: "Secondary Critical 1",
          priority: "critical",
          mode_min: "quick",
          question: "Secondary 1?",
          options: [
            { value: "a", label: "A", tradeoff_note: "A note" },
            { value: "b", label: "B", tradeoff_note: "B note" },
          ],
          default: "a",
          allow_creative_freedom: false,
        },
        {
          id: "s_crit_2",
          label: "Secondary Critical 2",
          priority: "critical",
          mode_min: "quick",
          question: "Secondary 2?",
          options: [
            { value: "a", label: "A", tradeoff_note: "A note" },
            { value: "b", label: "B", tradeoff_note: "B note" },
          ],
          default: "a",
          allow_creative_freedom: false,
        },
      ],
      output_sections: {
        objective_framing: "Secondary framing",
        hard_constraint_rules: ["Rule"],
        freedom_guidance: ["Guide"],
        edge_cases_to_consider: ["Edge"],
        review_checklist: ["Check"],
      },
    };

    const composed = composeDomainPacks(primaryPack, secondaryPack);
    const triage = runTriageEngine({
      slots: composed.slots,
      mode: "quick",
      prompt: "Need a balanced plan",
      detected_domain: composed.id,
      primary_pack_id: primaryPack.id,
      workspace,
      max_quick_questions: 3,
    });

    const selectedIds = triage.open_questions.map((q) => q.id);
    const primaryCount = selectedIds.filter((id) => id.startsWith("p_")).length;
    const secondaryCount = selectedIds.filter((id) => id.startsWith("s_")).length;
    expect(primaryCount).toBe(2);
    expect(secondaryCount).toBe(1);
  });
});
