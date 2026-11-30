#!/usr/bin/env python3
"""Offline zero-API-key stdio MCP evaluation suite for Hone (`hone-mcp`)."""

from __future__ import annotations

import argparse
import json
import queue
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SERVER_ENTRY = REPO_ROOT / "server" / "dist" / "index.js"
DEFAULT_DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "prompts.json"

REQUIRED_SPEC_SECTIONS = (
    "# Hone Refined Specification",
    "## 1. Objective & Detected Context",
    "## 2. Hard Constraints",
    "## 3. Decisions & Accepted Trade-offs",
    "## 4. Intentional Freedom Spaces",
    "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
)

DEVOPS_LOCAL_PACK_YAML = "\n".join(
    [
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
    ]
)


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    category: str
    passed: bool
    routing_ok: bool
    budget_ok: bool
    context_ok: bool
    spec_ok: bool
    question_count: int
    latency_ms: float
    failures: list[str]


@dataclass(frozen=True)
class EvalSummary:
    total: int
    passed: int
    failed: int
    routing_accuracy: float
    question_budget_rate: float
    context_respect_rate: float
    spec_completeness_rate: float
    avg_latency_ms: float
    protocol_checks_passed: bool
    protocol_failures: list[str]
    results: list[CaseResult]


class StdioMcpClient:
    """Minimal JSON-RPC over stdio MCP client using Python stdlib only."""

    def __init__(
        self,
        command: list[str],
        cwd: Path,
        capabilities: dict[str, Any] | None = None,
        timeout_sec: float = 12.0,
    ) -> None:
        self._timeout = timeout_sec
        self._next_id = 1
        self._queue: queue.Queue[dict[str, Any] | BaseException | None] = queue.Queue()
        self._stderr_lines: list[str] = []
        self.elicitation_requests: list[dict[str, Any]] = []

        self._proc = subprocess.Popen(
            command,
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )

        self._stdout_thread = threading.Thread(target=self._read_stdout, daemon=True)
        self._stderr_thread = threading.Thread(target=self._read_stderr, daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()

        init_result = self.request(
            "initialize",
            {
                "protocolVersion": "2025-03-26",
                "capabilities": capabilities or {},
                "clientInfo": {"name": "hone-python-evals", "version": "0.1.0"},
            },
        )
        if "serverInfo" not in init_result:
            raise RuntimeError(f"Unexpected initialize result: {init_result}")

        self.notify("notifications/initialized", {})

    def _read_stdout(self) -> None:
        assert self._proc.stdout is not None
        try:
            for line in self._proc.stdout:
                stripped = line.strip()
                if not stripped:
                    continue
                try:
                    self._queue.put(json.loads(stripped))
                except json.JSONDecodeError as exc:
                    self._queue.put(RuntimeError(f"Non-JSON line on stdout: {stripped!r} ({exc})"))
                    return
        except BaseException as exc:  # noqa: BLE001
            self._queue.put(exc)
        finally:
            self._queue.put(None)

    def _read_stderr(self) -> None:
        assert self._proc.stderr is not None
        try:
            for line in self._proc.stderr:
                self._stderr_lines.append(line.rstrip("\r\n"))
        except BaseException:  # noqa: BLE001
            pass

    def _send(self, payload: dict[str, Any]) -> None:
        assert self._proc.stdin is not None
        self._proc.stdin.write(json.dumps(payload) + "\n")
        self._proc.stdin.flush()

    def notify(self, method: str, params: dict[str, Any] | None = None) -> None:
        payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            payload["params"] = params
        self._send(payload)

    def _handle_elicitation_create(self, msg_id: Any, params: dict[str, Any]) -> None:
        self.elicitation_requests.append(params)
        schema = params.get("requestedSchema", {})
        properties = schema.get("properties", {}) if isinstance(schema, dict) else {}
        accepted_content: dict[str, Any] = {}

        if isinstance(properties, dict):
            for key, prop in properties.items():
                if not isinstance(prop, dict):
                    continue
                if key == "custom_notes":
                    accepted_content[key] = "Verified via automated stdio eval"
                    continue
                if "default" in prop:
                    accepted_content[key] = prop["default"]
                elif isinstance(prop.get("oneOf"), list) and prop["oneOf"]:
                    first_choice = prop["oneOf"][0]
                    if isinstance(first_choice, dict) and "const" in first_choice:
                        accepted_content[key] = first_choice["const"]
                elif isinstance(prop.get("enum"), list) and prop["enum"]:
                    accepted_content[key] = prop["enum"][0]

        self._send(
            {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "action": "accept",
                    "content": accepted_content,
                },
            }
        )

    def request(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        req_id = self._next_id
        self._next_id += 1
        payload: dict[str, Any] = {"jsonrpc": "2.0", "id": req_id, "method": method}
        if params is not None:
            payload["params"] = params
        self._send(payload)

        deadline = time.monotonic() + self._timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                stderr_dump = "\n".join(self._stderr_lines[-10:])
                raise TimeoutError(f"Timed out waiting for '{method}' response. stderr:\n{stderr_dump}")

            item = self._queue.get(timeout=remaining)
            if item is None:
                stderr_dump = "\n".join(self._stderr_lines[-10:])
                raise EOFError(f"Server closed stdout while waiting for '{method}'. stderr:\n{stderr_dump}")
            if isinstance(item, BaseException):
                raise item

            if "method" in item and "id" in item:
                if item["method"] == "elicitation/create":
                    self._handle_elicitation_create(item["id"], item.get("params", {}))
                    continue
                self._send(
                    {
                        "jsonrpc": "2.0",
                        "id": item["id"],
                        "error": {"code": -32601, "message": f"Unsupported server request {item['method']}"},
                    }
                )
                continue

            if item.get("id") == req_id:
                if "error" in item:
                    raise RuntimeError(f"JSON-RPC error from '{method}': {item['error']}")
                result = item.get("result")
                if not isinstance(result, dict):
                    raise RuntimeError(f"Invalid result shape for '{method}': {item}")
                return result

    def close(self) -> None:
        try:
            if self._proc.stdin is not None and not self._proc.stdin.closed:
                self._proc.stdin.close()
        except OSError:
            pass
        try:
            self._proc.wait(timeout=2.5)
        except subprocess.TimeoutExpired:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=1.0)
        self._stdout_thread.join(timeout=1.0)
        self._stderr_thread.join(timeout=1.0)
        for stream in (self._proc.stdout, self._proc.stderr):
            try:
                if stream is not None and not stream.closed:
                    stream.close()
            except OSError:
                pass


