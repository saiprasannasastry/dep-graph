import { describe, test, expect, beforeAll } from "bun:test";
import { readFile } from "fs/promises";
import {
  normalize,
  getRequiredInputs,
  getOutputParamNames,
  buildGraph,
  GENERIC_PARAMS,
  type Tool,
  type DepGraph,
} from "./graph-core";

/**
 * Exhaustive validation of every edge, every connected tool, and resolved
 * naming gaps in the dependency graph — after type-checking and entity-aware
 * alias matching fixes.
 *
 * Run: bun test src/graph-full-validation.test.ts
 */

let allTools: Tool[];
let graph: DepGraph;
let toolMap: Map<string, Tool>;

beforeAll(async () => {
  allTools = JSON.parse(await readFile("all_tools.json", "utf-8"));
  graph = buildGraph(allTools, GENERIC_PARAMS);
  toolMap = new Map(allTools.map((t) => [t.slug, t]));
});

const ALIAS_SUFFIXES: Record<string, string> = {
  "_id": "id",
  "_number": "number",
  "_name": "name",
  "_slug": "slug",
};

function isAliasEdge(edge: { sharedParam: string; source: string }): boolean {
  for (const [suffix, baseField] of Object.entries(ALIAS_SUFFIXES)) {
    if (
      edge.sharedParam.endsWith(suffix) &&
      edge.sharedParam.length > suffix.length
    ) {
      const source = toolMap.get(edge.source);
      if (!source) return false;
      const outputs = getOutputParamNames(source.outputParameters);
      return !outputs.has(edge.sharedParam) && outputs.has(baseField);
    }
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════════════
// 1. STRUCTURAL EDGE VALIDATION — every edge
// ═══════════════════════════════════════════════════════════════════════

describe("structural validation: all edges", () => {
  test("total edges is 15843", () => {
    expect(graph.edges.length).toBe(15843);
  });

  test("every edge source tool exists in raw data", () => {
    const missing = graph.edges.filter((e) => !toolMap.has(e.source));
    expect(missing).toEqual([]);
  });

  test("every edge target tool exists in raw data", () => {
    const missing = graph.edges.filter((e) => !toolMap.has(e.target));
    expect(missing).toEqual([]);
  });

  test("no self-referencing edges", () => {
    const selfRefs = graph.edges.filter((e) => e.source === e.target);
    expect(selfRefs).toEqual([]);
  });

  test("no edges use generic params as sharedParam", () => {
    const genericEdges = graph.edges.filter((e) =>
      GENERIC_PARAMS.has(e.sharedParam)
    );
    expect(genericEdges).toEqual([]);
  });

  test("no duplicate edges", () => {
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const e of graph.edges) {
      const key = `${e.source}->${e.target}:${e.sharedParam}`;
      if (seen.has(key)) dupes.push(key);
      seen.add(key);
    }
    expect(dupes).toEqual([]);
  });

  test("every edge target actually requires the shared param", () => {
    const failures: string[] = [];
    for (const edge of graph.edges) {
      const target = toolMap.get(edge.target)!;
      const reqInputs = getRequiredInputs(target.inputParameters).map(normalize);
      if (!reqInputs.includes(edge.sharedParam)) {
        failures.push(
          `${edge.target} does not require '${edge.sharedParam}'`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  test("every edge source outputs the shared param directly or via alias", () => {
    const failures: string[] = [];
    for (const edge of graph.edges) {
      const source = toolMap.get(edge.source)!;
      const outputs = getOutputParamNames(source.outputParameters);
      if (!outputs.has(edge.sharedParam) && !isAliasEdge(edge)) {
        failures.push(
          `${edge.source} does not output '${edge.sharedParam}' (direct or alias)`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  test("all connected nodes have at least one edge", () => {
    const edgeNodes = new Set<string>();
    for (const e of graph.edges) {
      edgeNodes.add(e.source);
      edgeNodes.add(e.target);
    }
    const disconnected = graph.nodes.filter((n) => !edgeNodes.has(n.id));
    expect(disconnected.map((n) => n.id)).toEqual([]);
  });

  test("stats match actual data", () => {
    expect(graph.stats.totalTools).toBe(allTools.length);
    expect(graph.stats.connectedTools).toBe(graph.nodes.length);
    expect(graph.stats.totalEdges).toBe(graph.edges.length);
    expect(graph.stats.googleSuperConnected).toBe(
      graph.nodes.filter((n) => n.toolkit === "googlesuper").length
    );
    expect(graph.stats.githubConnected).toBe(
      graph.nodes.filter((n) => n.toolkit === "github").length
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 2. TYPE COMPATIBILITY — type mismatches are now filtered out
// ═══════════════════════════════════════════════════════════════════════

describe("type compatibility: type mismatches are filtered", () => {
  function resolveOutputTypeByPath(schema: any, outputPath: string): string | null {
    let current = schema;
    for (const part of outputPath.replace(/\[\]/g, "").split(".")) {
      if (current?.properties?.[part]) current = current.properties[part];
      else if (current?.items?.properties?.[part])
        current = current.items.properties[part];
      else return null;
    }
    return current?.type || null;
  }

  function resolveInputType(tool: Tool, paramName: string): string | null {
    const reqInputs = getRequiredInputs(tool.inputParameters);
    const rawName =
      reqInputs.find((r) => normalize(r) === paramName) || paramName;
    return tool.inputParameters.properties?.[rawName]?.type || null;
  }

  test("no string<->integer type mismatches remain in edges", () => {
    let mismatches = 0;
    for (const edge of graph.edges) {
      const source = toolMap.get(edge.source)!;
      const target = toolMap.get(edge.target)!;
      const outType = resolveOutputTypeByPath(source.outputParameters, edge.sourceOutputPath);
      const inType = resolveInputType(target, edge.sharedParam);

      if (outType && inType) {
        const isRealMismatch =
          (outType === "string" && inType === "integer") ||
          (outType === "integer" && inType === "string");
        if (isRealMismatch) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });

  test("cross-toolkit thread_id type mismatches are eliminated", () => {
    const threadMismatches = graph.edges.filter((edge) => {
      if (edge.sharedParam !== "thread_id") return false;
      const source = toolMap.get(edge.source)!;
      const target = toolMap.get(edge.target)!;
      if (source.toolkit.slug !== "googlesuper" || target.toolkit.slug !== "github")
        return false;
      const outType = resolveOutputTypeByPath(source.outputParameters, edge.sourceOutputPath);
      const inType = resolveInputType(target, edge.sharedParam);
      return outType === "string" && inType === "integer";
    });
    expect(threadMismatches.length).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 3. TOOLKIT BREAKDOWN
// ═══════════════════════════════════════════════════════════════════════

describe("toolkit breakdown", () => {
  test("google super intra-toolkit edges", () => {
    const gsEdges = graph.edges.filter((e) => {
      const s = graph.nodes.find((n) => n.id === e.source);
      const t = graph.nodes.find((n) => n.id === e.target);
      return s?.toolkit === "googlesuper" && t?.toolkit === "googlesuper";
    });
    expect(gsEdges.length).toBe(6439);
  });

  test("github intra-toolkit edges", () => {
    const ghEdges = graph.edges.filter((e) => {
      const s = graph.nodes.find((n) => n.id === e.source);
      const t = graph.nodes.find((n) => n.id === e.target);
      return s?.toolkit === "github" && t?.toolkit === "github";
    });
    expect(ghEdges.length).toBe(8684);
  });

  test("cross-toolkit edges", () => {
    const crossEdges = graph.edges.filter((e) => {
      const s = graph.nodes.find((n) => n.id === e.source);
      const t = graph.nodes.find((n) => n.id === e.target);
      return s?.toolkit !== t?.toolkit;
    });
    expect(crossEdges.length).toBe(720);
  });

  test("344 google super tools are connected", () => {
    expect(graph.stats.googleSuperConnected).toBe(344);
  });

  test("722 github tools are connected", () => {
    expect(graph.stats.githubConnected).toBe(722);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 4. PER-PARAMETER EDGE COUNTS — top params
// ═══════════════════════════════════════════════════════════════════════

describe("per-parameter edge counts", () => {
  function edgesForParam(param: string) {
    return graph.edges.filter((e) => e.sharedParam === param).length;
  }

  test("file_id: 2193 edges", () => expect(edgesForParam("file_id")).toBe(2193));
  test("spreadsheet_id: 1558 edges", () => expect(edgesForParam("spreadsheet_id")).toBe(1558));
  test("repository_id: 1046 edges", () => expect(edgesForParam("repository_id")).toBe(1046));
  test("secret_name: 985 edges", () => expect(edgesForParam("secret_name")).toBe(985));
  test("document_id: 786 edges", () => expect(edgesForParam("document_id")).toBe(786));
  test("username: 773 edges", () => expect(edgesForParam("username")).toBe(773));
  test("comment_id: 720 edges", () => expect(edgesForParam("comment_id")).toBe(720));
  test("run_id: 598 edges", () => expect(edgesForParam("run_id")).toBe(598));
  test("team_slug: 499 edges", () => expect(edgesForParam("team_slug")).toBe(499));
  test("issue_number: 322 edges", () => expect(edgesForParam("issue_number")).toBe(322));
  test("package_type: 322 edges", () => expect(edgesForParam("package_type")).toBe(322));
  test("package_name: 304 edges", () => expect(edgesForParam("package_name")).toBe(304));
  test("calendar_id: 223 edges", () => expect(edgesForParam("calendar_id")).toBe(223));
  test("runner_id: 215 edges", () => expect(edgesForParam("runner_id")).toBe(215));
  test("pull_number: 194 edges", () => expect(edgesForParam("pull_number")).toBe(194));
  test("permission_id: 153 edges", () => expect(edgesForParam("permission_id")).toBe(153));
  test("branch: 151 edges", () => expect(edgesForParam("branch")).toBe(151));
  test("drive_id: 146 edges", () => expect(edgesForParam("drive_id")).toBe(146));
});

// ═══════════════════════════════════════════════════════════════════════
// 5. RESOLVED NAMING GAPS — entity-aware alias matching now creates edges
// ═══════════════════════════════════════════════════════════════════════

describe("resolved naming gaps: alias matching creates correct edges", () => {
  function verifyAliasEdge(
    inputParam: string,
    consumerSlug: string,
    producerSlug: string,
    aliasOutputField: string
  ) {
    const consumer = toolMap.get(consumerSlug);
    const producer = toolMap.get(producerSlug);
    expect(consumer).toBeDefined();
    expect(producer).toBeDefined();

    const reqInputs = getRequiredInputs(consumer!.inputParameters);
    expect(reqInputs.map(normalize)).toContain(normalize(inputParam));

    // Producer outputs the alias field (e.g., "id"), not the full name (e.g., "runner_id")
    const outputs = getOutputParamNames(producer!.outputParameters);
    expect(outputs.has(normalize(inputParam))).toBe(false);
    expect(outputs.has(aliasOutputField)).toBe(true);

    // Edge NOW exists via entity-aware alias matching
    const edges = graph.edges.filter(
      (e) =>
        e.source === producerSlug &&
        e.target === consumerSlug &&
        e.sharedParam === normalize(inputParam)
    );
    expect(edges.length).toBe(1);
  }

  // --- GitHub: runner_id ← id ---
  test("runner_id RESOLVED: DELETE runner ← LIST runners", () => {
    verifyAliasEdge(
      "runner_id",
      "GITHUB_DELETE_A_SELF_HOSTED_RUNNER_FROM_AN_ORGANIZATION",
      "GITHUB_LIST_SELF_HOSTED_RUNNERS_FOR_AN_ORGANIZATION",
      "id"
    );
  });

  test("runner_id RESOLVED: GET runner ← LIST runners", () => {
    verifyAliasEdge(
      "runner_id",
      "GITHUB_GET_A_SELF_HOSTED_RUNNER_FOR_AN_ORGANIZATION",
      "GITHUB_LIST_SELF_HOSTED_RUNNERS_FOR_AN_ORGANIZATION",
      "id"
    );
  });

  // --- GitHub: issue_number ← number ---
  test("issue_number RESOLVED: GET issue ← LIST issues", () => {
    verifyAliasEdge(
      "issue_number",
      "GITHUB_GET_AN_ISSUE",
      "GITHUB_LIST_REPOSITORY_ISSUES",
      "number"
    );
  });

  test("issue_number RESOLVED: ADD labels ← CREATE issue", () => {
    verifyAliasEdge(
      "issue_number",
      "GITHUB_ADD_LABELS_TO_AN_ISSUE",
      "GITHUB_CREATE_AN_ISSUE",
      "number"
    );
  });

  // --- GitHub: pull_number ← number ---
  test("pull_number RESOLVED: GET PR ← LIST PRs", () => {
    verifyAliasEdge(
      "pull_number",
      "GITHUB_GET_A_PULL_REQUEST",
      "GITHUB_LIST_PULL_REQUESTS",
      "number"
    );
  });

  test("pull_number RESOLVED: MERGE PR ← CREATE PR", () => {
    verifyAliasEdge(
      "pull_number",
      "GITHUB_MERGE_A_PULL_REQUEST",
      "GITHUB_CREATE_A_PULL_REQUEST",
      "number"
    );
  });

  // --- GitHub: comment_id ← id ---
  test("comment_id RESOLVED: GET comment ← LIST comments", () => {
    verifyAliasEdge(
      "comment_id",
      "GITHUB_GET_AN_ISSUE_COMMENT",
      "GITHUB_LIST_ISSUE_COMMENTS",
      "id"
    );
  });

  // --- GitHub: secret_name ← name ---
  test("secret_name RESOLVED: UPDATE secret ← GET secret", () => {
    verifyAliasEdge(
      "secret_name",
      "GITHUB_CREATE_OR_UPDATE_A_REPOSITORY_SECRET",
      "GITHUB_GET_A_REPOSITORY_SECRET",
      "name"
    );
  });

  // --- GitHub: environment_name ← name ---
  test("environment_name RESOLVED: CREATE env secret ← GET env", () => {
    verifyAliasEdge(
      "environment_name",
      "GITHUB_CREATE_OR_UPDATE_AN_ENVIRONMENT_SECRET",
      "GITHUB_GET_AN_ENVIRONMENT",
      "name"
    );
  });

  // --- GitHub: team_slug ← slug ---
  test("team_slug RESOLVED: ADD member ← CREATE team", () => {
    verifyAliasEdge(
      "team_slug",
      "GITHUB_ADD_OR_UPDATE_TEAM_MEMBERSHIP_FOR_USER",
      "GITHUB_CREATE_A_TEAM",
      "slug"
    );
  });

  // --- GitHub: gist_id ← id ---
  // CREATE_A_GIST outputs 'id' as integer (from history[].user.id)
  // but FORK_GIST requires gist_id as string — correctly rejected by type checker
  test("gist_id: FORK gist ← CREATE gist rejected by type checker (integer vs string)", () => {
    const edges = graph.edges.filter(
      (e) =>
        e.source === "GITHUB_CREATE_A_GIST" &&
        e.target === "GITHUB_FORK_GIST" &&
        e.sharedParam === "gist_id"
    );
    expect(edges.length).toBe(0);
  });

  // --- GitHub: run_id ← id ---
  test("run_id RESOLVED: CANCEL run ← GET run", () => {
    verifyAliasEdge(
      "run_id",
      "GITHUB_CANCEL_WORKFLOW_RUN",
      "GITHUB_GET_A_WORKFLOW_RUN",
      "id"
    );
  });

  // --- GitHub: hook_id ← id ---
  test("hook_id RESOLVED: DELETE webhook ← CREATE webhook", () => {
    verifyAliasEdge(
      "hook_id",
      "GITHUB_DELETE_A_REPOSITORY_WEBHOOK",
      "GITHUB_CREATE_A_REPOSITORY_WEBHOOK",
      "id"
    );
  });

  // --- GitHub: release_id ← id ---
  test("release_id RESOLVED: DELETE release ← CREATE release", () => {
    verifyAliasEdge(
      "release_id",
      "GITHUB_DELETE_A_RELEASE",
      "GITHUB_CREATE_A_RELEASE",
      "id"
    );
  });

  // --- GitHub: project_number ← number ---
  test("project_number RESOLVED: ADD item ← CREATE project", () => {
    verifyAliasEdge(
      "project_number",
      "GITHUB_ADD_ITEM_TO_USER_PROJECT",
      "GITHUB_CREATE_A_USER_PROJECT",
      "number"
    );
  });

  // --- GitHub: codespace_name ← name ---
  test("codespace_name RESOLVED: DELETE codespace ← CREATE codespace", () => {
    verifyAliasEdge(
      "codespace_name",
      "GITHUB_DELETE_CODESPACE",
      "GITHUB_CREATE_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
      "name"
    );
  });

  // --- GitHub: package_name ← name ---
  test("package_name RESOLVED: DELETE package ← GET package", () => {
    verifyAliasEdge(
      "package_name",
      "GITHUB_DELETE_PACKAGE",
      "GITHUB_GET_A_PACKAGE_FOR_THE_AUTHENTICATED_USER",
      "name"
    );
  });

  // --- Google Super: calendar_id ← id ---
  test("calendar_id RESOLVED: ACL list ← calendar list get", () => {
    verifyAliasEdge(
      "calendar_id",
      "GOOGLESUPER_ACL_LIST",
      "GOOGLESUPER_CALENDAR_LIST_GET",
      "id"
    );
  });

  // --- Google Super: event_id ← id ---
  test("event_id RESOLVED: DELETE event ← CREATE event", () => {
    verifyAliasEdge(
      "event_id",
      "GOOGLESUPER_DELETE_EVENT",
      "GOOGLESUPER_CREATE_EVENT",
      "id"
    );
  });

  // --- Google Super: draft_id ← id ---
  test("draft_id RESOLVED: SEND draft ← CREATE draft", () => {
    verifyAliasEdge(
      "draft_id",
      "GOOGLESUPER_SEND_DRAFT",
      "GOOGLESUPER_CREATE_EMAIL_DRAFT",
      "id"
    );
  });

  // --- Google Super: task_id ← id ---
  test("task_id RESOLVED: DELETE task ← GET task", () => {
    verifyAliasEdge(
      "task_id",
      "GOOGLESUPER_DELETE_TASK",
      "GOOGLESUPER_GET_TASK",
      "id"
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 6. VERIFIED CORRECT DEPENDENCY CHAINS
// ═══════════════════════════════════════════════════════════════════════

describe("verified correct chains: edges that are semantically right", () => {
  function hasEdge(source: string, target: string, param: string) {
    return graph.edges.some(
      (e) =>
        e.source === source && e.target === target && e.sharedParam === param
    );
  }

  test("FETCH_EMAILS → REPLY_TO_THREAD via thread_id", () => {
    expect(
      hasEdge(
        "GOOGLESUPER_FETCH_EMAILS",
        "GOOGLESUPER_REPLY_TO_THREAD",
        "thread_id"
      )
    ).toBe(true);
  });

  test("LIST_MESSAGES → REPLY_TO_THREAD via thread_id", () => {
    expect(
      hasEdge(
        "GOOGLESUPER_LIST_MESSAGES",
        "GOOGLESUPER_REPLY_TO_THREAD",
        "thread_id"
      )
    ).toBe(true);
  });

  test("FETCH_EMAILS → FETCH_BY_MSG_ID via message_id", () => {
    expect(
      hasEdge(
        "GOOGLESUPER_FETCH_EMAILS",
        "GOOGLESUPER_FETCH_MESSAGE_BY_MESSAGE_ID",
        "message_id"
      )
    ).toBe(true);
  });

  test("CREATE_SHEET1 → BATCH_GET via spreadsheet_id", () => {
    expect(
      hasEdge(
        "GOOGLESUPER_CREATE_GOOGLE_SHEET1",
        "GOOGLESUPER_BATCH_GET",
        "spreadsheet_id"
      )
    ).toBe(true);
  });

  test("CREATE_FILE → ADD_FILE_SHARING via file_id (alias match)", () => {
    expect(
      hasEdge(
        "GOOGLESUPER_CREATE_FILE",
        "GOOGLESUPER_ADD_FILE_SHARING_PREFERENCE",
        "file_id"
      )
    ).toBe(true);
  });

  test("GET_JOB → DELETE_RUNNER via runner_id", () => {
    expect(
      hasEdge(
        "GITHUB_GET_WORKFLOW_RUN_JOB",
        "GITHUB_DELETE_A_SELF_HOSTED_RUNNER_FROM_AN_ORGANIZATION",
        "runner_id"
      )
    ).toBe(true);
  });

  test("LIST_JOBS → DELETE_RUNNER via runner_id", () => {
    expect(
      hasEdge(
        "GITHUB_LIST_JOBS_FOR_A_WORKFLOW_RUN",
        "GITHUB_DELETE_A_SELF_HOSTED_RUNNER_FROM_AN_ORGANIZATION",
        "runner_id"
      )
    ).toBe(true);
  });

  test("LIST_RUNNERS → DELETE_RUNNER via runner_id (alias)", () => {
    expect(
      hasEdge(
        "GITHUB_LIST_SELF_HOSTED_RUNNERS_FOR_AN_ORGANIZATION",
        "GITHUB_DELETE_A_SELF_HOSTED_RUNNER_FROM_AN_ORGANIZATION",
        "runner_id"
      )
    ).toBe(true);
  });

  test("LIST_ISSUES → GET_ISSUE via issue_number (alias)", () => {
    expect(
      hasEdge(
        "GITHUB_LIST_REPOSITORY_ISSUES",
        "GITHUB_GET_AN_ISSUE",
        "issue_number"
      )
    ).toBe(true);
  });

  test("LIST_PRs → GET_PR via pull_number (alias)", () => {
    expect(
      hasEdge(
        "GITHUB_LIST_PULL_REQUESTS",
        "GITHUB_GET_A_PULL_REQUEST",
        "pull_number"
      )
    ).toBe(true);
  });
});
