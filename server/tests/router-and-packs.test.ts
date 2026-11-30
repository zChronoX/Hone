import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearDomainPackCache,
  getBundledDomainPacks,
  loadDomainPacksFromDir,
  routeDomainPack,
} from "../src/core/router.js";
import { scanWorkspace } from "../src/core/scanner.js";
import { synthesizeSpecification } from "../src/core/synthesizer.js";
import { runTriageEngine } from "../src/core/triage.js";

describe("Domain Pack Loader, Router, Monorepo Disambiguation, and Spec Synthesizer", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    clearDomainPackCache();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("loads and validates bundled coding-architecture and ui-ux-design YAML packs", () => {
    const packs = getBundledDomainPacks();
    expect(packs.has("coding-architecture")).toBe(true);
    expect(packs.has("ui-ux-design")).toBe(true);

    const codingPack = packs.get("coding-architecture");
    const uiPack = packs.get("ui-ux-design");
    expect(codingPack?.slots.length).toBeGreaterThanOrEqual(6);
    expect(uiPack?.slots.length).toBeGreaterThanOrEqual(6);
    expect(codingPack?.output_sections.review_checklist.length).toBeGreaterThan(0);
    expect(uiPack?.output_sections.edge_cases_to_consider.length).toBeGreaterThan(0);
  });

  it("rejects malformed YAML packs whose default option is missing or slot IDs collide", async () => {
    const dir = await makeTempDir("hone-bad-pack-");
    await fs.writeFile(
      path.join(dir, "broken.yaml"),
      [
        "id: coding-architecture",
        "name: Broken Pack",
        "description: Invalid default test",
        "trigger_keywords:",
        "  - api",
        "workspace_detectors: {}",
        "slots:",
        "  - id: scope",
        "    label: Scope",
        "    priority: critical",
        "    mode_min: quick",
        "    question: Pick scope",
        "    options:",
        "      - value: mvp",
        "        label: MVP",
        "        tradeoff_note: Fast.",
        "    default: nonexistent-option",
        "    allow_creative_freedom: false",
        "output_sections:",
        "  objective_framing: Frame",
        "  hard_constraint_rules:",
        "    - Rule",
        "  freedom_guidance:",
        "    - Guide",
        "  edge_cases_to_consider:",
        "    - Edge",
        "  review_checklist:",
        "    - Check",
      ].join("\n"),
      "utf8",
    );

    expect(() => loadDomainPacksFromDir(dir)).toThrow(/Invalid Domain Pack 'broken\.yaml'/);
  });

  it("routes coding vs UI/UX prompts accurately and honors explicit host domain hints", async () => {
    const emptyDir = await makeTempDir("hone-route-empty-");
    const workspace = await scanWorkspace(emptyDir);
    const packs = getBundledDomainPacks();

    const codingRoute = routeDomainPack({
      packs,
      prompt: "Implement a webhook retry queue with dead-letter handling",
      workspace,
    });
    expect(codingRoute.pack.id).toBe("coding-architecture");
    expect(codingRoute.matched_by).toBe("keyword_routing");

    const uiRoute = routeDomainPack({
      packs,
      prompt: "Build a responsive SaaS billing dashboard with dark mode",
      workspace,
    });
    expect(uiRoute.pack.id).toBe("ui-ux-design");
    expect(uiRoute.matched_by).toBe("keyword_routing");

    const hintedRoute = routeDomainPack({
      packs,
      prompt: "Build a webhook retry monitor",
      detected_domain: "ui-ux-design",
      workspace,
    });
    expect(hintedRoute.pack.id).toBe("ui-ux-design");
    expect(hintedRoute.matched_by).toBe("host_hint");
  });

  it("disambiguates multi-stack monorepos by routed domain (frontend vs backend)", async () => {
    const monoDir = await makeTempDir("hone-monorepo-");
    await fs.mkdir(path.join(monoDir, "frontend"));
    await fs.mkdir(path.join(monoDir, "backend"));

    await fs.writeFile(
      path.join(monoDir, "frontend", "package.json"),
      JSON.stringify({
        name: "web-dashboard",
        dependencies: { react: "^19.0.0" },
        devDependencies: { typescript: "^5.8.0", tailwindcss: "^4.0.0", vitest: "^3.0.0" },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(monoDir, "frontend", "tsconfig.json"), "{}", "utf8");

    await fs.writeFile(
      path.join(monoDir, "backend", "pyproject.toml"),
      [
        "[project]",
        'name = "webhook-api"',
        'dependencies = ["fastapi>=0.115.0"]',
        "[tool.pytest.ini_options]",
        'testpaths = ["tests"]',
      ].join("\n"),
      "utf8",
    );

    const workspace = await scanWorkspace(monoDir);
    expect(workspace.subpackages).toHaveLength(2);

    const packs = getBundledDomainPacks();

    const uiRoute = routeDomainPack({
      packs,
      prompt: "Design a responsive billing analytics dashboard with dark mode",
      workspace,
    });
    expect(uiRoute.pack.id).toBe("ui-ux-design");
    expect(uiRoute.focused_workspace.focused_subpackage).toBe("frontend");
    expect(uiRoute.focused_workspace.primary_language).toBe("TypeScript");
    expect(uiRoute.focused_workspace.frameworks).toEqual(["React"]);
    expect(uiRoute.focused_workspace.ui_styling).toEqual(["Tailwind CSS"]);

    const uiTriage = runTriageEngine({
      slots: uiRoute.pack.slots,
      mode: "quick",
      prompt: "Design a responsive billing analytics dashboard with dark mode",
      detected_domain: uiRoute.pack.id,
      workspace: uiRoute.focused_workspace,
    });
    expect(uiTriage.auto_resolved.map((item) => item.id)).toEqual(
      expect.arrayContaining(["frontend_framework", "ui_styling_system"]),
    );

    const backendRoute = routeDomainPack({
      packs,
      prompt: "Implement a backend webhook queue service with retries",
      workspace,
    });
    expect(backendRoute.pack.id).toBe("coding-architecture");
    expect(backendRoute.focused_workspace.focused_subpackage).toBe("backend");
    expect(backendRoute.focused_workspace.primary_language).toBe("Python");
    expect(backendRoute.focused_workspace.test_runner).toBe("Pytest");

    const backendTriage = runTriageEngine({
      slots: backendRoute.pack.slots,
      mode: "deep",
      prompt: "Implement a backend webhook queue service with retries",
      detected_domain: backendRoute.pack.id,
      workspace: backendRoute.focused_workspace,
    });
    expect(backendTriage.auto_resolved.map((item) => item.id)).toEqual(
      expect.arrayContaining(["target_stack", "test_toolchain"]),
    );
  });

  it("synthesizes pack-specific 5-section specs for coding and UI/UX across auto, quick, and deep", async () => {
    const dir = await makeTempDir("hone-synth-");
    const workspace = await scanWorkspace(dir);
    const packs = getBundledDomainPacks();
    const uiPack = packs.get("ui-ux-design");
    if (uiPack === undefined) {
      throw new Error("Expected ui-ux-design pack.");
    }

    const triage = runTriageEngine({
      slots: uiPack.slots,
      mode: "deep",
      prompt: "Create a customer subscription drawer",
      detected_domain: uiPack.id,
      workspace,
    });

    const spec = synthesizeSpecification({
      prompt: "Create a customer subscription drawer",
      mode: "deep",
      resolution_source: "auto_mode",
      pack: uiPack,
      matched_by: "keyword_routing",
      workspace,
      already_specified_facts: ["Drawer slides from right on desktop"],
      detected_constraints: ["Must support Escape key dismissal"],
      auto_resolved: triage.auto_resolved,
      decisions: [],
      defaulted_slots: triage.defaulted_slots,
      custom_notes: "Preserve existing brand accent color",
    });

    expect(spec).toContain("UI/UX & Frontend Design (`ui-ux-design`");
    expect(spec).toContain(uiPack.output_sections.objective_framing);
    expect(spec).toContain("Drawer slides from right on desktop");
    expect(spec).toContain("Must support Escape key dismissal");
    expect(spec).toContain("Preserve existing brand accent color");
    expect(spec).toContain("## 5. Edge Cases, Acceptance Criteria & Review Checklist");
    expect(spec).toContain("Key Edge Cases to Address:");
    expect(spec).toContain("All user `custom_notes` overrides are satisfied");
  });

  it("promotes critical and non-creative prompt-resolved slots into Hard Constraints and Decisions without duplicates", async () => {
    const dir = await makeTempDir("hone-synth-prompt-promote-");
    const workspace = await scanWorkspace(dir);
    const packs = getBundledDomainPacks();
    const codingPack = packs.get("coding-architecture");
    if (codingPack === undefined) {
      throw new Error("Expected coding-architecture pack.");
    }

    const prompt = "Build a TypeScript MVP CLI service with durable postgres storage";
    const triage = runTriageEngine({
      slots: codingPack.slots,
      mode: "quick",
      prompt,
      detected_domain: codingPack.id,
      workspace,
    });

    const spec = synthesizeSpecification({
      prompt,
      mode: "quick",
      resolution_source: "auto_mode",
      pack: codingPack,
      matched_by: "keyword_routing",
      workspace,
      already_specified_facts: undefined,
      detected_constraints: undefined,
      auto_resolved: triage.auto_resolved,
      decisions: [],
      defaulted_slots: triage.defaulted_slots,
      custom_notes: null,
    });

    const hardConstraintsSection =
      spec.split("## 2. Hard Constraints")[1]?.split("## 3. Decisions & Accepted Trade-offs")[0] ??
      "";
    const decisionsSection =
      spec.split("## 3. Decisions & Accepted Trade-offs")[1]?.split("## 4. Intentional Freedom Spaces")[0] ??
      "";

    // `target_stack` uses LOCKED_STACK_KEYS -> Locked from Context only once
    expect(hardConstraintsSection).toContain("**Target Language & Stack (Locked from Context):** TypeScript");
    expect(hardConstraintsSection).not.toContain("**Target Language & Stack (Locked from Prompt):**");

    // `delivery_scope` is critical & allow_creative_freedom=false -> promoted to Hard Constraints & Decisions
    expect(hardConstraintsSection).toContain(
      "**Delivery Scope (Locked from Prompt):** Focused MVP (mvp-focused)",
    );
    expect(decisionsSection).toContain(
      "**Delivery Scope:** Focused MVP (`mvp-focused`, source: `prompt`)",
    );

    // `state_and_persistence` is high + allow_creative_freedom=true -> NOT promoted to Hard Constraints
    expect(hardConstraintsSection).not.toContain("**State & Persistence Boundary (Locked from Prompt):**");
    expect(decisionsSection).toContain(
      "**State & Persistence Boundary:** Durable Persistence / Queue (`durable-storage`, source: `prompt`)",
    );
  });
});