def create_fixtures(base_dir: Path) -> dict[str, Path]:
    """Creates isolated sample workspaces covering supported stacks, monorepos, and local packs."""
    fixtures: dict[str, Path] = {}

    empty_dir = base_dir / "empty"
    empty_dir.mkdir(parents=True, exist_ok=True)
    fixtures["empty"] = empty_dir

    react_dir = base_dir / "react_tailwind_ts"
    react_dir.mkdir(parents=True, exist_ok=True)
    (react_dir / "package.json").write_text(
        json.dumps(
            {
                "name": "eval-web-app",
                "dependencies": {"react": "^19.0.0"},
                "devDependencies": {
                    "typescript": "^5.8.0",
                    "tailwindcss": "^4.0.0",
                    "vitest": "^3.0.0",
                },
            }
        ),
        encoding="utf-8",
    )
    (react_dir / "tsconfig.json").write_text("{}", encoding="utf-8")
    fixtures["react_tailwind_ts"] = react_dir

    python_dir = base_dir / "python_fastapi_pytest"
    python_dir.mkdir(parents=True, exist_ok=True)
    (python_dir / "pyproject.toml").write_text(
        "\n".join(
            [
                "[project]",
                'name = "eval-python-service"',
                'dependencies = ["fastapi>=0.115.0"]',
                "[tool.pytest.ini_options]",
                'testpaths = ["tests"]',
            ]
        ),
        encoding="utf-8",
    )
    fixtures["python_fastapi_pytest"] = python_dir

    mono_dir = base_dir / "monorepo_fullstack"
    (mono_dir / "frontend").mkdir(parents=True, exist_ok=True)
    (mono_dir / "backend").mkdir(parents=True, exist_ok=True)
    (mono_dir / "frontend" / "package.json").write_text(
        json.dumps(
            {
                "name": "mono-web",
                "dependencies": {"react": "^19.0.0"},
                "devDependencies": {
                    "typescript": "^5.8.0",
                    "tailwindcss": "^4.0.0",
                    "vitest": "^3.0.0",
                },
            }
        ),
        encoding="utf-8",
    )
    (mono_dir / "frontend" / "tsconfig.json").write_text("{}", encoding="utf-8")
    (mono_dir / "backend" / "pyproject.toml").write_text(
        "\n".join(
            [
                "[project]",
                'name = "mono-api"',
                'dependencies = ["fastapi>=0.115.0"]',
                "[tool.pytest.ini_options]",
                'testpaths = ["tests"]',
            ]
        ),
        encoding="utf-8",
    )
    fixtures["monorepo_fullstack"] = mono_dir

    local_pack_dir = base_dir / "custom_local_pack"
    (local_pack_dir / ".hone" / "packs").mkdir(parents=True, exist_ok=True)
    (local_pack_dir / ".hone" / "packs" / "devops-platform.yaml").write_text(
        DEVOPS_LOCAL_PACK_YAML,
        encoding="utf-8",
    )
    fixtures["custom_local_pack"] = local_pack_dir

    return fixtures


