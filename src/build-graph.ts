import { readFile, writeFile } from "fs/promises";
import { buildGraph, type Tool } from "./graph-core";

async function main() {
  const rawTools: Tool[] = JSON.parse(
    await readFile("all_tools.json", "utf-8")
  );

  console.log(`Loaded ${rawTools.length} tools`);

  const t0 = performance.now();
  const graph = buildGraph(rawTools);
  const elapsed = performance.now() - t0;

  await writeFile("dep-graph.json", JSON.stringify(graph, null, 2), "utf-8");

  console.log(`\n=== Dependency Graph Stats (built in ${elapsed.toFixed(1)}ms) ===`);
  console.log(`Total tools: ${graph.stats.totalTools}`);
  console.log(`Connected tools: ${graph.stats.connectedTools}`);
  console.log(`Total edges: ${graph.stats.totalEdges}`);
  console.log(
    `Google Super: ${graph.stats.googleSuperConnected}/${graph.stats.googleSuperTools} connected`
  );
  console.log(
    `GitHub: ${graph.stats.githubConnected}/${graph.stats.githubTools} connected`
  );

  const paramEdgeCounts: Record<string, number> = {};
  for (const e of graph.edges) {
    paramEdgeCounts[e.sharedParam] = (paramEdgeCounts[e.sharedParam] || 0) + 1;
  }
  const sortedParams = Object.entries(paramEdgeCounts).sort(
    (a, b) => b[1] - a[1]
  );
  console.log("\n=== Top dependency parameters ===");
  for (const [param, count] of sortedParams.slice(0, 20)) {
    console.log(`  ${param}: ${count} edges`);
  }

  console.log("\nGraph written to dep-graph.json");
}

main().catch(console.error);
