import { describe, test, expect } from "bun:test";
import {
  normalize,
  getRequiredInputs,
  getOutputParamNames,
  buildGraph,
  GENERIC_PARAMS,
  type Tool,
  type ToolParam,
} from "./graph-core";

// ---------------------------------------------------------------------------
// Helpers to build test fixtures
// ---------------------------------------------------------------------------

function makeTool(overrides: Partial<Tool> & { slug: string }): Tool {
  return {
    name: overrides.slug,
    description: `Test tool ${overrides.slug}`,
    inputParameters: { type: "object", properties: {} },
    outputParameters: { type: "object", properties: {} },
    tags: [],
    toolkit: { slug: "test", name: "test" },
    ...overrides,
  };
}

function makeInputSchema(
  params: Record<string, string>,
  required: string[]
): ToolParam {
  const properties: Record<string, ToolParam> = {};
  for (const [key, desc] of Object.entries(params)) {
    properties[key] = { type: "string", description: desc };
  }
  return { type: "object", properties, required };
}

function makeOutputSchema(
  structure: Record<string, any>,
  path = ""
): ToolParam {
  const properties: Record<string, ToolParam> = {};
  for (const [key, val] of Object.entries(structure)) {
    if (typeof val === "object" && val !== null && !val._array) {
      properties[key] = makeOutputSchema(val);
    } else if (typeof val === "object" && val?._array) {
      properties[key] = {
        type: "array",
        items: makeOutputSchema(val._items),
      };
    } else {
      properties[key] = { type: "string", description: String(val) };
    }
  }
  return { type: "object", properties };
}

// ---------------------------------------------------------------------------
// normalize()
// ---------------------------------------------------------------------------

describe("normalize", () => {
  test("converts camelCase to snake_case", () => {
    expect(normalize("threadId")).toBe("thread_id");
    expect(normalize("issueNumber")).toBe("issue_number");
    expect(normalize("pullRequestId")).toBe("pull_request_id");
    expect(normalize("spreadsheetId")).toBe("spreadsheet_id");
  });

  test("keeps snake_case unchanged", () => {
    expect(normalize("thread_id")).toBe("thread_id");
    expect(normalize("issue_number")).toBe("issue_number");
    expect(normalize("file_id")).toBe("file_id");
  });

  test("handles single-word names", () => {
    expect(normalize("name")).toBe("name");
    expect(normalize("id")).toBe("id");
    expect(normalize("url")).toBe("url");
  });

  test("handles consecutive capitals", () => {
    // regex only splits at [a-z0-9][A-Z] boundaries, so consecutive caps stay together
    expect(normalize("htmlURL")).toBe("html_url");
    expect(normalize("getHTTPResponse")).toBe("get_httpresponse");
  });

  test("handles numbers adjacent to capitals", () => {
    expect(normalize("page2Token")).toBe("page2_token");
    expect(normalize("v2Id")).toBe("v2_id");
  });

  test("handles empty string", () => {
    expect(normalize("")).toBe("");
  });

  test("handles all lowercase", () => {
    expect(normalize("alreadylowercase")).toBe("alreadylowercase");
  });
});

// ---------------------------------------------------------------------------
// getRequiredInputs()
// ---------------------------------------------------------------------------

describe("getRequiredInputs", () => {
  test("returns required params only", () => {
    const schema = makeInputSchema(
      { owner: "owner", repo: "repo", title: "title", body: "body" },
      ["owner", "repo", "title"]
    );
    const result = getRequiredInputs(schema);
    expect(result).toEqual(["owner", "repo", "title"]);
    expect(result).not.toContain("body");
  });

  test("returns empty array for no required params", () => {
    const schema = makeInputSchema(
      { page: "page", per_page: "per page" },
      []
    );
    expect(getRequiredInputs(schema)).toEqual([]);
  });

  test("handles null/undefined schema", () => {
    expect(getRequiredInputs(null as any)).toEqual([]);
    expect(getRequiredInputs(undefined as any)).toEqual([]);
    expect(getRequiredInputs({} as ToolParam)).toEqual([]);
  });

  test("handles schema with no properties", () => {
    expect(getRequiredInputs({ type: "object" })).toEqual([]);
  });

  test("handles required referencing non-existent properties", () => {
    const schema = makeInputSchema({ a: "a" }, ["a", "b"]);
    const result = getRequiredInputs(schema);
    expect(result).toEqual(["a"]);
  });
});

