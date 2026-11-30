import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBundledDomainPacks } from "../src/core/router.js";
import {
  MAX_SIGNAL_FILE_BYTES,
  WORKSPACE_CACHE_TTL_MS,
  clearWorkspaceScanCache,
  isForbiddenFileName,
  scanWorkspace,
} from "../src/core/scanner.js";
import { DEFAULT_MAX_QUICK_QUESTIONS, runTriageEngine } from "../src/core/triage.js";

describe("Workspace Context Discovery (scanner.ts) and Triage Engine (triage.ts)", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    clearWorkspaceScanCache();
  });

  afterEach(async () => {
    clearWorkspaceScanCache();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("detects React, TypeScript, Tailwind CSS, shadcn/ui, Vite, Vitest, ESLint and skips UI stack/styling questions", async () => {
    const dir = await makeTempDir("hone-react-");
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({
        name: "analytics-ui",
        packageManager: "pnpm@10.0.0",
        dependencies: {
          react: "^19.0.0",
          "react-dom": "^19.0.0",
        },
        devDependencies: {
          typescript: "^5.8.0",
          tailwindcss: "^4.0.0",
          vite: "^6.0.0",
          vitest: "^3.0.0",
          eslint: "^9.0.0",
        },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(dir, "tsconfig.json"), "{}", "utf8");
    await fs.writeFile(path.join(dir, "components.json"), "{}", "utf8");
    await fs.mkdir(path.join(dir, "src"));

    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("scanned");
    expect(workspace.project_name).toBe("analytics-ui");
    expect(workspace.primary_language).toBe("TypeScript");
    expect(workspace.package_manager).toBe("pnpm");
    expect(workspace.frameworks).toContain("React");
    expect(workspace.ui_styling).toContain("Tailwind CSS");
    expect(workspace.ui_styling).toContain("shadcn/ui");
    expect(workspace.build_system).toBe("Vite");
    expect(workspace.test_runner).toBe("Vitest");
    expect(workspace.linters_formatters).toContain("ESLint");
    expect(workspace.top_level_dirs).toEqual(["src"]);

    const uiPack = getBundledDomainPacks().get("ui-ux-design");
    if (uiPack === undefined) {
      throw new Error("Expected ui-ux-design pack.");
    }

    const triage = runTriageEngine({
      slots: uiPack.slots,
      mode: "quick",
      prompt: "Build an analytics dashboard",
      detected_domain: uiPack.id,
      workspace,
    });

    const autoIds = triage.auto_resolved.map((item) => item.id);
    expect(autoIds).toContain("frontend_framework");
    expect(autoIds).toContain("ui_styling_system");
    expect(triage.auto_resolved.every((item) => item.stage === "workspace")).toBe(true);

    const openIds = triage.open_questions.map((question) => question.id);
    expect(openIds).toEqual(["information_density", "interaction_states", "responsive_target"]);
  });

  it("detects Python pyproject.toml with uv, FastAPI, Pydantic, Pytest, Ruff and delegates optional freedom slots", async () => {
    const dir = await makeTempDir("hone-python-");
    await fs.writeFile(
      path.join(dir, "pyproject.toml"),
      [
        "[project]",
        'name = "billing-webhooks"',
        'requires-python = ">=3.12"',
        'dependencies = ["fastapi>=0.115.0", "pydantic>=2.9.0"]',
        "",
        "[build-system]",
        'build-backend = "hatchling.build"',
        "",
        "[tool.uv]",
        "package = false",
        "",
        "[tool.pytest.ini_options]",
        'testpaths = ["tests"]',
        "",
        "[tool.ruff]",
        "line-length = 100",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(path.join(dir, "uv.lock"), "", "utf8");
    await fs.mkdir(path.join(dir, "app"));

    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("scanned");
    expect(workspace.project_name).toBe("billing-webhooks");
    expect(workspace.primary_language).toBe("Python");
    expect(workspace.runtime).toBe("Python (>=3.12)");
    expect(workspace.package_manager).toBe("uv");
    expect(workspace.build_system).toBe("Hatchling");
    expect(workspace.frameworks).toEqual(expect.arrayContaining(["FastAPI", "Pydantic"]));
    expect(workspace.test_runner).toBe("Pytest");
    expect(workspace.linters_formatters).toContain("Ruff");

    const codingPack = getBundledDomainPacks().get("coding-architecture");
    if (codingPack === undefined) {
      throw new Error("Expected coding-architecture pack.");
    }

    const triage = runTriageEngine({
      slots: codingPack.slots,
      mode: "deep",
      prompt: "Add webhook signature verification",
      detected_domain: codingPack.id,
      workspace,
    });

    const autoIds = triage.auto_resolved.map((item) => item.id);
    expect(autoIds).toContain("target_stack");
    expect(autoIds).toContain("test_toolchain");

    const openIds = triage.open_questions.map((question) => question.id);
    expect(openIds).not.toContain("internal_naming_layout");
    expect(
      triage.defaulted_slots.some(
        (slot) => slot.id === "internal_naming_layout" && slot.delegated_to_freedom,
      ),
    ).toBe(true);
  });

  it("detects C/C++ CMake projects with GoogleTest", async () => {
    const dir = await makeTempDir("hone-cmake-");
    await fs.writeFile(
      path.join(dir, "CMakeLists.txt"),
      [
        "cmake_minimum_required(VERSION 3.24)",
        "project(packet_router LANGUAGES C CXX)",
        "set(CMAKE_CXX_STANDARD 20)",
        "enable_testing()",
        "find_package(GTest REQUIRED)",
      ].join("\n"),
      "utf8",
    );
    await fs.mkdir(path.join(dir, "include"));
    await fs.mkdir(path.join(dir, "src"));

    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("scanned");
    expect(workspace.project_name).toBe("packet_router");
    expect(workspace.languages).toEqual(["C", "C++"]);
    expect(workspace.build_system).toBe("CMake");
    expect(workspace.test_runner).toBe("CTest / GoogleTest");
    expect(workspace.top_level_dirs).toEqual(["include", "src"]);

    const codingPack = getBundledDomainPacks().get("coding-architecture");
    if (codingPack === undefined) {
      throw new Error("Expected coding-architecture pack.");
    }

    const triage = runTriageEngine({
      slots: codingPack.slots,
      mode: "deep",
      prompt: "Implement ring buffer batching",
      detected_domain: codingPack.id,
      workspace,
    });
    expect(triage.auto_resolved.map((item) => item.id)).toEqual([
      "target_stack",
      "test_toolchain",
    ]);
  });

  it("discovers level-2 manifests in monorepos while ignoring depth-3 manifests", async () => {
    const dir = await makeTempDir("hone-mono-");
    await fs.mkdir(path.join(dir, "server", "sub", "nested"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "server", "package.json"),
      JSON.stringify({
        name: "api-server",
        dependencies: { fastify: "^5.0.0" },
        devDependencies: { typescript: "^5.8.0", vitest: "^3.0.0" },
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(dir, "server", "sub", "nested", "package.json"),
      JSON.stringify({
        name: "should-be-ignored",
        dependencies: { angular: "^19.0.0" },
      }),
      "utf8",
    );

    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("scanned");
    expect(workspace.scanned_manifests).toContain("server/package.json");
    expect(workspace.scanned_manifests.some((m) => m.includes("nested"))).toBe(false);
    expect(workspace.frameworks).toContain("Fastify");
    expect(workspace.frameworks).not.toContain("Angular");
    expect(workspace.subpackages).toHaveLength(1);
    expect(workspace.subpackages[0]?.relative_dir).toBe("server");
  });

  it("caches WorkspaceContext within TTL and refreshes on expiration or bypass", async () => {
    const dir = await makeTempDir("hone-cache-");
    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "v1-app", devDependencies: { vitest: "^3.0.0" } }),
      "utf8",
    );

    const first = await scanWorkspace(dir, { nowMs: 1_000 });
    expect(first.project_name).toBe("v1-app");

    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "v2-app", devDependencies: { vitest: "^3.0.0" } }),
      "utf8",
    );

    const cachedHit = await scanWorkspace(dir, { nowMs: 1_000 + WORKSPACE_CACHE_TTL_MS - 1 });
    expect(cachedHit.project_name).toBe("v1-app");

    const refreshed = await scanWorkspace(dir, { nowMs: 1_000 + WORKSPACE_CACHE_TTL_MS });
    expect(refreshed.project_name).toBe("v2-app");

    await fs.writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "v3-app", devDependencies: { vitest: "^3.0.0" } }),
      "utf8",
    );
    const bypassed = await scanWorkspace(dir, { bypassCache: true, nowMs: 2_000 });
    expect(bypassed.project_name).toBe("v3-app");
  });

  it("handles empty folders with Stage 1 prompt slot filling and quick question cap", async () => {
    const dir = await makeTempDir("hone-empty-");
    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("empty");
    expect(workspace.primary_language).toBeNull();

    const uiPack = getBundledDomainPacks().get("ui-ux-design");
    if (uiPack === undefined) {
      throw new Error("Expected ui-ux-design pack.");
    }

    const genericTriage = runTriageEngine({
      slots: uiPack.slots,
      mode: "quick",
      prompt: "Build a dashboard",
      detected_domain: uiPack.id,
      workspace,
    });
    expect(genericTriage.auto_resolved).toHaveLength(0);
    expect(genericTriage.open_questions.length).toBeLessThanOrEqual(DEFAULT_MAX_QUICK_QUESTIONS);
    expect(genericTriage.open_questions.map((q) => q.id)).toContain("frontend_framework");

    const specificTriage = runTriageEngine({
      slots: uiPack.slots,
      mode: "quick",
      prompt: "Build a React dashboard with Tailwind CSS",
      detected_domain: uiPack.id,
      workspace,
    });
    expect(specificTriage.auto_resolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "frontend_framework", stage: "prompt" }),
        expect.objectContaining({ id: "ui_styling_system", stage: "prompt" }),
      ]),
    );
  });

  it("enforces privacy allowlist, skips .env/secret/heavy dirs, caps file size, and rejects unsafe roots", async () => {
    expect(isForbiddenFileName(".env")).toBe(true);
    expect(isForbiddenFileName(".env.local")).toBe(true);
    expect(isForbiddenFileName("service-secret.json")).toBe(true);
    expect(isForbiddenFileName("id_rsa")).toBe(true);
    expect(isForbiddenFileName("package.json")).toBe(false);

    const dir = await makeTempDir("hone-sec-");
    await fs.writeFile(path.join(dir, ".env"), "API_SECRET=top-secret-token\n", "utf8");
    await fs.writeFile(path.join(dir, "id_rsa"), "PRIVATE KEY", "utf8");
    await fs.mkdir(path.join(dir, "node_modules", "evil"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "node_modules", "evil", "package.json"),
      JSON.stringify({ name: "evil", dependencies: { vue: "^3.0.0" } }),
      "utf8",
    );
    await fs.mkdir(path.join(dir, ".git"), { recursive: true });
    await fs.writeFile(path.join(dir, ".git", "config"), "[core]", "utf8");

    const oversized = JSON.stringify({
      name: "too-big",
      padding: "x".repeat(MAX_SIGNAL_FILE_BYTES + 1024),
    });
    await fs.writeFile(path.join(dir, "package.json"), oversized, "utf8");
    await fs.writeFile(path.join(dir, "tsconfig.json"), "{}", "utf8");

    const workspace = await scanWorkspace(dir);
    expect(workspace.status).toBe("scanned");
    expect(workspace.scanned_manifests).toEqual(["tsconfig.json"]);
    expect(workspace.frameworks).toEqual([]);
    expect(JSON.stringify(workspace)).not.toContain("top-secret-token");

    const fsRoot = path.parse(process.cwd()).root;
    const rootScan = await scanWorkspace(fsRoot);
    expect(rootScan.status).toBe("rejected_unsafe_root");
    expect(rootScan.rejection_reason).toBeTruthy();

    const missingScan = await scanWorkspace(path.join(dir, "does-not-exist"));
    expect(missingScan.status).toBe("not_found");
  });
});