def validate_spec_markdown(
    spec_text: str,
    case: dict[str, Any],
) -> tuple[bool, bool, list[str]]:
    """Checks 5-section spec completeness, checklist presence, and expected domain tags."""
    failures: list[str] = []
    spec_ok = True
    routing_ok = True

    for heading in REQUIRED_SPEC_SECTIONS:
        if heading not in spec_text:
            spec_ok = False
            failures.append(f"Missing required heading: {heading}")

    if not re.search(r"^\s*[-*]\s+\[\s\]\s+", spec_text, flags=re.MULTILINE):
        spec_ok = False
        failures.append("Specification lacks any '- [ ]' checklist item")

    selected_line = ""
    for line in spec_text.splitlines():
        if line.startswith("- **Selected Domain Pack:**"):
            selected_line = line
            break

    if not selected_line:
        routing_ok = False
        failures.append("Missing Selected Domain Pack line in Section 1")
    else:
        expected_domains: list[str] = case.get("expected_domains") or (
            [case["expected_primary_domain"]] if case.get("expected_primary_domain") else []
        )
        for domain_id in expected_domains:
            if f"`{domain_id}`" not in selected_line:
                routing_ok = False
                failures.append(
                    f"Expected domain '{domain_id}' in Selected Domain Pack line, got: {selected_line}"
                )

        if case.get("expect_dual_pack") and "+" not in selected_line:
            routing_ok = False
            failures.append(f"Expected dual-pack '+' composition in line: {selected_line}")

    for snippet in case.get("expected_spec_substrings", []):
        if snippet not in spec_text:
            spec_ok = False
            failures.append(f"Missing expected spec substring: {snippet!r}")

    return routing_ok, spec_ok, failures


