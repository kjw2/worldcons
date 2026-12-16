import type { SummarySchemaOutput } from "@/lib/ai/schema";
import { germanNonAcceptance } from "@/lib/ingest/bverfg-docket";

// The only editable input is the exact, still unpublished Gateway draft. No
// operator-supplied prose. The title, operative part and grounds are sealed together.
export const heldDraftHash = "fe4a4f903a969b6717e893b798ef2eadca2bae79e093f625ab04fff180d5bd1b";
export function correctHeldGermanDraft(draft: SummarySchemaOutput, body: string): SummarySchemaOutput {
  if (!germanNonAcceptance(body) ||
      !body.includes("Sie ist teilweise unzulässig (1) und im Übrigen offensichtlich unbegründet (2).") ||
      !body.includes("Willkürlich ist die gegenteilige Annahme des Oberlandesgerichts aber nicht.") ||
      !body.includes("1 BvR 548/26") || !body.includes("ECLI:DE:BVerfG:2026:rk20261021.1bvr054826"))
    throw Error("de_terminology.grounds_changed");
  return {
    ...draft,
    koreanTitle: "독일 연방헌법재판소, 혼인계약의 재산증가분 정산 배제와 조정 담당 법관의 제척에 관한 헌법소원 불수리",
    summary: {
      ...draft.summary,
      coreSummary: [
        "독일 연방헌법재판소 제1재판부 제3지정재판부는 2026년 10월 21일 헌법소원(1 BvR 548/26)을 심판 대상으로 받아들이지 않았다. 청구의 일부는 부적법하고 나머지는 명백히 이유가 없다고 보았다.",
        "계약 당시 임신은 협상력 불균형을 시사하지만, 청구인의 경제적 여건과 교육 수준 등을 살펴 불균형이 인정되지 않는다고 본 고등법원의 판단은 기본권을 침해하지 않았다.",
        "조정 담당 법관이 했던 절차상 조치가 제척 사유에 해당한다고 볼 여지가 있어도, 이 사건에서 이를 부정한 고등법원의 해석이 자의적이거나 법정법관의 보장을 근본적으로 오해한 것은 아니라고 보았다.",
      ],
      background: "청구인은 혼인 직전 임신 중에 공증을 거쳐 부부별산제를 약정했다. 이혼 후 혼인 중 증가한 재산의 정산을 요구하며 약정의 효력을 다퉜다. 항소심에서 조정을 맡았으나 조정기일이 열리지 않은 채 절차가 끝난 법관이 이후 같은 사건의 재판장을 맡았다.",
      caseStructure: "1심이 정산 청구를 배척하고 프랑크푸르트 고등법원도 이를 받아들이지 않자 청구인은 두 재판에 대해 헌법소원을 냈다. 연방헌법재판소는 1심 재판에 대한 청구와 기본권 침해 주장을 충분히 설명하지 못한 부분을 부적법하다고 보았다. 나머지 부분도 명백히 이유가 없어 연방헌법재판소법 제93a조 제2항의 수리 요건을 충족하지 못한다고 판단했다.",
      implications: "임신 중 체결한 혼인계약은 법원이 더 면밀히 살펴야 한다. 이 사건에서는 혼인하지 않아도 생활이 보장될 것이라는 합리적 기대 등 개별 사정을 고려했다.",
      practicalNotes: "민사소송법 제41조 제8호에 따른 제척 사유의 해석과 기본법 제101조 제1항 제2문 위반 여부를 구분했다. 재판소는 이 사건에서 고등법원이 제척을 부정한 판단의 헌법적 한계를 심사했다.",
    },
    entities: draft.entities.map(e => e.name === "혼전 재산분할 계약"
      ? {...e,name:"혼인 전 부부별산제 약정",normalizedName:"혼인 전 부부별산제 약정"} : e),
  };
}
