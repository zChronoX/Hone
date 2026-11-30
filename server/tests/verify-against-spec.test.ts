import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearWorkspaceScanCache } from "../src/core/scanner.js";
import { createHoneServer } from "../src/server.js";
import {
  MAX_DIFF_EXCERPT_BYTES,
  parseSpecMarkdown,
  verifyAgainstSpec,
} from "../src/tools/verify-against-spec.js";

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    },
  );
}

describe("Tool: verify_against_spec", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    clearWorkspaceScanCache();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("parses checklist items and ## 2. Hard Constraints while ignoring fenced code blocks", () => {
    const markdown = [
      "# Hone Refined Specification",
      "",
      "## 1. Objective & Detected Context",
      "- **Raw Prompt:** Add audit verification",
      "",
      "## 2. Hard Constraints",
      "- Write logs exclusively to stderr",
      "- Never shell-interpolate user inputs",
      "",
      "```markdown",
      "## 2. Hard Constraints",
      "- [ ] Fake fenced checklist item",
      "```",
      "",
      "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
      "- **Acceptance & Review Checklist:**",
      "  - [x] Input schema validated with Zod",
      "  - [ ] Exclude lockfiles and secrets from diff",
      "  * [X] Automated tests pass",
    ].join("\n");

    const parsed = parseSpecMarkdown(markdown);
    expect(parsed.hard_constraints).toEqual([
      "Write logs exclusively to stderr",
      "Never shell-interpolate user inputs",
    ]);
    expect(parsed.checklist).toEqual([
      { index: 1, checked: true, text: "Input schema validated with Zod" },
      { index: 2, checked: false, text: "Exclude lockfiles and secrets from diff" },
      { index: 3, checked: true, text: "Automated tests pass" },
    ]);
  });

  it("collects Git evidence in a real repo while excluding secrets, lockfiles, and binaries", async () => {
    const repoDir = await makeTempDir("hone-verify-git-");
    runGit(repoDir, ["init"]);

    await fs.writeFile(
      path.join(repoDir, "package.json"),
      JSON.stringify({ name: "verify-sample", version: "1.0.0" }, null, 2),
      "utf8",
    );
    await fs.mkdir(path.join(repoDir, "src"), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, "src", "app.ts"),
      "export function greet(): string {\n  return 'hello';\n}\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "SPEC.md"),
      [
        "# Hone Refined Specification",
        "",
        "## 2. Hard Constraints",
        "- Keep greeting deterministic",
        "",
        "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
        "- [ ] Update greet return value",
        "- [ ] Add helper module",
      ].join("\n"),
      "utf8",
    );
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "Initial baseline"]);

    // Modify tracked source + add untracked source + add secret, lockfiles, and binary files.
    await fs.writeFile(
      path.join(repoDir, "src", "app.ts"),
      "export function greet(name = 'world'): string {\n  return `hello ${name}`;\n}\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "src", "helper.ts"),
      "export const HELPER_VERSION = 1;\n",
      "utf8",
    );
    await fs.writeFile(path.join(repoDir, ".env"), "API_TOKEN=TOP_SECRET_VALUE_999\n", "utf8");
    await fs.writeFile(path.join(repoDir, "package-lock.json"), '{"lockfileVersion": 3}\n', "utf8");
    await fs.writeFile(path.join(repoDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    await fs.writeFile(path.join(repoDir, "yarn.lock"), "# yarn lockfile v1\n", "utf8");
    await fs.writeFile(path.join(repoDir, "uv.lock"), "version = 1\n", "utf8");
    await fs.writeFile(
      path.join(repoDir, "logo.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
    );

    const server = createHoneServer();
    const client = new Client({ name: "hone-verify-test", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const toolRes = await client.callTool({
        name: "verify_against_spec",
        arguments: {
          workspace_path: repoDir,
          spec_path: "SPEC.md",
          git_ref: "HEAD",
          include_diff_excerpt: true,
        },
      });

      expect(toolRes.isError).toBeFalsy();
      const blocks = toolRes.content as {
        type: string;
        text: string;
        annotations?: { audience?: string[] };
      }[];
      expect(blocks).toHaveLength(2);
      expect(blocks[0]?.annotations?.audience).toEqual(["user", "assistant"]);
      expect(blocks[1]?.annotations?.audience).toEqual(["assistant"]);
      expect(blocks[1]?.text).toContain("HOST VERIFICATION DIRECTIVE");
      expect(blocks[1]?.text).toContain("PASS");
      expect(blocks[1]?.text).toContain("FAIL");
      expect(blocks[1]?.text).toContain("UNVERIFIED");

      const report = blocks[0]?.text ?? "";
      expect(report).toContain("# Hone Verification Audit Package");
      expect(report).toContain("Keep greeting deterministic");
      expect(report).toContain("1. [ ] Update greet return value");
      expect(report).toContain("2. [ ] Add helper module");
      expect(report).toContain("src/app.ts");
      expect(report).toContain("src/helper.ts");
      expect(report).toContain("HELPER_VERSION = 1");
      expect(report).toContain("Excluded Sensitive/Lockfile/Binary Paths:** 6");

      // Secret values, lockfile names/contents, and binary files must never appear.
      expect(report).not.toContain("TOP_SECRET_VALUE_999");
      expect(report).not.toContain(".env");
      expect(report).not.toContain("package-lock.json");
      expect(report).not.toContain("pnpm-lock.yaml");
      expect(report).not.toContain("yarn.lock");
      expect(report).not.toContain("uv.lock");
      expect(report).not.toContain("logo.png");

      // Also verify include_diff_excerpt: false omits Section 4.
      const noDiffRes = await verifyAgainstSpec({
        workspace_path: repoDir,
        spec_path: "SPEC.md",
        git_ref: "HEAD",
        include_diff_excerpt: false,
      });
      expect(noDiffRes.evidence.diff_excerpt).toBeNull();
      expect(noDiffRes.audit_markdown).not.toContain("## 4. Implementation Diff Excerpt");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("caps diff excerpt cleanly at MAX_DIFF_EXCERPT_BYTES", async () => {
    const repoDir = await makeTempDir("hone-verify-diffcap-");
    runGit(repoDir, ["init"]);
    await fs.writeFile(path.join(repoDir, "SPEC.md"), "- [ ] Handle large diff\n", "utf8");
    await fs.writeFile(path.join(repoDir, "big.ts"), "export const x = 0;\n", "utf8");
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "Baseline"]);

    const largeLines = Array.from({ length: 1200 }, (_, i) => `export const item_${i} = "${"a".repeat(30)}";`).join("\n");
    await fs.writeFile(path.join(repoDir, "big.ts"), `${largeLines}\n`, "utf8");

    const res = await verifyAgainstSpec({
      workspace_path: repoDir,
      spec_path: "SPEC.md",
      include_diff_excerpt: true,
    });
    expect(res.evidence.diff_excerpt).not.toBeNull();
    const excerptBytes = Buffer.byteLength(res.evidence.diff_excerpt ?? "", "utf8");
    expect(excerptBytes).toBeLessThanOrEqual(MAX_DIFF_EXCERPT_BYTES);
    expect(res.evidence.diff_excerpt).toContain("diff truncated at 24 KB safety cap");
  });

  it("degrades cleanly when workspace is not a Git repository", async () => {
    const plainDir = await makeTempDir("hone-verify-nogit-");
    await fs.writeFile(
      path.join(plainDir, "SPEC.md"),
      [
        "# Plain Spec",
        "",
        "## 2. Hard Constraints",
        "- Standalone mode must not fail without Git",
        "",
        "## Verification Checklist",
        "- [ ] Verify non-Git fallback",
      ].join("\n"),
      "utf8",
    );

    const result = await verifyAgainstSpec({
      workspace_path: plainDir,
      spec_path: "SPEC.md",
      include_diff_excerpt: true,
    });

    expect(result.evidence.git_available).toBe(false);
    expect(result.audit_markdown).toContain("Git Available:** `false`");
    expect(result.audit_markdown).toContain("Standalone mode must not fail without Git");
    expect(result.audit_markdown).toContain("1. [ ] Verify non-Git fallback");
  });

  it("blocks traversal, flag injection on git_ref, unsafe roots, and symlink escapes", async () => {
    const workspaceDir = await makeTempDir("hone-verify-guard-");
    const outsideDir = await makeTempDir("hone-verify-outside-");
    const outsideSpec = path.join(outsideDir, "outside.md");
    await fs.writeFile(outsideSpec, "- [ ] Outside secret spec\n", "utf8");
    await fs.writeFile(path.join(workspaceDir, "SPEC.md"), "- [ ] Valid spec\n", "utf8");

    const server = createHoneServer();
    const client = new Client({ name: "hone-verify-guard", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const invalidSpecPaths = [
        "../outside.md",
        path.join(workspaceDir, "SPEC.md"),
        "notes.txt",
        ".env.md",
        ".git/SPEC.md",
        "node_modules/SPEC.md",
      ];

      for (const specPath of invalidSpecPaths) {
        const res = await client.callTool({
          name: "verify_against_spec",
          arguments: {
            workspace_path: workspaceDir,
            spec_path: specPath,
          },
        });
        expect(res.isError).toBe(true);
      }

      const badGitRefs = ["--cached", "--output=/tmp/x", "-p", "HEAD; rm -rf /", "HEAD$(whoami)"];
      for (const badRef of badGitRefs) {
        const res = await client.callTool({
          name: "verify_against_spec",
          arguments: {
            workspace_path: workspaceDir,
            spec_path: "SPEC.md",
            git_ref: badRef,
          },
        });
        expect(res.isError).toBe(true);
      }

      const unsafeRootRes = await client.callTool({
        name: "verify_against_spec",
        arguments: {
          workspace_path: os.homedir(),
          spec_path: "SPEC.md",
        },
      });
      expect(unsafeRootRes.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }

    // Directory junction / symlink escape check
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
        verifyAgainstSpec({
          workspace_path: workspaceDir,
          spec_path: "linked-dir/outside.md",
          include_diff_excerpt: true,
        }),
      ).rejects.toThrow(/symlink/i);
    }

    // File symlink target check (with lstat spy fallback for unprivileged Windows accounts)
    const symlinkTarget = path.join(workspaceDir, "linked-spec.md");
    let createdFileSymlink = false;
    try {
      await fs.symlink(outsideSpec, symlinkTarget, "file");
      createdFileSymlink = true;
    } catch {
      // Unprivileged Windows accounts without Developer Mode throw EPERM for file symlinks.
    }

    if (createdFileSymlink) {
      await expect(
        verifyAgainstSpec({
          workspace_path: workspaceDir,
          spec_path: "linked-spec.md",
          include_diff_excerpt: true,
        }),
      ).rejects.toThrow(/symbolic link|symlink/i);
    } else {
      await fs.writeFile(symlinkTarget, "- [ ] Placeholder\n", "utf8");
      const realLstat = fs.lstat.bind(fs);
      vi.spyOn(fs, "lstat").mockImplementation(async (target) => {
        if (path.resolve(String(target)) === path.resolve(symlinkTarget)) {
          return {
            isSymbolicLink: () => true,
            isFile: () => false,
            size: 0,
          } as Awaited<ReturnType<typeof fs.lstat>>;
        }
        return realLstat(target);
      });

      await expect(
        verifyAgainstSpec({
          workspace_path: workspaceDir,
          spec_path: "linked-spec.md",
          include_diff_excerpt: true,
        }),
      ).rejects.toThrow(/symbolic link/i);
    }
  });
});