def evaluate_single_case(
    case: dict[str, Any],
    fixtures: dict[str, Path],
    fallback_client: StdioMcpClient,
    elicitation_client: StdioMcpClient,
) -> CaseResult:
    """Runs a single prompt evaluation case through the live MCP server."""
    start = time.perf_counter()
    failures: list[str] = []
    budget_ok = True
    context_ok = True
    routing_ok = True
    spec_ok = True
    question_count = 0

    workspace_path = str(fixtures[case["fixture"]])
    args: dict[str, Any] = {
        "prompt": case["prompt"],
        "mode": case["mode"],
        "workspace_path": workspace_path,
    }
    for optional_key in (
        "detected_domain",
        "secondary_domain",
        "already_specified_facts",
        "detected_constraints",
    ):
        if case.get(optional_key) is not None:
            args[optional_key] = case[optional_key]

    min_questions = int(case.get("min_questions", 0))
    max_questions = int(case["max_questions"])
    forbidden_ids = set(case.get("forbidden_question_ids", []))
    required_ids = set(case.get("required_question_ids", []))
    asked_ids: list[str] = []
    use_elicitation = case["interaction"] == "elicitation"
    client = elicitation_client if use_elicitation else fallback_client

    before_elicit_count = len(client.elicitation_requests)
    result = client.request("tools/call", {"name": "refine_prompt", "arguments": args})

    if result.get("isError"):
        latency_ms = (time.perf_counter() - start) * 1000.0
        return CaseResult(
            case_id=case["id"],
            category=case["category"],
            passed=False,
            routing_ok=False,
            budget_ok=False,
            context_ok=False,
            spec_ok=False,
            question_count=0,
            latency_ms=latency_ms,
            failures=[f"refine_prompt returned isError: {result}"],
        )

    content = result.get("content", [])
    first_text = content[0]["text"] if content else ""

    if use_elicitation:
        new_requests = client.elicitation_requests[before_elicit_count:]
        if case["mode"] != "auto" and max_questions > 0:
            if not new_requests:
                budget_ok = False
                failures.append("Expected live elicitation/create request, got none")
            else:
                schema = new_requests[0].get("requestedSchema", {})
                props = schema.get("properties", {}) if isinstance(schema, dict) else {}
                required = set(schema.get("required", [])) if isinstance(schema, dict) else set()

                if schema.get("type") != "object" or not isinstance(props, dict):
                    budget_ok = False
                    failures.append("Elicitation requestedSchema is not a flat object")
                if "custom_notes" in required:
                    budget_ok = False
                    failures.append("custom_notes must remain optional in requestedSchema")

                for prop_name, prop_def in props.items():
                    if isinstance(prop_def, dict) and prop_def.get("type") == "object":
                        budget_ok = False
                        failures.append(f"Nested object schema found in flat property '{prop_name}'")

                slot_keys = [k for k in props.keys() if k != "custom_notes"]
                asked_ids = slot_keys
                question_count = len(slot_keys)
                if question_count > max_questions:
                    budget_ok = False
                    failures.append(
                        f"Elicitation asked {question_count} questions > budget {max_questions}"
                    )

                leaked = sorted(forbidden_ids.intersection(slot_keys))
                if leaked:
                    context_ok = False
                    failures.append(f"Asked already-known workspace slots via elicitation: {leaked}")

        spec_text = first_text
    else:
        if first_text.lstrip().startswith("{"):
            payload = json.loads(first_text)
            if payload.get("status") != "needs_clarification":
                failures.append(f"Unexpected JSON payload status: {payload.get('status')}")
                budget_ok = False
            questions = payload.get("questions", [])
            question_count = len(questions)
            asked_ids = [str(q.get("id", "")) for q in questions]

            if question_count > max_questions:
                budget_ok = False
                failures.append(f"Fallback asked {question_count} questions > budget {max_questions}")

            answers: dict[str, str] = {}
            for q in questions:
                qid = q.get("id", "")
                qtext = q.get("question", "")
                options = q.get("options", [])
                default_val = q.get("default")
                if qid in forbidden_ids:
                    context_ok = False
                    failures.append(f"Asked already-known workspace slot '{qid}' in fallback")
                if len(qtext) > 180:
                    budget_ok = False
                    failures.append(f"Question '{qid}' exceeded 180 chars ({len(qtext)})")
                if not options or any(not opt.get("tradeoff_note") for opt in options):
                    spec_ok = False
                    failures.append(f"Question '{qid}' has missing option tradeoff_note")
                if not any(opt.get("value") == default_val for opt in options):
                    spec_ok = False
                    failures.append(f"Question '{qid}' default '{default_val}' not in options")
                answers[qid] = default_val or options[0]["value"]

            followup = client.request(
                "tools/call",
                {
                    "name": "refine_prompt",
                    "arguments": {
                        **args,
                        "answers": answers,
                        "custom_notes": "Evaluated via deterministic fallback loop",
                    },
                },
            )
            if followup.get("isError"):
                spec_ok = False
                failures.append(f"Second-turn refine_prompt failed: {followup}")
                spec_text = ""
            else:
                spec_text = followup["content"][0]["text"]
        else:
            spec_text = first_text

    if question_count < min_questions:
        budget_ok = False
        failures.append(
            f"Asked {question_count} questions < min_questions {min_questions}"
        )

    missing_required = sorted(required_ids.difference(asked_ids))
    if missing_required:
        context_ok = False
        failures.append(
            f"Expected open question slots were prematurely closed or omitted: {missing_required}"
        )

    r_ok, s_ok, spec_failures = validate_spec_markdown(spec_text, case)
    routing_ok = routing_ok and r_ok
    spec_ok = spec_ok and s_ok
    failures.extend(spec_failures)

    latency_ms = (time.perf_counter() - start) * 1000.0
    passed = routing_ok and budget_ok and context_ok and spec_ok and len(failures) == 0

    return CaseResult(
        case_id=case["id"],
        category=case["category"],
        passed=passed,
        routing_ok=routing_ok,
        budget_ok=budget_ok,
        context_ok=context_ok,
        spec_ok=spec_ok,
        question_count=question_count,
        latency_ms=latency_ms,
        failures=failures,
    )


