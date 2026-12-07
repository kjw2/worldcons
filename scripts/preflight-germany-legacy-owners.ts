/** Compare the bound production ownership predicate without changing any state. */
import { germanOwnerConflictQuery } from "@/lib/cloudflare/core-write/germany-legacy-correction";
import { germanManifest } from "@/lib/ingest/germany-legacy-correction";
import { germanCompleteManifest } from "@/lib/ingest/germany-complete-source";
import { germanEcliManifest } from "@/lib/ingest/germany-ecli-correction";
import { select } from "./audit-germany-published-sources";

async function main() {
  const targets = process.argv.includes("--ecli") ? germanEcliManifest.targets :
    process.argv.includes("--complete-source") ? germanCompleteManifest.targets : germanManifest.targets;
  let conflicts = 0;
  for (const target of targets) {
    const { sql, args } = germanOwnerConflictQuery(target);
    let index = 0;
    // Preserve '?' literals inside SQL strings. Bind only the static manifest values.
    const query = sql.replace(/'[^']*'|\?/gu, token => {
      if (token !== "?") return token;
      const value = args[index++];
      if (typeof value !== "string") throw Error("invalid_ownership_argument");
      return "'" + value.replaceAll("'", "''") + "'";
    });
    if (index !== args.length) throw Error("invalid_ownership_arity");
    const owners = await select<{ id: string }>(query + " LIMIT 3");
    if (owners.length) {
      conflicts++;
      console.error(JSON.stringify({ target: target.id, owners: owners.map(row => row.id) }));
    }
  }
  console.log(JSON.stringify({ targets: targets.length, conflicts }));
  if (conflicts) process.exitCode = 1;
}

main().catch(() => { console.error("german_legacy.production_owner_read_failed"); process.exitCode = 1; });
