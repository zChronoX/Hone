import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOTSTRAP_TRIAGE_SLOTS } from "../src/core/bootstrap-slots.js";
import {
  CUSTOM_NOTES_FIELD,
  buildElicitationFormSchema,
  supportsFormElicitation,
} from "../src/core/elicitation.js";
import { runTriageEngine } from "../src/core/triage.js";
import { createHoneServer } from "../src/server.js";

interface TextContentItem {
  type: string;
  text: string;
  annotations?: {
    audience?: string[];
    priority?: number;
  };
}

function extractText(content: unknown): string {
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("Expected non-empty content array.");
  }
  const first = content[0] as TextContentItem | undefined;
  if (first === undefined || first.type !== "text") {
    throw new Error("Expected text content block.");
  }
  return first.text;
}

function extractJson(content: unknown): Record<string, unknown> {
  return JSON.parse(extractText(content)) as Record<string, unknown>;
}

describe("Dual-Path Interaction Adapter (Elicitation + Fallback)", () => {
  const cleanups: (() => Promise<void>)[] = [];
  let emptyWorkspaceDir: string;

  beforeEach(async () => {
    emptyWorkspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "hone-elicit-empty-"));
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
    await fs.rm(emptyWorkspaceDir, { recursive: true, force: true });
  });

  async function connectPair(
    clientOptions: ConstructorParameters<typeof Client>[1],
  ): Promise<Client> {
    const server = createHoneServer();
    const client = new Client(
      { name: "hone-elicitation-test-client", version: "0.1.0" },
      clientOptions,
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    return client;
  }

  it("correctly evaluates form-mode elicitation capability shapes", () => {
    expect(supportsFormElicitation(undefined)).toBe(false);
    expect(supportsFormElicitation({})).toBe(false);
    expect(supportsFormElicitation({ elicitation: { url: {} } })).toBe(false);
    expect(supportsFormElicitation({ elicitation: {} })).toBe(true);
    expect(supportsFormElicitation({ elicitation: { form: {} } })).toBe(true);
    expect(supportsFormElicitation({ elicitation: { form: {}, url: {} } })).toBe(true);
  });

  it("builds flat SEP-1330 requestedSchema with optional custom_notes excluded from required", () => {
    const triage = runTriageEngine({
      slots: BOOTSTRAP_TRIAGE_SLOTS,
      mode: "quick",
      prompt: "Build an internal service",
      workspace: {
        resolved_path: emptyWorkspaceDir,
        resolution_source: "explicit_arg",
        status: "empty",
        rejection_reason: null,
        project_name: null,
        languages: [],
        primary_language: null,
        runtime: null,
        package_manager: null,
        frameworks: [],
        ui_styling: [],
        test_runner: null,
        build_system: null,
        linters_formatters: [],
        top_level_dirs: [],
        scanned_manifests: [],
        summary_facts: [],
      },
    });
    const schema = buildElicitationFormSchema(triage.open_questions);

    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties)).toEqual([
      "target_stack",
      "delivery_scope",
      "architecture_posture",
      "verification_depth",
      CUSTOM_NOTES_FIELD,
    ]);
    expect(schema.required).toEqual([
      "target_stack",
      "delivery_scope",
      "architecture_posture",
      "verification_depth",
    ]);
    expect(schema.required).not.toContain(CUSTOM_NOTES_FIELD);

    const deliveryProp = schema.properties["delivery_scope"];
    expect(deliveryProp).toBeDefined();
    if (deliveryProp !== undefined && "oneOf" in deliveryProp) {
      expect(deliveryProp.oneOf.length).toBe(3);
      expect(deliveryProp.oneOf[0]?.const).toBe("production-complete");
      expect(deliveryProp.oneOf[0]?.title).toContain("Production-Complete");
      expect(deliveryProp.oneOf[0]?.title).toContain("-");
    } else {
      throw new Error("Expected TitledSingleSelectEnumSchema with oneOf.");
    }
  });

  it("never triggers elicitation in auto mode even when client supports forms", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });
    const elicitSpy = vi.fn(async () => ({
      action: "accept" as const,
      content: {},
    }));
    client.setRequestHandler("elicitation/create", elicitSpy);

    const result = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Add rate limiting middleware",
        mode: "auto",
        workspace_path: emptyWorkspaceDir,
      },
    });

    expect(elicitSpy).not.toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(extractText(result.content)).toContain("`auto_mode`");
  });

  it("completes Path A native elicitation in quick and deep modes with custom_notes", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });

    const capturedModes: unknown[] = [];
    const capturedPropertyCounts: number[] = [];

    client.setRequestHandler("elicitation/create", async (request) => {
      capturedModes.push(request.params.mode);
      if (request.params.mode !== "url") {
        capturedPropertyCounts.push(Object.keys(request.params.requestedSchema.properties).length);
      }

      return {
        action: "accept",
        content: {
          target_stack: "typescript-node",
          delivery_scope: "production-complete",
          architecture_posture: "extensible-plugin",
          verification_depth: "unit-and-integration",
          test_toolchain: "existing-workspace-runner",
          error_boundary_policy: "fail-loud-typed",
          custom_notes: "Must support keyboard navigation",
        },
      };
    });

    const quickResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a SaaS billing dashboard",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
        already_specified_facts: ["Multi-tenant SaaS"],
        detected_constraints: ["Zero downtime migration"],
      },
    });
    expect(quickResult.isError).toBeFalsy();
    const quickMarkdown = extractText(quickResult.content);
    expect(quickMarkdown).toContain("Production-Complete");
    expect(quickMarkdown).toContain("Extensible / Plugin-Ready");
    expect(quickMarkdown).toContain("Must support keyboard navigation");
    expect(quickMarkdown).toContain("Multi-tenant SaaS");
    expect(quickMarkdown).toContain("Zero downtime migration");

    const deepResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Design multi-region event pipeline",
        mode: "deep",
        workspace_path: emptyWorkspaceDir,
      },
    });
    expect(deepResult.isError).toBeFalsy();
    const deepMarkdown = extractText(deepResult.content);
    expect(deepMarkdown).toContain("Fail Loudly with Typed Errors");

    expect(capturedModes).toEqual(["form", "form"]);
    expect(capturedPropertyCounts).toEqual([5, 7]);
  });

  it("transitions to needs_clarification fallback when elicitation is declined or cancelled", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });

    client.setRequestHandler("elicitation/create", async () => ({
      action: "decline",
    }));

    const declinedResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build an admin panel",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
      },
    });
    expect(declinedResult.isError).toBeFalsy();
    const declinedJson = extractJson(declinedResult.content);
    expect(declinedJson["status"]).toBe("needs_clarification");
    expect(declinedJson["reason"]).toBe("elicitation_declined");
    expect(Array.isArray(declinedJson["questions"])).toBe(true);

    client.setRequestHandler("elicitation/create", async () => ({
      action: "cancel",
    }));

    const cancelledResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build an admin panel",
        mode: "deep",
        workspace_path: emptyWorkspaceDir,
      },
    });
    expect(cancelledResult.isError).toBeFalsy();
    const cancelledJson = extractJson(cancelledResult.content);
    expect(cancelledJson["status"]).toBe("needs_clarification");
    expect(cancelledJson["reason"]).toBe("elicitation_cancelled");
    expect(cancelledJson["mode"]).toBe("deep");
    expect((cancelledJson["questions"] as unknown[]).length).toBe(6);
  });

  it("executes Path B conversational fallback when client lacks form elicitation", async () => {
    const client = await connectPair({ capabilities: {} });

    const turn1 = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a notification service",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
      },
    });
    expect(turn1.isError).toBeFalsy();
    const turn1Json = extractJson(turn1.content);
    expect(turn1Json["status"]).toBe("needs_clarification");
    expect(turn1Json["reason"]).toBe("elicitation_unsupported");
    expect((turn1Json["questions"] as unknown[]).length).toBe(4);

    const turn2 = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a notification service",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
        answers: {
          delivery_scope: "prototype-spike",
        },
        custom_notes: "Keep dependencies minimal",
      },
    });
    expect(turn2.isError).toBeFalsy();
    const turn2Markdown = extractText(turn2.content);
    expect(turn2Markdown).toContain("`fallback_answers`");
    expect(turn2Markdown).toContain("Prototype / Spike");
    expect(turn2Markdown).toContain("Keep dependencies minimal");
    expect(turn2Markdown).toContain("## 4. Intentional Freedom Spaces");

    const blocks = turn2.content as TextContentItem[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.annotations?.audience).toEqual(["user", "assistant"]);
    expect(blocks[1]?.annotations?.audience).toEqual(["assistant"]);
    expect(blocks[1]?.text).toContain("HOST PRESENTATION DIRECTIVE");
  });

  it("treats URL-only elicitation clients as form-unsupported and enforces anti-loop guard", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { url: {} } },
    });

    const firstTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
      },
    });
    expect(extractJson(firstTurn.content)["reason"]).toBe("elicitation_unsupported");

    const emptyAnswersTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "quick",
        workspace_path: emptyWorkspaceDir,
        answers: {},
      },
    });
    expect(emptyAnswersTurn.isError).toBeFalsy();
    expect(extractText(emptyAnswersTurn.content)).toContain("`fallback_answers`");

    const skipQuestionsTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "deep",
        workspace_path: emptyWorkspaceDir,
        skip_questions: true,
      },
    });
    expect(skipQuestionsTurn.isError).toBeFalsy();
    expect(extractText(skipQuestionsTurn.content)).toContain("`skip_questions`");
  });
});
