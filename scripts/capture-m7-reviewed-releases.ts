// Read-only before release. Only digests and case identifiers leave memory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { spainSnapshotTables, hashSpainSnapshot, type SpainSnapshot } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";

export const reviews = [
  {"id":"34d90bf4-ee77-4df6-b4d8-3357fc32528e","version":"834784c4-e544-5f08-a26c-edcaa62ad325","number":"2026-1233 QPC","day":"2026-11-20","context":"CONSTEXT000055127821","ecli":"ECLI:FR:CC:2026:2026.1233.QPC","search":null},
  {"id":"16b4fc11-d9cc-4e5b-b8e5-acf687ab760e","version":"e5921576-ba25-577c-a51b-8217d60fef1e","number":"2026-335 L","day":"2026-10-08","context":"CONSTEXT000054998626","ecli":"ECLI:FR:CC:2026:2026.335.L","search":null},
  {"id":"0e25c3b4-3449-46b5-9270-fd0e37f9e4b7","version":"c1535ad7-e42a-5add-afa7-b977d3e1225c","number":"2026-1223 QPC","day":"2026-10-01","context":"CONSTEXT000054952966","ecli":"ECLI:FR:CC:2026:2026.1223.QPC","search":null},
  {"id":"1deeea2e-776f-43fe-85cd-e4dfc266e336","version":"76c910f2-7764-5828-aa7d-370408317069","number":"2026-169 ORGA","day":"2026-10-08","context":"CONSTEXT000054998622","ecli":"ECLI:FR:CC:2026:2026.169.ORGA","search":null},
  {"id":"9d750a2f-5263-4c48-ba56-e4e65b78ad12","version":"7c4c4f31-ffb6-50ff-ae1b-b449c8190be0","number":"2026-16 LOM","day":"2026-10-08","context":"CONSTEXT000054998623","ecli":"ECLI:FR:CC:2026:2026.16.LOM","search":null},
  {"id":"e5aaaa08-86a8-466e-80b9-ac9d56fab0aa","version":"8cf45fff-c9b9-536f-adee-8c97527b7c4a","number":"2026-910-1 DR DC","day":"2026-08-14","context":"CONSTEXT000054952974","ecli":"ECLI:FR:CC:2026:2026.910.1.DR.DC","search":null},
  {"id":"9b89e68e-7721-49ef-9dcb-d171360b9a20","version":"06890d7f-fb07-5cec-a69f-2a33189c9b3d","number":"2026-910-2 DR DC","day":"2026-08-14","context":"CONSTEXT000054952975","ecli":"ECLI:FR:CC:2026:2026.910.2.DR.DC","search":null},
  {"id":"ea4f85fe-63d8-49ef-adab-ce7cf4e9cea2","version":"ed91c558-25a7-5963-adab-8c9171a603d7","number":"2026-15 LOM","day":"2026-08-06","context":"CONSTEXT000054952967","ecli":"ECLI:FR:CC:2026:2026.15.LOM","search":null},
  {"id":"a77ded64-bb65-4903-ade6-c264dfa3253b","version":"8f5b8c84-ef19-57da-a62c-5db9918e78a0","number":"2026-9 LP","day":"2026-07-09","context":"CONSTEXT000054617308","ecli":"ECLI:FR:CC:2026:2026.9.LP","search":null},
  {"id":"f8da0812-905b-416d-be18-8cd00afebb6f","version":"c3294e3d-0dda-5e3b-a537-4a66c34c0a48","number":"2026-7 RIP","day":"2026-06-17","context":"CONSTEXT000054293154","ecli":"ECLI:FR:CC:2026:2026.7.RIP","search":null},
  {"id":"10c1428f-0f4e-4656-a2fa-2fedb53bd7f2","version":"62412d1f-936d-5bcf-ae7a-5f808966dce2","number":"1 BvQ 68/26","day":"2026-11-19","context":null,"ecli":"ECLI:DE:BVerfG:2026:qk20261119.1bvq006826","search":{"job":"372e6862-eb9e-46e0-81cb-57d3a6eb103b","fence":"1","completed":"2026-12-15T21:13:34.946Z","hash":"9c9b0cd35560b3daa3029e2d957cc4ceb1e308161c0ca528fd19c9ee338298d3"}},
  {"id":"c89f38a4-9e43-4981-8657-68c3661d2428","version":"9906df5e-f628-504c-afd2-ed8086b9879f","number":"1 BvR 548/26","day":"2026-10-21","context":null,"ecli":"ECLI:DE:BVerfG:2026:rk20261021.1bvr054826","search":{"job":"b849de84-6a9f-4b1a-83ec-9caec2fcf8f2","fence":"1","completed":"2026-12-16T01:18:29.291Z","hash":"9b72e11f68940fc9810a59b1f7f05a63e7b350b65c7bf92d2aaa07e11dd10c76"}},
];