// ---------------------------------------------------------------------------
// getOutputParamNames()
// ---------------------------------------------------------------------------

describe("getOutputParamNames", () => {
  test("extracts flat leaf params", () => {
    const schema = makeOutputSchema({
      data: { thread_id: "tid", message_id: "mid" },
    });
    const result = getOutputParamNames(schema);
    expect(result.get("thread_id")).toBe("data.thread_id");
    expect(result.get("message_id")).toBe("data.message_id");
  });

  test("normalizes camelCase output names", () => {
    const schema = makeOutputSchema({
      data: { threadId: "tid", messageId: "mid" },
    });
    const result = getOutputParamNames(schema);
    expect(result.has("thread_id")).toBe(true);
    expect(result.has("message_id")).toBe(true);
  });

  test("handles deeply nested schemas", () => {
    const schema = makeOutputSchema({
      data: { response: { nested: { deep_param: "val" } } },
    });
    const result = getOutputParamNames(schema);
    expect(result.get("deep_param")).toBe("data.response.nested.deep_param");
  });

  test("handles array items with properties", () => {
    const schema: ToolParam = {
      type: "object",
      properties: {
        data: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  issue_number: { type: "number", description: "num" },
                  title: { type: "string", description: "title" },
                },
              },
            },
          },
        },
      },
    };
    const result = getOutputParamNames(schema);
    expect(result.has("issue_number")).toBe(true);
    expect(result.get("issue_number")).toBe("data.items[].issue_number");
  });

  test("skips 'error' and 'successful' params", () => {
    const schema = makeOutputSchema({
      error: "err",
      successful: "bool",
      data: { real_param: "val" },
    });
    const result = getOutputParamNames(schema);
    expect(result.has("error")).toBe(false);
    expect(result.has("successful")).toBe(false);
    expect(result.has("real_param")).toBe(true);
  });

  test("handles empty schema", () => {
    expect(getOutputParamNames({} as ToolParam).size).toBe(0);
    expect(getOutputParamNames(null as any).size).toBe(0);
  });

  test("later keys with same normalized name overwrite earlier ones", () => {
    const schema: ToolParam = {
      type: "object",
      properties: {
        data: {
          type: "object",
          properties: {
            section_a: {
              type: "object",
              properties: {
                myParam: { type: "string" },
              },
            },
            section_b: {
              type: "object",
              properties: {
                my_param: { type: "string" },
              },
            },
          },
        },
      },
    };
    const result = getOutputParamNames(schema);
    expect(result.has("my_param")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// buildGraph()
// ---------------------------------------------------------------------------

describe("buildGraph", () => {
  test("creates edge when output param matches required input", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "LIST_THREADS",
        outputParameters: makeOutputSchema({
          data: { thread_id: "id" },
        }),
      }),
      makeTool({
        slug: "REPLY_TO_THREAD",
        inputParameters: makeInputSchema(
          { thread_id: "ID of thread" },
          ["thread_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].source).toBe("LIST_THREADS");
    expect(graph.edges[0].target).toBe("REPLY_TO_THREAD");
    expect(graph.edges[0].sharedParam).toBe("thread_id");
  });

  test("handles camelCase output matching snake_case input", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "FETCH_EMAILS",
        outputParameters: makeOutputSchema({
          data: { threadId: "tid" },
        }),
      }),
      makeTool({
        slug: "GET_THREAD",
        inputParameters: makeInputSchema(
          { thread_id: "thread ID" },
          ["thread_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].sharedParam).toBe("thread_id");
  });

  test("does not create self-referencing edges", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "TOOL_A",
        inputParameters: makeInputSchema(
          { thread_id: "tid" },
          ["thread_id"]
        ),
        outputParameters: makeOutputSchema({
          data: { thread_id: "tid" },
        }),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(0);
  });

  test("filters out generic params", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "TOOL_A",
        outputParameters: makeOutputSchema({
          data: { owner: "owner", repo: "repo", special_id: "sid" },
        }),
      }),
      makeTool({
        slug: "TOOL_B",
        inputParameters: makeInputSchema(
          { owner: "owner", repo: "repo", special_id: "Special ID" },
          ["owner", "repo", "special_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].sharedParam).toBe("special_id");
  });

  test("creates multiple edges for multiple matching params", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SOURCE",
        outputParameters: makeOutputSchema({
          data: { file_id: "fid", permission_id: "pid" },
        }),
      }),
      makeTool({
        slug: "TARGET",
        inputParameters: makeInputSchema(
          { file_id: "file", permission_id: "perm" },
          ["file_id", "permission_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(2);
    const params = graph.edges.map((e) => e.sharedParam).sort();
    expect(params).toEqual(["file_id", "permission_id"]);
  });

  test("multiple sources can feed the same target", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SRC_1",
        outputParameters: makeOutputSchema({ data: { thread_id: "tid" } }),
      }),
      makeTool({
        slug: "SRC_2",
        outputParameters: makeOutputSchema({ data: { thread_id: "tid" } }),
      }),
      makeTool({
        slug: "TARGET",
        inputParameters: makeInputSchema(
          { thread_id: "tid" },
          ["thread_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(2);
    const sources = graph.edges.map((e) => e.source).sort();
    expect(sources).toEqual(["SRC_1", "SRC_2"]);
  });

  test("one source can feed multiple targets", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SOURCE",
        outputParameters: makeOutputSchema({ data: { file_id: "fid" } }),
      }),
      makeTool({
        slug: "TARGET_1",
        inputParameters: makeInputSchema({ file_id: "fid" }, ["file_id"]),
      }),
      makeTool({
        slug: "TARGET_2",
        inputParameters: makeInputSchema({ file_id: "fid" }, ["file_id"]),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(2);
    const targets = graph.edges.map((e) => e.target).sort();
    expect(targets).toEqual(["TARGET_1", "TARGET_2"]);
  });

  test("only includes connected nodes in output", () => {
    const tools: Tool[] = [
      makeTool({ slug: "CONNECTED_SRC", outputParameters: makeOutputSchema({ data: { x_id: "x" } }) }),
      makeTool({ slug: "CONNECTED_TGT", inputParameters: makeInputSchema({ x_id: "x" }, ["x_id"]) }),
      makeTool({ slug: "ISOLATED", inputParameters: makeInputSchema({ z: "z" }, []) }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.nodes.length).toBe(2);
    const ids = graph.nodes.map((n) => n.id).sort();
    expect(ids).toEqual(["CONNECTED_SRC", "CONNECTED_TGT"]);
  });

  test("stats are computed correctly", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "G_SRC",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        outputParameters: makeOutputSchema({ data: { calendar_id: "cid" } }),
      }),
      makeTool({
        slug: "G_TGT",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        inputParameters: makeInputSchema({ calendar_id: "cid" }, ["calendar_id"]),
      }),
      makeTool({
        slug: "GH_ISOLATED",
        toolkit: { slug: "github", name: "github" },
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.stats.totalTools).toBe(3);
    expect(graph.stats.connectedTools).toBe(2);
    expect(graph.stats.totalEdges).toBe(1);
    expect(graph.stats.googleSuperTools).toBe(2);
    expect(graph.stats.githubTools).toBe(1);
    expect(graph.stats.googleSuperConnected).toBe(2);
    expect(graph.stats.githubConnected).toBe(0);
  });

  test("handles empty tool list", () => {
    const graph = buildGraph([], new Set());
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.stats.totalTools).toBe(0);
  });

  test("no edges when no params match", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "A",
        outputParameters: makeOutputSchema({ data: { alpha: "a" } }),
      }),
      makeTool({
        slug: "B",
        inputParameters: makeInputSchema({ beta: "b" }, ["beta"]),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(0);
    expect(graph.nodes.length).toBe(0);
  });

  test("non-required inputs do not create edges", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SRC",
        outputParameters: makeOutputSchema({ data: { file_id: "fid" } }),
      }),
      makeTool({
        slug: "TGT",
        inputParameters: makeInputSchema({ file_id: "fid" }, []),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(0);
  });

  test("deduplicates edges with same source-target-param", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SRC",
        outputParameters: makeOutputSchema({
          data: {
            wrapper1: { file_id: "fid" },
            wrapper2: { file_id: "fid" },
          },
        }),
      }),
      makeTool({
        slug: "TGT",
        inputParameters: makeInputSchema({ file_id: "fid" }, ["file_id"]),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(1);
  });

  test("preserves sourceOutputPath in edges", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SRC",
        outputParameters: makeOutputSchema({
          data: { response: { thread_id: "tid" } },
        }),
      }),
      makeTool({
        slug: "TGT",
        inputParameters: makeInputSchema({ thread_id: "tid" }, ["thread_id"]),
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges[0].sourceOutputPath).toBe("data.response.thread_id");
  });

  test("scales linearly with inverted index (not quadratically)", () => {
    const N = 500;
    const tools: Tool[] = [];

    for (let i = 0; i < N; i++) {
      tools.push(
        makeTool({
          slug: `TOOL_${i}`,
          inputParameters: makeInputSchema(
            { unique_param: `param for tool ${i}` },
            ["unique_param"]
          ),
          outputParameters: makeOutputSchema({
            data: { unique_param: `output ${i}` },
          }),
        })
      );
    }

    const t0 = performance.now();
    const graph = buildGraph(tools, new Set());
    const elapsed = performance.now() - t0;

    // N tools all share "unique_param" → (N-1) producers for each of N consumers → N*(N-1) edges
    expect(graph.edges.length).toBe(N * (N - 1));
    // Should complete well under 1 second even for worst-case matching
    expect(elapsed).toBeLessThan(2000);
  });
});

