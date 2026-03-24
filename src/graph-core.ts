export interface ToolParam {
  type?: string;
  description?: string;
  properties?: Record<string, ToolParam>;
  items?: ToolParam;
  required?: string[];
}

export interface Tool {
  slug: string;
  name: string;
  description: string;
  inputParameters: ToolParam;
  outputParameters: ToolParam;
  tags: string[];
  toolkit: { slug: string; name: string };
}

export interface GraphNode {
  id: string;
  name: string;
  description: string;
  toolkit: string;
  tags: string[];
  requiredInputs: string[];
}

export interface GraphEdge {
  source: string;
  target: string;
  sharedParam: string;
  sourceOutputPath: string;
}

export interface DepGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: {
    totalTools: number;
    connectedTools: number;
    totalEdges: number;
    googleSuperTools: number;
    githubTools: number;
    googleSuperConnected: number;
    githubConnected: number;
  };
}

export const GENERIC_PARAMS = new Set([
  "owner", "repo", "org", "per_page", "page", "sort", "direction", "state",
  "since", "before", "after", "name", "description", "body", "title", "type",
  "visibility", "q", "fields", "page_token", "pagetoken", "page_size",
  "pagesize", "parent", "key", "alt", "upload_type", "uploadtype", "content",
  "supports_all_drives", "supportsalldrives", "access_token", "error",
  "successful", "data", "url", "id", "node_id", "html_url", "created_at",
  "updated_at", "status", "message", "ref", "labels", "permissions", "value",
  "role", "path", "display_name", "login", "color", "default", "number",
  "slug", "token", "size", "sha", "enabled", "private", "text", "format",
  "location", "summary", "etag",
]);

// Params that are generic on their own ("id", "number", "name") but become
// meaningful when prefixed (e.g., "runner_id", "issue_number", "secret_name").
// We don't put these in GENERIC_PARAMS — instead we handle them specially
// via entity-aware alias matching.
const ALIAS_SUFFIXES: Record<string, string> = {
  "_id": "id",
  "_number": "number",
  "_name": "name",
  "_slug": "slug",
};