export function snapshot(id: string, versionId?: string) {
  const keys = Object.keys(spainSnapshotTables) as (keyof SpainSnapshot)[];
  const sql = keys.map(k => {
    const [table,col] = spainSnapshotTables[k];
    const arg = col === "id" && k === "v" ? versionId : id;
    assert.ok(!arg || /^[a-f0-9-]{36}$/u.test(arg));
    const column = ["pr","out"].includes(k) ? "generation_id" : k === "a" ? "id" : "article_id";
    const current="SELECT generation_id FROM e2e_generation_heads_v1 WHERE article_id='"+id+"'";
    if(k==="pr" || k==="out" || k==="g")
      return "SELECT * FROM "+table+" WHERE generation_id IN ("+current+") LIMIT 2";
    if(k==="ev") return "SELECT * FROM "+table+" WHERE approval_key IN (SELECT approval_key FROM e2e_generations_v1 WHERE generation_id IN ("+current+")) LIMIT 2";
    return "SELECT * FROM "+table+" WHERE "+column+"='"+id+"'"+(k==="v" && versionId ? " AND id='"+versionId+"'" : "")+" LIMIT 2";
  });
  const res = JSON.parse(execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js","d1","execute",
    "worldcons_core","--remote","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql.join(";")],
    {encoding:"utf8",windowsHide:true,timeout:90000,maxBuffer:8*1024*1024}));
  assert.equal(res.length,keys.length);
  return Object.fromEntries(keys.map((k,i)=>{
    const out=res[i];
    assert.ok(out.success && !out.meta.rows_written && !out.meta.changed_db && out.results.length<=1,k);
    return [k,out.results[0]??null];
  })) as SpainSnapshot;
}


async function main() {
  assert.deepEqual(process.argv.slice(2),["--remote"]);
  const entries=[];
  for(const t of reviews) {
    const snap=snapshot(t.id,t.version);
    const {a,v,p,h,h4,gh,g,pr,catalog}=snap;
    assert.ok(a && v && p && h && !catalog && v.id===t.version && h.current_version_id===v.id &&
      (!h4 || h4.current_version_id===v.id) && p.version_id===v.id && p.state==="published",t.number);
    assert.ok(!gh || (g?.expected_version_id===v.id && pr?.state==="completed_verified"),t.number);
    assert.ok(String(v.cleaned_text).replace(/\s/gu,"").includes(t.ecli),t.number);
    const hashes=await hashSpainSnapshot(snap);
    entries.push({...t,hashes});
    console.log(t.number,Number(v.revision),Number(p.revision),g?.generation_seq??0);
  }
  const seal=await sha256Canonical(entries);
  await writeFile("docs/operations/worldcons-m7-reviewed-releases-20261216.json",JSON.stringify({seal,entries},null,2)+"\n",{flag:"wx"});
  console.log(seal);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  main().catch(e=>{console.error(e.message.slice(0,240));process.exitCode=1;});
