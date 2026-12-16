// Rebuild the two reviewed entries from read-only snapshots before publication.
// Never save the source documents. The resulting file contains hashes, short
// evidence anchors and reviewed Korean text. It grants no publication by itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { sha256Canonical as hash } from "@/lib/cloudflare/e2e/contracts";
import { spainSnapshotTables, hashSpainSnapshot, spainRemainingAliases, type SpainSnapshot } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { buildSpainRemainingSummary, inspectSpainRemainingSource, SpainRemainingReviewSchema,
  validateSpainRemainingAlias, validateSpainRemainingCore, type SpainRemainingEntry } from "@/lib/ingest/spain-remaining-review";
import { readSpainOfficialAdvisorySnapshot } from "../workers/async-pipeline/src/native-crawler";
import { select } from "./audit-germany-published-sources";

export const juneReviews = [
  {
    "id": "448fa96e-7514-4684-8c15-f1f40c135797",
    "versionId": "6d4b229a-5a59-5f36-a94f-36313f38d45a",
    "hj": 32109,
    "decision": "correct",
    "findings": [
      "선행 헌법소원은 각하됐다. 재판관 세 명의 회피가 인용된 범위는 별도 절차다."
    ],
    "orderKo": "스페인 헌법재판소 전원재판부는 헌법소원 제6762-2025호와 관련한 헌법재판소의 비정상적 기능 수행 여부를 판단하는 별도 절차에서 재판관 3인의 회피 신청을 인용했다. 이에 따라 발라게르, 사에스, 아르날도 재판관은 그 별도 절차의 심리에서 최종적으로 배제됐다.",
    "reasonAnchors": [
      "se estima justificada la solicitud de abstención",
      "la declaración de existencia de dolo o culpa grave"
    ],
    "opinionAnchors": [],
    "draft": {
      "koreanTitle": "헌법소원 각하에 관여한 재판관 3인의 국가배상 관련 별도 절차 회피 인용",
      "summary": {
        "coreSummary": [
          "스페인 헌법재판소 전원재판부는 헌법소원 제6762-2025호와 관련한 헌법재판소의 비정상적 기능 수행 여부를 판단하는 별도 절차에서 재판관 3인의 회피 신청을 인용했다.",
          "이에 따라 발라게르, 사에스, 아르날도 재판관은 그 별도 절차의 심리에서 최종적으로 배제됐다."
        ],
        "background": "청구인은 2026년 1월 8일 제4부가 자신의 헌법소원을 각하한 것이 유럽연합법을 위반했다고 주장했다. 청구인은 국가가 배상금을 지급할 경우 세 재판관이 그 금액을 국가에 상환하도록 이들의 고의 또는 중과실을 확인해 달라고 요청했다.",
        "caseStructure": "헌법소원을 각하한 세 재판관이 회피를 신청했다. 전원재판부는 이들이 해당 절차의 결과에 이해관계를 갖는지를 심사했다.",
        "implications": "청구가 받아들여지면 재판관 개인에게 상환 책임이 문제 될 수 있다는 점이 회피 사유를 인정한 근거였다.",
        "practicalNotes": "2026년 1월 8일의 헌법소원 각하와 6월 9일의 회피 결정을 구분해야 한다. 이번 결정은 국가배상 책임이나 재판관의 고의·중과실에 대한 판단을 담고 있지 않다.",
        "referencedProvisions": [
          {
            "jurisdiction": "Spain",
            "lawName": "Ley Orgánica del Poder Judicial",
            "article": "Artículo 219.10",
            "description": "사건에 대한 직접 또는 간접의 이해관계를 회피·기피 사유로 규정한다.",
            "confidence": "high"
          }
        ]
      }
    }
  },
  {
    "id": "23db1158-ec4f-4499-8000-cf4288f0a723",
    "versionId": "d818bb79-da4b-562d-ad65-c77e433ad0bb",
    "hj": 32110,
    "decision": "correct",
    "findings": [
      "회피 대상은 특정 사건이다. 재판소장 기피 신청은 심리 전 각하됐고 기록은 제1부로 돌아갔다."
    ],
    "orderKo": "스페인 헌법재판소 전원재판부는 세고비아노 재판관의 회피를 인정하고 헌법소원 제2807-2026호와 그에 딸린 모든 절차의 심리에서 해당 재판관을 최종적으로 배제했다. 콘데펌피도 헌법재판소장에 대한 기피 신청은 심리 전에 각하했다. 사건 기록을 헌법재판소 제1부(Sección Primera)에 돌려보냈다.",
    "reasonAnchors": [
      "estima justificada la causa de abstención formulada",
      "esta causa de recusación también resulta manifiestamente infundada"
    ],
    "opinionAnchors": [],
    "draft": {
      "koreanTitle": "헌법소원 제2807-2026호에서 재판관 회피 인용과 헌법재판소장 기피 신청의 심리 전 각하",
      "summary": {
        "coreSummary": [
          "스페인 헌법재판소 전원재판부는 세고비아노 재판관의 회피를 인정하고 헌법소원 제2807-2026호와 그에 딸린 모든 절차의 심리에서 해당 재판관을 최종적으로 배제했다.",
          "콘데펌피도 헌법재판소장에 대한 기피 신청은 심리 전에 각하했다.",
          "사건 기록을 헌법재판소 제1부(Sección Primera)에 돌려보냈다."
        ],
        "background": "청구인은 세고비아노 재판관 등이 대법원에서 근무하던 당시 이들을 상대로 진정을 제기했다. 진정 관련 조사를 종결한 결정에 불복한 행정소송이 각하되자 대법원의 관련 재판들을 대상으로 헌법소원을 제기했다.",
        "caseStructure": "세고비아노 재판관은 자신을 상대로 한 진정의 처리와 관련된 사건이라는 이유로 회피를 신청했다. 청구인은 헌법재판소장에 대해서도 기피를 신청했다.",
        "implications": "전원재판부는 세고비아노 재판관의 직접적인 이해관계를 인정했다. 반면 헌법재판소장에 대해서는 이 사건과의 관련성이나 구체적인 이해관계를 뒷받침하는 근거가 명백히 부족하다고 판단했다.",
        "practicalNotes": "회피의 효력은 해당 사건과 그 부수 절차에 한정된다. 재판관의 직위는 유지되며 헌법소원 본안의 결론도 이 결정에서 정하지 않았다.",
        "referencedProvisions": [
          {
            "jurisdiction": "Spain",
            "lawName": "Ley Orgánica del Poder Judicial",
            "article": "Artículo 219.10",
            "description": "사건에 대한 직접 또는 간접의 이해관계를 회피·기피 사유로 규정한다.",
            "confidence": "high"
          }
        ]
      }
    }
  }
];

