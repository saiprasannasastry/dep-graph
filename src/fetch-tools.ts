import { Composio } from "@composio/core";
import { writeFile } from "fs/promises";

const composio = new Composio();

console.log("Fetching googlesuper tools...");
const googleTools = await composio.tools.getRawComposioTools({
  toolkits: ["googlesuper"],
  limit: 1000,
});

console.log(`Fetched ${googleTools.length} googlesuper tools`);
await writeFile("googlesuper_tools.json", JSON.stringify(googleTools, null, 2), "utf-8");

console.log("Fetching github tools...");
const githubTools = await composio.tools.getRawComposioTools({
  toolkits: ["github"],
  limit: 1000,
});

console.log(`Fetched ${githubTools.length} github tools`);
await writeFile("github_tools.json", JSON.stringify(githubTools, null, 2), "utf-8");

const allTools = [...googleTools, ...githubTools];
await writeFile("all_tools.json", JSON.stringify(allTools, null, 2), "utf-8");
console.log(`Total: ${allTools.length} tools written to all_tools.json`);