export function normalize(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

export function getRequiredInputs(schema: ToolParam): string[] {
  if (!schema?.properties) return [];
  const required = new Set(schema.required || []);
  return Object.keys(schema.properties).filter((k) => required.has(k));
}

/**
 * Recursively extracts all leaf parameter names from a tool's output schema,
 * along with their type information.
 * Returns Map<normalizedName, { path, type }>.
 */
export function getOutputParamNames(
  schema: ToolParam,
  path: string = ""
): Map<string, string> {
  const result = new Map<string, string>();
  if (!schema?.properties) return result;

  for (const [key, val] of Object.entries(schema.properties)) {
    const currentPath = path ? `${path}.${key}` : key;
    if (key === "error" || key === "successful") continue;

    if (val.properties) {
      for (const [k, p] of getOutputParamNames(val, currentPath)) {
        result.set(k, p);
      }
    } else if (val.items?.properties) {
      for (const [k, p] of getOutputParamNames(
        val.items,
        `${currentPath}[]`
      )) {
        result.set(k, p);
      }
    } else {
      result.set(normalize(key), currentPath);
    }
  }
  return result;
}

function resolveOutputTypeByPath(schema: ToolParam, outputPath: string): string | null {
  let current: ToolParam | undefined = schema;
  for (const part of outputPath.replace(/\[\]/g, "").split(".")) {
    if (current?.properties?.[part]) {
      current = current.properties[part];
    } else if (current?.items?.properties?.[part]) {
      current = current.items.properties[part];
    } else {
      return null;
    }
  }
  return current?.type || null;
}

function getInputParamType(schema: ToolParam, paramName: string): string | null {
  if (!schema?.properties) return null;
  const prop = schema.properties[paramName];
  return prop?.type || null;
}

function typesCompatible(outputType: string, inputType: string): boolean {
  if (outputType === inputType) return true;
  if (outputType === "integer" && inputType === "number") return true;
  if (outputType === "number" && inputType === "integer") return true;
  return false;
}

/**
 * Extracts the entity prefix from a compound param name.
 * e.g., "runner_id" → "runner", "issue_number" → "issue",
 * "secret_name" → "secret", "team_slug" → "team"
 */
function extractEntity(paramName: string): { entity: string; suffix: string } | null {
  for (const [suffix, baseField] of Object.entries(ALIAS_SUFFIXES)) {
    if (paramName.endsWith(suffix) && paramName.length > suffix.length) {
      return { entity: paramName.slice(0, -suffix.length), suffix: baseField };
    }
  }
  return null;
}

/**
 * Checks if a tool slug is related to an entity by checking if the slug
 * contains the entity name (e.g., "RUNNER" in "LIST_SELF_HOSTED_RUNNERS").
 * Handles pluralization and common variations.
 */
function toolMatchesEntity(toolSlug: string, entity: string): boolean {
  const slugUpper = toolSlug.toUpperCase();
  const entityUpper = entity.toUpperCase().replace(/_/g, "_");

  // Direct match: "RUNNER" in "LIST_SELF_HOSTED_RUNNERS_FOR_AN_ORGANIZATION"
  if (slugUpper.includes(entityUpper)) return true;

  // Plural: "RUNNER" → "RUNNERS"
  if (slugUpper.includes(entityUpper + "S")) return true;

  // Singularize if entity ends in S: "ISSUES" → "ISSUE"
  if (entityUpper.endsWith("S") && slugUpper.includes(entityUpper.slice(0, -1)))
    return true;

  return false;
}

/**
 * Builds a dependency graph from an array of tools.
 *
 * Handles two classes of dependencies:
 * 1. Direct name match: source outputs "thread_id", target requires "thread_id"
 * 2. Entity-aware alias: source outputs "id" for a runner tool, target requires
 *    "runner_id" — matched because the source tool slug contains "RUNNER"
 *
 * Type checking: edges where output type is incompatible with input type
 * (e.g., string vs integer) are rejected.
 */
export function buildGraph(
  rawTools: Tool[],
  genericParams: Set<string> = GENERIC_PARAMS
): DepGraph {
  const nodes: GraphNode[] = [];
  const toolMap = new Map<string, Tool>();

  // Phase 1: Build inverted index — param name → list of tools that output it
  const paramProducers = new Map<
    string,
    Array<{ slug: string; outputPath: string }>
  >();

  // Alias index: base field (e.g., "id") → tools that output it
  // Used for entity-aware matching
  const aliasProducers = new Map<
    string,
    Array<{ slug: string; outputPath: string }>
  >();

  let googleSuperTotal = 0;
  let githubTotal = 0;

  for (const tool of rawTools) {
    const reqInputs = getRequiredInputs(tool.inputParameters);
    toolMap.set(tool.slug, tool);

    nodes.push({
      id: tool.slug,
      name: tool.name,
      description: tool.description,
      toolkit: tool.toolkit.slug,
      tags: tool.tags,
      requiredInputs: reqInputs,
    });

    if (tool.toolkit.slug === "googlesuper") googleSuperTotal++;
    else if (tool.toolkit.slug === "github") githubTotal++;

    const outputs = getOutputParamNames(tool.outputParameters);
    for (const [paramName, outputPath] of outputs) {
      if (genericParams.has(paramName)) {
        // Even though it's generic, stash it for alias matching
        let alias = aliasProducers.get(paramName);
        if (!alias) {
          alias = [];
          aliasProducers.set(paramName, alias);
        }
        alias.push({ slug: tool.slug, outputPath });
        continue;
      }
      let producers = paramProducers.get(paramName);
      if (!producers) {
        producers = [];
        paramProducers.set(paramName, producers);
      }
      producers.push({ slug: tool.slug, outputPath });
    }
  }

  // Phase 2: Build edges
  const edges: GraphEdge[] = [];
  const edgeSet = new Set<string>();

  function addEdge(
    sourceSlug: string,
    targetId: string,
    param: string,
    outputPath: string,
    targetTool: Tool
  ): void {
    const edgeKey = `${sourceSlug}->${targetId}:${param}`;
    if (edgeSet.has(edgeKey)) return;

    // Type compatibility check using exact output path
    const sourceTool = toolMap.get(sourceSlug);
    if (sourceTool) {
      const rawInputName =
        targetTool.inputParameters.required?.find(
          (r) => normalize(r) === param
        ) || param;
      const inType = getInputParamType(targetTool.inputParameters, rawInputName);
      const outType = resolveOutputTypeByPath(sourceTool.outputParameters, outputPath);
      if (inType && outType && !typesCompatible(outType, inType)) return;
    }

    edgeSet.add(edgeKey);
    edges.push({
      source: sourceSlug,
      target: targetId,
      sharedParam: param,
      sourceOutputPath: outputPath,
    });
  }

  for (const node of nodes) {
    const targetTool = toolMap.get(node.id)!;

    for (const inputParam of node.requiredInputs) {
      const normalizedInput = normalize(inputParam);
      if (genericParams.has(normalizedInput)) continue;

      // Strategy 1: Direct name match
      const producers = paramProducers.get(normalizedInput);
      if (producers) {
        for (const producer of producers) {
          if (producer.slug === node.id) continue;
          addEdge(producer.slug, node.id, normalizedInput, producer.outputPath, targetTool);
        }
      }

      // Strategy 2: Entity-aware alias matching
      // e.g., input "runner_id" → look for tools outputting "id" whose slug contains "RUNNER"
      const entityInfo = extractEntity(normalizedInput);
      if (entityInfo) {
        const aliasOutputs = aliasProducers.get(entityInfo.suffix);
        if (aliasOutputs) {
          for (const producer of aliasOutputs) {
            if (producer.slug === node.id) continue;
            if (!toolMatchesEntity(producer.slug, entityInfo.entity)) continue;
            addEdge(producer.slug, node.id, normalizedInput, producer.outputPath, targetTool);
          }
        }
      }
    }
  }

  // Filter to connected nodes
  const connectedIds = new Set<string>();
  for (const edge of edges) {
    connectedIds.add(edge.source);
    connectedIds.add(edge.target);
  }

  const connectedNodes = nodes.filter((n) => connectedIds.has(n.id));

  let googleSuperConnected = 0;
  let githubConnected = 0;
  for (const n of connectedNodes) {
    if (n.toolkit === "googlesuper") googleSuperConnected++;
    else if (n.toolkit === "github") githubConnected++;
  }

  return {
    nodes: connectedNodes,
    edges,
    stats: {
      totalTools: rawTools.length,
      connectedTools: connectedNodes.length,
      totalEdges: edges.length,
      googleSuperTools: googleSuperTotal,
      githubTools: githubTotal,
      googleSuperConnected,
      githubConnected,
    },
  };
}