def run_protocol_and_export_checks(
    client: StdioMcpClient,
    export_workspace: Path,
) -> tuple[bool, list[str]]:
    """Verifies tools/list, prompts/list, safe export_spec writes, and traversal guards."""
    failures: list[str] = []

    tools_res = client.request("tools/list", {})
    tool_names = sorted(t["name"] for t in tools_res.get("tools", []))
    if tool_names != ["export_spec", "ping", "refine_prompt", "verify_against_spec"]:
        failures.append(f"Unexpected registered tools: {tool_names}")

    prompts_res = client.request("prompts/list", {})
    prompt_names = sorted(p["name"] for p in prompts_res.get("prompts", []))
    if prompt_names != ["refine-auto", "refine-deep", "refine-quick", "verify-spec"]:
        failures.append(f"Unexpected registered prompts: {prompt_names}")

    valid_export = client.request(
        "tools/call",
        {
            "name": "export_spec",
            "arguments": {
                "specification_markdown": "# Evals Exported Spec\n\nVerified end-to-end.",
                "workspace_path": str(export_workspace),
                "output_path": "docs/SPEC.md",
                "overwrite": True,
            },
        },
    )
    if valid_export.get("isError"):
        failures.append(f"Valid export_spec call failed: {valid_export}")
    else:
        exported = json.loads(valid_export["content"][0]["text"])
        if exported.get("relative_path") != "docs/SPEC.md" or not exported.get("has_review_checklist"):
            failures.append(f"Unexpected export_spec payload: {exported}")
        written_path = export_workspace / "docs" / "SPEC.md"
        if not written_path.is_file() or "- [ ]" not in written_path.read_text(encoding="utf-8"):
            failures.append("Exported SPEC.md missing on disk or lacks '- [ ]' checklist")

    traversal_export = client.request(
        "tools/call",
        {
            "name": "export_spec",
            "arguments": {
                "specification_markdown": "# Unsafe",
                "workspace_path": str(export_workspace),
                "output_path": "../escape.md",
                "overwrite": True,
            },
        },
    )
    if not traversal_export.get("isError"):
        failures.append("export_spec failed to reject '../escape.md' path traversal")

    valid_verify = client.request(
        "tools/call",
        {
            "name": "verify_against_spec",
            "arguments": {
                "workspace_path": str(export_workspace),
                "spec_path": "docs/SPEC.md",
                "include_diff_excerpt": True,
            },
        },
    )
    if valid_verify.get("isError"):
        failures.append(f"Valid verify_against_spec call failed: {valid_verify}")
    else:
        verify_content = valid_verify.get("content", [])
        if len(verify_content) != 2:
            failures.append(f"Expected 2 content blocks from verify_against_spec, got {len(verify_content)}")
        else:
            audit_text = verify_content[0].get("text", "")
            directive_text = verify_content[1].get("text", "")
            if "# Hone Verification Audit Package" not in audit_text:
                failures.append("verify_against_spec output missing '# Hone Verification Audit Package'")
            if "HOST VERIFICATION DIRECTIVE" not in directive_text:
                failures.append("verify_against_spec output missing 'HOST VERIFICATION DIRECTIVE'")

    traversal_verify = client.request(
        "tools/call",
        {
            "name": "verify_against_spec",
            "arguments": {
                "workspace_path": str(export_workspace),
                "spec_path": "../SPEC.md",
            },
        },
    )
    if not traversal_verify.get("isError"):
        failures.append("verify_against_spec failed to reject '../SPEC.md' path traversal")

    flag_injection_verify = client.request(
        "tools/call",
        {
            "name": "verify_against_spec",
            "arguments": {
                "workspace_path": str(export_workspace),
                "spec_path": "docs/SPEC.md",
                "git_ref": "--cached",
            },
        },
    )
    if not flag_injection_verify.get("isError"):
        failures.append("verify_against_spec failed to reject '--cached' flag injection in git_ref")

    return len(failures) == 0, failures