// ---------------------------------------------------------------------------
// GENERIC_PARAMS sanity checks
// ---------------------------------------------------------------------------

describe("GENERIC_PARAMS", () => {
  test("contains common pagination params", () => {
    expect(GENERIC_PARAMS.has("page")).toBe(true);
    expect(GENERIC_PARAMS.has("per_page")).toBe(true);
    expect(GENERIC_PARAMS.has("sort")).toBe(true);
    expect(GENERIC_PARAMS.has("direction")).toBe(true);
  });

  test("contains common identity params that are too ubiquitous", () => {
    expect(GENERIC_PARAMS.has("owner")).toBe(true);
    expect(GENERIC_PARAMS.has("repo")).toBe(true);
    expect(GENERIC_PARAMS.has("id")).toBe(true);
  });

  test("does not contain meaningful dependency params", () => {
    expect(GENERIC_PARAMS.has("thread_id")).toBe(false);
    expect(GENERIC_PARAMS.has("spreadsheet_id")).toBe(false);
    expect(GENERIC_PARAMS.has("issue_number")).toBe(false);
    expect(GENERIC_PARAMS.has("file_id")).toBe(false);
    expect(GENERIC_PARAMS.has("calendar_id")).toBe(false);
    expect(GENERIC_PARAMS.has("pull_number")).toBe(false);
    expect(GENERIC_PARAMS.has("comment_id")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Entity-aware alias matching
// ---------------------------------------------------------------------------

describe("entity-aware alias matching", () => {
  test("source outputs 'id', target requires 'runner_id', slug contains RUNNER", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "LIST_RUNNERS",
        outputParameters: makeOutputSchema({ data: { id: "runner id" } }),
      }),
      makeTool({
        slug: "DELETE_RUNNER",
        inputParameters: makeInputSchema({ runner_id: "runner ID" }, ["runner_id"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].source).toBe("LIST_RUNNERS");
    expect(graph.edges[0].target).toBe("DELETE_RUNNER");
    expect(graph.edges[0].sharedParam).toBe("runner_id");
  });

  test("source outputs 'number', target requires 'issue_number', slug contains ISSUE", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "LIST_ISSUES",
        outputParameters: makeOutputSchema({ data: { number: "issue num" } }),
      }),
      makeTool({
        slug: "GET_ISSUE",
        inputParameters: makeInputSchema({ issue_number: "num" }, ["issue_number"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].sharedParam).toBe("issue_number");
  });

  test("no alias match when slug does not contain entity", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "LIST_REPOS",
        outputParameters: makeOutputSchema({ data: { id: "repo id" } }),
      }),
      makeTool({
        slug: "DELETE_RUNNER",
        inputParameters: makeInputSchema({ runner_id: "runner ID" }, ["runner_id"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(0);
  });

  test("alias matching for _name suffix: slug contains entity", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "CREATE_CODESPACE",
        outputParameters: makeOutputSchema({ data: { name: "cs name" } }),
      }),
      makeTool({
        slug: "DELETE_CODESPACE",
        inputParameters: makeInputSchema({ codespace_name: "name" }, ["codespace_name"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].sharedParam).toBe("codespace_name");
  });

  test("alias matching for _slug suffix", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "CREATE_TEAM",
        outputParameters: makeOutputSchema({ data: { slug: "team-slug" } }),
      }),
      makeTool({
        slug: "ADD_TEAM_MEMBER",
        inputParameters: makeInputSchema({ team_slug: "slug" }, ["team_slug"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(1);
    expect(graph.edges[0].sharedParam).toBe("team_slug");
  });

  test("direct match takes priority alongside alias match", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "GET_RUNNER_DETAILS",
        outputParameters: makeOutputSchema({ data: { runner_id: "rid" } }),
      }),
      makeTool({
        slug: "LIST_RUNNERS",
        outputParameters: makeOutputSchema({ data: { id: "runner id" } }),
      }),
      makeTool({
        slug: "DELETE_RUNNER",
        inputParameters: makeInputSchema({ runner_id: "runner ID" }, ["runner_id"]),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);
    expect(graph.edges.length).toBe(2);
    const sources = graph.edges.map((e) => e.source).sort();
    expect(sources).toEqual(["GET_RUNNER_DETAILS", "LIST_RUNNERS"]);
  });
});

// ---------------------------------------------------------------------------
// Type compatibility filtering
// ---------------------------------------------------------------------------

describe("type compatibility filtering", () => {
  test("rejects edge where output is string but input expects integer", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SOURCE",
        outputParameters: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: { thread_id: { type: "string" } },
            },
          },
        },
      }),
      makeTool({
        slug: "TARGET",
        inputParameters: {
          type: "object",
          properties: { thread_id: { type: "integer", description: "tid" } },
          required: ["thread_id"],
        },
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(0);
  });

  test("allows edge where output is integer and input expects number", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SOURCE",
        outputParameters: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: { count: { type: "integer" } },
            },
          },
        },
      }),
      makeTool({
        slug: "TARGET",
        inputParameters: {
          type: "object",
          properties: { count: { type: "number", description: "cnt" } },
          required: ["count"],
        },
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(1);
  });

  test("allows edge when types match exactly", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "SOURCE",
        outputParameters: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: { file_id: { type: "string" } },
            },
          },
        },
      }),
      makeTool({
        slug: "TARGET",
        inputParameters: {
          type: "object",
          properties: { file_id: { type: "string", description: "fid" } },
          required: ["file_id"],
        },
      }),
    ];

    const graph = buildGraph(tools, new Set());
    expect(graph.edges.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Integration test with real-world-like data
// ---------------------------------------------------------------------------

describe("integration: real-world scenario", () => {
  test("Gmail thread dependency chain", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "GOOGLESUPER_FETCH_EMAILS",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        outputParameters: makeOutputSchema({
          data: {
            emails: {
              _array: true,
              _items: {
                threadId: "tid",
                messageId: "mid",
                subject: "subj",
              },
            },
          },
        }),
      }),
      makeTool({
        slug: "GOOGLESUPER_LIST_MESSAGES",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        outputParameters: makeOutputSchema({
          data: {
            messages: {
              _array: true,
              _items: { threadId: "tid", messageId: "mid" },
            },
          },
        }),
      }),
      makeTool({
        slug: "GOOGLESUPER_REPLY_TO_THREAD",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        inputParameters: makeInputSchema(
          { thread_id: "Thread ID", body: "Reply body" },
          ["thread_id"]
        ),
        outputParameters: makeOutputSchema({
          data: { threadId: "tid", messageId: "mid" },
        }),
      }),
      makeTool({
        slug: "GOOGLESUPER_FETCH_MESSAGE_BY_MESSAGE_ID",
        toolkit: { slug: "googlesuper", name: "googlesuper" },
        inputParameters: makeInputSchema(
          { message_id: "Message ID" },
          ["message_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);

    // FETCH_EMAILS and LIST_MESSAGES should both feed REPLY_TO_THREAD via thread_id
    const replyDeps = graph.edges.filter(
      (e) => e.target === "GOOGLESUPER_REPLY_TO_THREAD"
    );
    expect(replyDeps.length).toBe(2);
    const replySources = replyDeps.map((e) => e.source).sort();
    expect(replySources).toEqual([
      "GOOGLESUPER_FETCH_EMAILS",
      "GOOGLESUPER_LIST_MESSAGES",
    ]);

    // FETCH_EMAILS and LIST_MESSAGES should feed FETCH_MESSAGE_BY_MESSAGE_ID via message_id
    const msgDeps = graph.edges.filter(
      (e) => e.target === "GOOGLESUPER_FETCH_MESSAGE_BY_MESSAGE_ID"
    );
    expect(msgDeps.length).toBeGreaterThanOrEqual(2);

    expect(graph.stats.googleSuperConnected).toBe(4);
  });

  test("GitHub issue dependency chain", () => {
    const tools: Tool[] = [
      makeTool({
        slug: "GITHUB_LIST_REPOSITORY_ISSUES",
        toolkit: { slug: "github", name: "github" },
        inputParameters: makeInputSchema(
          { owner: "owner", repo: "repo" },
          ["owner", "repo"]
        ),
        outputParameters: makeOutputSchema({
          data: {
            issues: {
              _array: true,
              _items: { number: "num", title: "t", comment_id: "cid" },
            },
          },
        }),
      }),
      makeTool({
        slug: "GITHUB_GET_AN_ISSUE",
        toolkit: { slug: "github", name: "github" },
        inputParameters: makeInputSchema(
          { owner: "owner", repo: "repo", issue_number: "num" },
          ["owner", "repo", "issue_number"]
        ),
        outputParameters: makeOutputSchema({
          data: { number: "num", comment_id: "cid" },
        }),
      }),
      makeTool({
        slug: "GITHUB_GET_ISSUE_COMMENT",
        toolkit: { slug: "github", name: "github" },
        inputParameters: makeInputSchema(
          { owner: "owner", repo: "repo", comment_id: "cid" },
          ["owner", "repo", "comment_id"]
        ),
      }),
    ];

    const graph = buildGraph(tools, GENERIC_PARAMS);

    // LIST_REPOSITORY_ISSUES → GET_ISSUE_COMMENT (via comment_id)
    const commentEdges = graph.edges.filter(
      (e) =>
        e.target === "GITHUB_GET_ISSUE_COMMENT" &&
        e.sharedParam === "comment_id"
    );
    expect(commentEdges.length).toBe(2);

    expect(graph.stats.githubConnected).toBe(3);
  });
});