function snapshot(id: string, versionId?: string) {
  const keys = Object.keys(spainSnapshotTables) as (keyof SpainSnapshot)[];
  const sql = keys.map(k => {
    const [table,col] = spainSnapshotTables[k];
    const arg = col === "id" && k === "v" ? versionId : id;
    assert.ok(!arg || /^[a-f0-9-]{36}$/u.test(arg));
    const column = ["pr","out"].includes(k) ? "generation_id" : k === "a" ? "id" : "article_id";
    if(k === "pr" || k === "out") return "SELECT * FROM "+table+" WHERE "+column+" IN (SELECT generation_id FROM e2e_generations_v1 WHERE article_id='"+id+"') LIMIT 2";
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

export async function captureJune(input: typeof juneReviews[number]) {
  const review = SpainRemainingReviewSchema.parse(input);
  const {id,hj,versionId}=review;
  const snap=snapshot(id,versionId);
  const aliasId=spainRemainingAliases[hj];
  const alias=aliasId ? snapshot(aliasId) : null;
  if(alias) {
    validateSpainRemainingAlias(alias,aliasId,hj);
    const [row]=await select<{docs:number;fts:number}>("SELECT (SELECT count(*) FROM search_documents WHERE article_id='"+aliasId+"') docs,(SELECT count(*) FROM search_fts WHERE article_id='"+aliasId+"') fts","worldcons_search");
    assert.ok(row?.docs===0 && row.fts===0);
  }
  const {a,p,v,priorPolicy}=await validateSpainRemainingCore(snap,id,hj,versionId);
  assert.ok(!snap.gh && !priorPolicy && review.decision==="correct" && review.draft && review.reasonAnchors && review.opinionAnchors);
  const draft={...review.draft,reasonAnchors:review.reasonAnchors,opinionAnchors:review.opinionAnchors};
  const official=await readSpainOfficialAdvisorySnapshot(hj,{} as never,{includeDetailIdentity:true});
  assert.ok(!official.advisory && !official.explicitlyRestricted && official.candidate.metadata.dateBasis==="FECHA_REGISTRO");
  const source=await inspectSpainRemainingSource(hj,a,v,official,draft);
  assert.ok(source.mode==="exact-api" && source.identity.date==="2026-06-09T00:00:00.000Z");
  const summary=await buildSpainRemainingSummary(a,v,draft);
  const entry:SpainRemainingEntry={draft,evidence:{id,hj,versionId,versionRevision:Number(v.revision),publicationId:String(p.id),
    publicationRevision:Number(p.revision),priorGenerationId:null,priorPolicy,snapshots:await hashSpainSnapshot(snap),
    alias:alias ? {id:aliasId,snapshots:await hashSpainSnapshot(alias),search:{docs:0,fts:0}} : null,
    reviewHash:await hash(review),source,correctedSummaryHash:await hash(summary)}};
  return {entry,snap,alias,official};
}

async function main(){
  assert.deepEqual(process.argv.slice(2),["--remote"]);
  const entries:SpainRemainingEntry[]=[];
  for(const input of juneReviews){
    const {entry}=await captureJune(input);
    entries.push(entry);
    console.log(entry.evidence.hj,entry.evidence.correctedSummaryHash);
  }
  const ledgerHash=await hash(entries);
  await writeFile("docs/operations/worldcons-spain-june-review-20261216.json",JSON.stringify({ledgerHash,entries},null,2)+"\n",{flag:"wx"});
  console.log(ledgerHash);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  main().catch(e=>{console.error(String(e?.message).slice(0,250));process.exitCode=1;});
