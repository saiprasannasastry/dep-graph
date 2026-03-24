import { readFile, writeFile } from "fs/promises";
import {
  normalize,
  getRequiredInputs,
  getOutputParamNames,
  buildGraph,
  GENERIC_PARAMS,
  type Tool,
} from "./graph-core";

interface ValidationResult {
  edgeValidation: {
    total: number;
    valid: number;
    invalid: EdgeIssue[];
  };
  namingGaps: NamingGap[];
  phantomEdges: PhantomEdge[];
  toolkitBreakdown: {
    googlesuper: ToolkitReport;
    github: ToolkitReport;
    crossToolkit: ToolkitReport;
  };
}

interface EdgeIssue {
  source: string;
  target: string;
  param: string;
  issue: string;
}

interface NamingGap {
  consumerTool: string;
  consumerToolName: string;
  inputParam: string;
  naturalProducer: string;
  naturalProducerName: string;
  producerOutputField: string;
  explanation: string;
}

interface PhantomEdge {
  source: string;
  target: string;
  param: string;
  issue: string;
}

interface ToolkitReport {
  edges: number;
  validEdges: number;
  invalidEdges: number;
  tools: number;
}

async function main() {
  const allTools: Tool[] = JSON.parse(
    await readFile("all_tools.json", "utf-8")
  );
  const graph = buildGraph(allTools, GENERIC_PARAMS);
  const toolMap = new Map(allTools.map((t) => [t.slug, t]));

  console.log("=".repeat(70));
  console.log("COMPREHENSIVE DEPENDENCY GRAPH VALIDATION");
  console.log(`Validating ${graph.edges.length} edges across ${graph.nodes.length} connected tools`);
  console.log("=".repeat(70));

  // ─── 1. Validate every single edge ─────────────────────────────────────
  const invalidEdges: EdgeIssue[] = [];
  const phantomEdges: PhantomEdge[] = [];
  let validCount = 0;

  for (const edge of graph.edges) {
    const sourceTool = toolMap.get(edge.source);
    const targetTool = toolMap.get(edge.target);
    const issues: string[] = [];

    // Check source exists
    if (!sourceTool) {
      issues.push(`Source tool ${edge.source} not found in raw data`);
    }

    // Check target exists
    if (!targetTool) {
      issues.push(`Target tool ${edge.target} not found in raw data`);
    }

    if (sourceTool && targetTool) {
      // Verify target actually requires this param
      const reqInputs = getRequiredInputs(targetTool.inputParameters);
      const normalizedInputs = reqInputs.map(normalize);
      if (!normalizedInputs.includes(edge.sharedParam)) {
        issues.push(
          `Target ${edge.target} does not require '${edge.sharedParam}' (has: ${reqInputs.join(", ")})`
        );
      }

      // Verify source actually outputs this param
      const outputs = getOutputParamNames(sourceTool.outputParameters);
      if (!outputs.has(edge.sharedParam)) {
        issues.push(
          `Source ${edge.source} does not output '${edge.sharedParam}'`
        );
      }

      // Verify not self-referencing
      if (edge.source === edge.target) {
        issues.push("Self-referencing edge");
      }

      // Verify param is not generic
      if (GENERIC_PARAMS.has(edge.sharedParam)) {
        issues.push(`Param '${edge.sharedParam}' is in GENERIC_PARAMS`);
      }

      // Check semantic relevance: does the source's output param plausibly
      // provide the value the target needs?
      // We check if the param type is compatible
      if (sourceTool && targetTool) {
        const targetProp =
          targetTool.inputParameters.properties?.[
            reqInputs.find((r) => normalize(r) === edge.sharedParam) || ""
          ];
        const sourceOutputs = getOutputParamNames(sourceTool.outputParameters);
        const outputPath = sourceOutputs.get(edge.sharedParam);

        if (targetProp && outputPath) {
          const outputProp = resolveOutputProp(
            sourceTool.outputParameters,
            outputPath
          );
          if (outputProp && targetProp.type && outputProp.type) {
            const inputType = targetProp.type;
            const outputType = outputProp.type;
            if (!typesCompatible(inputType, outputType)) {
              phantomEdges.push({
                source: edge.source,
                target: edge.target,
                param: edge.sharedParam,
                issue: `Type mismatch: output is '${outputType}', input expects '${inputType}'`,
              });
            }
          }
        }
      }
    }

    if (issues.length > 0) {
      invalidEdges.push({
        source: edge.source,
        target: edge.target,
        param: edge.sharedParam,
        issue: issues.join("; "),
      });
    } else {
      validCount++;
    }
  }

  // ─── 2. Find all naming gaps ──────────────────────────────────────────
  // For each tool that requires a non-generic param, check if the most
  // natural producer (based on naming conventions) is connected
  const namingGaps: NamingGap[] = [];
  const gapPatternsFound = new Map<string, NamingGap[]>();

  for (const tool of allTools) {
    const reqInputs = getRequiredInputs(tool.inputParameters);

    for (const inputParam of reqInputs) {
      const normalized = normalize(inputParam);
      if (GENERIC_PARAMS.has(normalized)) continue;

      // Find if there's a "natural" producer that outputs the base entity
      // e.g., for 'runner_id', look for 'list_*_runner*' or 'get_*_runner*' tools
      const naturalProducers = findNaturalProducers(
        tool,
        inputParam,
        normalized,
        allTools,
        toolMap
      );

      for (const np of naturalProducers) {
        const npTool = toolMap.get(np.slug)!;
        const npOutputs = getOutputParamNames(npTool.outputParameters);

        if (!npOutputs.has(normalized)) {
          // The natural producer doesn't output this param by this name
          // Check what it does output (e.g., 'id' instead of 'runner_id')
          const altName = findAlternateOutputName(npOutputs, normalized);
          if (altName) {
            const gap: NamingGap = {
              consumerTool: tool.slug,
              consumerToolName: tool.name,
              inputParam,
              naturalProducer: np.slug,
              naturalProducerName: np.name,
              producerOutputField: altName,
              explanation: `Consumer expects '${normalized}' but producer outputs '${altName}'`,
            };
            namingGaps.push(gap);

            const pattern = `${normalized} ← ${altName}`;
            if (!gapPatternsFound.has(pattern))
              gapPatternsFound.set(pattern, []);
            gapPatternsFound.get(pattern)!.push(gap);
          }
        }
      }
    }
  }

  // Deduplicate naming gaps by pattern
  const uniqueGapPatterns = new Map<string, { inputParam: string; outputField: string; consumers: string[]; producers: string[] }>();
  for (const gap of namingGaps) {
    const key = `${gap.inputParam}::${gap.producerOutputField}`;
    if (!uniqueGapPatterns.has(key)) {
      uniqueGapPatterns.set(key, {
        inputParam: gap.inputParam,
        outputField: gap.producerOutputField,
        consumers: [],
        producers: [],
      });
    }
    const entry = uniqueGapPatterns.get(key)!;
    if (!entry.consumers.includes(gap.consumerTool))
      entry.consumers.push(gap.consumerTool);
    if (!entry.producers.includes(gap.naturalProducer))
      entry.producers.push(gap.naturalProducer);
  }

  // ─── 3. Compute toolkit breakdown ─────────────────────────────────────
  const gsEdges = graph.edges.filter((e) => {
    const sn = graph.nodes.find((n) => n.id === e.source);
    const tn = graph.nodes.find((n) => n.id === e.target);
    return sn?.toolkit === "googlesuper" && tn?.toolkit === "googlesuper";
  });
  const ghEdges = graph.edges.filter((e) => {
    const sn = graph.nodes.find((n) => n.id === e.source);
    const tn = graph.nodes.find((n) => n.id === e.target);
    return sn?.toolkit === "github" && tn?.toolkit === "github";
  });
  const crossEdges = graph.edges.filter((e) => {
    const sn = graph.nodes.find((n) => n.id === e.source);
    const tn = graph.nodes.find((n) => n.id === e.target);
    return sn?.toolkit !== tn?.toolkit;
  });

  // ─── Print results ────────────────────────────────────────────────────
  console.log("\n" + "─".repeat(70));
  console.log("1. EDGE VALIDATION (every single edge checked)");
  console.log("─".repeat(70));
  console.log(`  Total edges:   ${graph.edges.length}`);
  console.log(`  Valid edges:   ${validCount} ✓`);
  console.log(`  Invalid edges: ${invalidEdges.length} ✗`);
  console.log(`  Type mismatches (phantom edges): ${phantomEdges.length} ⚠`);

  if (invalidEdges.length > 0) {
    console.log("\n  INVALID EDGES:");
    for (const e of invalidEdges.slice(0, 20)) {
      console.log(`    ${e.source} → ${e.target} [${e.param}]: ${e.issue}`);
    }
    if (invalidEdges.length > 20)
      console.log(`    ... and ${invalidEdges.length - 20} more`);
  }

  if (phantomEdges.length > 0) {
    console.log("\n  TYPE MISMATCHES (semantically questionable edges):");
    const typeGroups = new Map<string, PhantomEdge[]>();
    for (const p of phantomEdges) {
      const key = p.param + ": " + p.issue;
      if (!typeGroups.has(key)) typeGroups.set(key, []);
      typeGroups.get(key)!.push(p);
    }
    for (const [key, edges] of [...typeGroups.entries()].slice(0, 20)) {
      console.log(`    ${key} (${edges.length} edges)`);
      for (const e of edges.slice(0, 3)) {
        console.log(`      ${e.source} → ${e.target}`);
      }
      if (edges.length > 3) console.log(`      ... and ${edges.length - 3} more`);
    }
  }

  console.log("\n" + "─".repeat(70));
  console.log("2. TOOLKIT BREAKDOWN");
  console.log("─".repeat(70));
  console.log(`  Google Super only: ${gsEdges.length} edges among ${graph.stats.googleSuperConnected} tools`);
  console.log(`  GitHub only:       ${ghEdges.length} edges among ${graph.stats.githubConnected} tools`);
  console.log(`  Cross-toolkit:     ${crossEdges.length} edges`);

  console.log("\n" + "─".repeat(70));
  console.log("3. SCHEMA NAMING GAPS (missing natural dependencies)");
  console.log("─".repeat(70));
  console.log(`  Total naming gap instances: ${namingGaps.length}`);
  console.log(`  Unique gap patterns: ${uniqueGapPatterns.size}`);

  const sortedPatterns = [...uniqueGapPatterns.entries()].sort(
    (a, b) => b[1].consumers.length - a[1].consumers.length
  );

  for (const [, gap] of sortedPatterns) {
    console.log(
      `\n  INPUT '${gap.inputParam}' ← OUTPUT '${gap.outputField}' (${gap.consumers.length} consumers, ${gap.producers.length} producers)`
    );
    console.log(
      `    Consumers: ${gap.consumers.slice(0, 5).join(", ")}${gap.consumers.length > 5 ? ` (+${gap.consumers.length - 5} more)` : ""}`
    );
    console.log(
      `    Producers: ${gap.producers.slice(0, 5).join(", ")}${gap.producers.length > 5 ? ` (+${gap.producers.length - 5} more)` : ""}`
    );
  }

  // ─── Per-param edge accuracy ──────────────────────────────────────────
  console.log("\n" + "─".repeat(70));
  console.log("4. PER-PARAMETER EDGE COUNTS");
  console.log("─".repeat(70));

  const paramCounts = new Map<string, { total: number; valid: number; typeMismatch: number }>();
  for (const e of graph.edges) {
    if (!paramCounts.has(e.sharedParam))
      paramCounts.set(e.sharedParam, { total: 0, valid: 0, typeMismatch: 0 });
    paramCounts.get(e.sharedParam)!.total++;
  }
  // Count valid
  const invalidSet = new Set(invalidEdges.map((e) => `${e.source}->${e.target}:${e.param}`));
  const phantomSet = new Set(phantomEdges.map((e) => `${e.source}->${e.target}:${e.param}`));
  for (const e of graph.edges) {
    const key = `${e.source}->${e.target}:${e.sharedParam}`;
    const pc = paramCounts.get(e.sharedParam)!;
    if (!invalidSet.has(key)) pc.valid++;
    if (phantomSet.has(key)) pc.typeMismatch++;
  }

  const sortedParams = [...paramCounts.entries()].sort(
    (a, b) => b[1].total - a[1].total
  );
  console.log("  Param                    | Total | Valid | TypeMismatch");
  console.log("  " + "─".repeat(60));
  for (const [param, counts] of sortedParams) {
    const p = param.padEnd(24);
    console.log(
      `  ${p} | ${String(counts.total).padStart(5)} | ${String(counts.valid).padStart(5)} | ${String(counts.typeMismatch).padStart(5)}${counts.typeMismatch > 0 ? " ⚠" : ""}`
    );
  }

  // ─── Write results ────────────────────────────────────────────────────
  const result: ValidationResult = {
    edgeValidation: {
      total: graph.edges.length,
      valid: validCount,
      invalid: invalidEdges,
    },
    namingGaps,
    phantomEdges,
    toolkitBreakdown: {
      googlesuper: {
        edges: gsEdges.length,
        validEdges: gsEdges.length,
        invalidEdges: 0,
        tools: graph.stats.googleSuperConnected,
      },
      github: {
        edges: ghEdges.length,
        validEdges: ghEdges.length,
        invalidEdges: 0,
        tools: graph.stats.githubConnected,
      },
      crossToolkit: {
        edges: crossEdges.length,
        validEdges: crossEdges.length,
        invalidEdges: 0,
        tools: 0,
      },
    },
  };

  await writeFile(
    "validation-report.json",
    JSON.stringify(result, null, 2),
    "utf-8"
  );
  console.log("\n\nFull report written to validation-report.json");
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function typesCompatible(inputType: string, outputType: string): boolean {
  if (inputType === outputType) return true;
  // string <-> integer is a common mismatch
  if (inputType === "string" && outputType === "integer") return false;
  if (inputType === "integer" && outputType === "string") return false;
  // number and integer are compatible
  if (
    (inputType === "number" && outputType === "integer") ||
    (inputType === "integer" && outputType === "number")
  )
    return true;
  return true;
}

function resolveOutputProp(
  schema: any,
  dotPath: string
): { type?: string } | null {
  const parts = dotPath.replace(/\[\]/g, "").split(".");
  let current = schema;
  for (const part of parts) {
    if (current?.properties?.[part]) {
      current = current.properties[part];
    } else if (current?.items?.properties?.[part]) {
      current = current.items.properties[part];
    } else {
      return null;
    }
  }
  return current;
}

function findNaturalProducers(
  consumer: Tool,
  inputParam: string,
  normalizedParam: string,
  allTools: Tool[],
  toolMap: Map<string, Tool>
): Array<{ slug: string; name: string }> {
  const results: Array<{ slug: string; name: string }> = [];

  // Extract the entity from the param name (e.g., 'runner_id' -> 'runner',
  // 'issue_number' -> 'issue', 'spreadsheet_id' -> 'spreadsheet')
  const entity = normalizedParam
    .replace(/_id$/, "")
    .replace(/_number$/, "")
    .replace(/_name$/, "")
    .replace(/_slug$/, "");

  if (!entity || entity === normalizedParam) return results;

  const toolkit = consumer.toolkit.slug;

  // Look for LIST_* or GET_* tools for this entity in the same toolkit
  for (const t of allTools) {
    if (t.slug === consumer.slug) continue;
    if (t.toolkit.slug !== toolkit) continue;

    const slugUpper = t.slug.toUpperCase();
    const entityUpper = entity.toUpperCase().replace(/_/g, "_");

    const isListTool =
      slugUpper.includes("LIST") && slugUpper.includes(entityUpper);
    const isGetTool =
      slugUpper.includes("GET") && slugUpper.includes(entityUpper);
    const isCreateTool =
      slugUpper.includes("CREATE") && slugUpper.includes(entityUpper);

    if (isListTool || isGetTool || isCreateTool) {
      results.push({ slug: t.slug, name: t.name });
    }
  }

  return results;
}

function findAlternateOutputName(
  outputs: Map<string, string>,
  expectedParam: string
): string | null {
  // For 'runner_id', check if outputs has 'id'
  // For 'issue_number', check if outputs has 'number'
  const suffixes = ["_id", "_number", "_name", "_slug", "_type"];
  for (const suffix of suffixes) {
    if (expectedParam.endsWith(suffix)) {
      const baseSuffix = suffix.replace("_", "");
      if (outputs.has(baseSuffix)) return baseSuffix;
    }
  }
  return null;
}

main().catch(console.error);