def run_evaluation_suite(
    server_entry: Path = DEFAULT_SERVER_ENTRY,
    dataset_path: Path = DEFAULT_DATASET_PATH,
) -> EvalSummary:
    """Executes the full offline dataset + protocol verification suite over stdio MCP."""
    if not server_entry.is_file():
        raise FileNotFoundError(
            f"Built MCP server entry '{server_entry}' not found. Run 'npm --prefix server run build' first."
        )

    node_exe = shutil.which("node")
    if node_exe is None:
        raise RuntimeError("'node' executable not found on PATH.")

    cases = json.loads(dataset_path.read_text(encoding="utf-8"))
    if not isinstance(cases, list) or len(cases) == 0:
        raise ValueError(f"Dataset '{dataset_path}' must be a non-empty JSON array.")

    with tempfile.TemporaryDirectory(prefix="hone-py-evals-") as tmp_root:
        tmp_path = Path(tmp_root)
        fixtures = create_fixtures(tmp_path)
        export_dir = tmp_path / "export_workspace"
        export_dir.mkdir(parents=True, exist_ok=True)

        command = [node_exe, str(server_entry)]
        fallback_client = StdioMcpClient(command=command, cwd=REPO_ROOT / "server", capabilities={})
        elicitation_client = StdioMcpClient(
            command=command,
            cwd=REPO_ROOT / "server",
            capabilities={"elicitation": {"form": {}}},
        )

        try:
            proto_ok, proto_failures = run_protocol_and_export_checks(fallback_client, export_dir)
            results = [
                evaluate_single_case(case, fixtures, fallback_client, elicitation_client)
                for case in cases
            ]
        finally:
            fallback_client.close()
            elicitation_client.close()

    total = len(results)
    passed = sum(1 for item in results if item.passed)
    failed = total - passed
    routing_accuracy = (sum(1 for item in results if item.routing_ok) / total) * 100.0
    budget_rate = (sum(1 for item in results if item.budget_ok) / total) * 100.0
    context_rate = (sum(1 for item in results if item.context_ok) / total) * 100.0
    spec_rate = (sum(1 for item in results if item.spec_ok) / total) * 100.0
    avg_latency = sum(item.latency_ms for item in results) / total

    return EvalSummary(
        total=total,
        passed=passed,
        failed=failed,
        routing_accuracy=round(routing_accuracy, 2),
        question_budget_rate=round(budget_rate, 2),
        context_respect_rate=round(context_rate, 2),
        spec_completeness_rate=round(spec_rate, 2),
        avg_latency_ms=round(avg_latency, 2),
        protocol_checks_passed=proto_ok,
        protocol_failures=proto_failures,
        results=results,
    )


def print_human_summary(summary: EvalSummary) -> None:
    """Prints an ASCII-only scorecard for terminal inspection."""
    print(f"Hone Offline Stdio Evals: {summary.passed}/{summary.total} cases passed")
    print(f"  Routing Accuracy:      {summary.routing_accuracy:.2f}%")
    print(f"  Question Budget:       {summary.question_budget_rate:.2f}%")
    print(f"  Context Respect:       {summary.context_respect_rate:.2f}%")
    print(f"  Spec Completeness:     {summary.spec_completeness_rate:.2f}%")
    print(f"  Average Latency:       {summary.avg_latency_ms:.2f} ms")
    print(
        "  Protocol & Export:     "
        + ("PASS" if summary.protocol_checks_passed else f"FAIL ({summary.protocol_failures})")
    )
    print("")
    for item in summary.results:
        tag = "[PASS]" if item.passed else "[FAIL]"
        print(
            f"  {tag} {item.case_id:<42} ({item.category}, q={item.question_count}, {item.latency_ms:.1f}ms)"
        )
        for failure in item.failures:
            print(f"         - {failure}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Hone offline stdio MCP evaluations.")
    parser.add_argument("--json", action="store_true", help="Emit JSON scorecard output.")
    parser.add_argument(
        "--server-entry",
        type=Path,
        default=DEFAULT_SERVER_ENTRY,
        help="Path to compiled server dist/index.js.",
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET_PATH,
        help="Path to JSON prompt evaluation dataset.",
    )
    args = parser.parse_args(argv)

    summary = run_evaluation_suite(server_entry=args.server_entry, dataset_path=args.dataset)
    if args.json:
        print(json.dumps(asdict(summary), indent=2))
    else:
        print_human_summary(summary)

    return 0 if summary.failed == 0 and summary.protocol_checks_passed else 1


if __name__ == "__main__":
    sys.exit(main())
