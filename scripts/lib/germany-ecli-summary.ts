import { SummarySchema } from "@/lib/ai/schema";

export function reviewGermanEcliSummary(docket: string, previous: string) {
  const result = SummarySchema.parse(JSON.parse(previous));
  delete result.aiMetadata;
  const summary = result.summary;
  switch (docket) {
    case "2 BvR 79/21":
      result.koreanTitle = "독일 연방헌법재판소, 형사재판 관련 두 헌법소원 병합 및 심리 불수리";
      summary.background = "청구인은 포츠담 지방법원의 두 형사판결과 관련 연방대법원 결정들을 대상으로 헌법소원을 제기했다. 그중에는 법적 청문권 침해에 대한 이의신청(Anhörungsrüge)을 배척한 2020년 11월 4일자 결정도 포함됐다.";
      summary.caseStructure = "연방헌법재판소 제2부 제1소부는 2 BvR 79/21과 2 BvR 1766/21을 공동 결정을 위해 병합하고, 두 헌법소원을 전원일치로 심리 불수리했다.";
      summary.coreSummary = [
        "재판소는 두 소원에 근본적 헌법적 중요성이 없고, 인용 가능성도 없어 청구인의 권리 관철을 위해 수리할 필요가 없다고 보았다(이유 1항).",
        "청문권 침해에 대한 이의신청을 배척한 결정 자체로 독자적인 불이익이 생겨야 그 결정을 별도로 헌법소원으로 다툴 수 있다. 이 사건에서는 그 부분의 소원이 부적법했다(2~3항).",
        "첫 번째 형사절차의 나머지 결정들에 대해서는 기본권 침해 가능성이 드러나지 않거나 이유 제시가 부족했다. 두 번째 절차까지 앞선 권리침해가 이어졌다는 주장도 전제가 소명되지 않았다(4~6항).",
      ];
      summary.implications = "청문권 침해가 시정되지 않은 데 그친 경우에는 이의신청 배척 결정과 원래 청문권 침해가 있었다고 주장하는 결정을 구별하여 불복 대상을 정해야 한다.";
      summary.practicalNotes = "다투는 각 결정에 관하여 헌법상 권리 침해 가능성을 구체적으로 소명해야 한다.";
      summary.referencedProvisions.find(reference => reference.article === "§ 93b")!.description =
        "소부가 헌법소원의 수리를 거부할 수 있는 권한을 정한 규정";
      break;
    case "2 BvR 823/24":
      result.koreanTitle = "독일 연방헌법재판소, 재판관 기피신청 각하·소송구조 기각·헌법소원 심리 불수리";
      summary.caseStructure = "바이에른주 헌법재판소 서한과 주의회 결의가 직접 불복 대상이었고 주 선거법은 간접 불복 대상이었다. 연방헌법재판소 제2부 제2소부는 세 주문을 전원일치로 결정했다.";
      summary.coreSummary = [
        "발라벤슈타인·헤르텔 재판관에 대한 기피신청은 명백히 부적법하여 각하됐다. 헤르텔 재판관은 사건에 관여할 재판부 소속이 아니었고, 발라벤슈타인 재판관에 대해서는 편파성을 의심할 만한 사유가 제시되지 않았다(이유 1~4항).",
        "소송구조 신청은 충분한 인용 가능성이 없어 기각됐다(6항).",
        "헌법소원은 서한·결의·선거법이 위헌인 이유를 납득할 수 있게 밝히지 못해 명백히 부적법했고, 이에 따라 심리 불수리됐다(5항).",
      ];
      summary.implications = "명백히 부적법한 기피신청에 관해서는 해당 재판관의 직무상 의견을 받을 필요가 없고, 그 재판관도 기피신청 결정에 관여할 수 있다(1항).";
      summary.practicalNotes = "기피신청에서는 재판관의 사건 관여와 편파성 우려의 구체적 근거를, 헌법소원에서는 불복 대상별로 위헌 주장의 근거를 밝혀야 한다.";
      break;
    case "2 BvL 19/23":
      result.koreanTitle = "독일 연방헌법재판소, 2 BvL 19/23 위헌법률심판 제청 취하에 따른 절차 종결";
      summary.coreSummary = [
        "뮌헨 구법원(Amtsgericht München)은 2023년 7월 28일, 2021년 7월 1일자 독일 형법 제184b조 제1항 제1문 제1호 및 제2호가 기본법 제2조 제2항 및 제12조와 양립하는지에 관한 위헌법률심판을 제청했다.",
        "제청 법원이 신청을 취하하자 연방헌법재판소 제2부는 절차 종결을 결정했다(이유 1항). 해당 형법 조항의 위헌 여부에 대한 본안 판단은 없었다.",
      ];
      summary.background = "뮌헨 구법원은 형사재판을 정지하고 아동 성착취물 관련 형법 규정의 합헌성 문제를 제청했다.";
      summary.caseStructure = "구체적 규범통제에서 제청 법원의 신청 취하에 따른 절차 종결 결정이다.";
      summary.implications = "이번 결정으로 해당 규정의 합헌성에 관한 본안 판단은 이루어지지 않았다.";
      summary.practicalNotes = "재판소는 제청 법원의 취하를 절차 종결 사유로 삼았으며 2017년 11월 21일자 2 BvF 1/13 결정을 인용했다.";
      summary.referencedProvisions[0].description = "아동 성착취물의 배포 및 공중 접근 제공 등과 관련된 처벌 규정";
      summary.referencedProvisions[1].description = "생명과 신체의 완전성 및 신체의 자유를 보장하는 규정";
      result.entities.find(entity => entity.normalizedName === "Amtsgericht München")!.name = "뮌헨 구법원";
      break;
    case "2 BvC 48/23":
      summary.coreSummary[1] = "재판부는 2024년 6월 14일자 주심 재판관 서면에서 제시한 사유를 따랐다.";
      summary.caseStructure = "청구인은 연방의회 결정을 다투었다. 제2부 재판관 8인은 청구인의 답변이 주심 재판관 서면에 따른 평가를 바꿀 근거가 되지 않고 추가 제출기한 연장도 필요하지 않다고 보아 전원일치로 각하했다.";
      summary.implications = "공개 결정문은 연방헌법재판소법 제24조 제2문에 따라 주심 재판관 서면에 담긴 구체적인 사유를 다시 기재하지 않았다.";
      summary.practicalNotes = "결정문에서 확인되는 절차는 주심 재판관의 서면 통지, 청구인의 의견 제출, 추가 기한 연장의 필요성 검토이다.";
      break;
    case "1 BvR 1710/24":
      result.koreanTitle = "독일 연방헌법재판소, 면접교섭 절차 지연에 관한 헌법소원 심리 불수리";
      summary.coreSummary = [
        "재판소는 실효적 권리구제청구권 침해 가능성이 충분히 소명되지 않아 헌법소원을 심리 불수리했다. 이에 따라 임시명령 신청은 판단 대상이 없어졌다(사무규칙 제40조 제3항).",
        "면접교섭 사건에서는 시간 경과가 사실상 결과를 좌우할 수 있어 특별한 주의가 필요하다. 이 소원은 양측의 절차상 행동을 고려한 쾰른 고등법원의 이유가 헌법상 기준에 어긋나는 이유를 구체적으로 밝히지 못했다(이유 10~12항).",
        "청구인이 상대방의 기피신청서를 제출하지 않아 지연을 법원에 귀속할 수 있는지 판단할 수 없었다. 기피신청에도 불구하고 심문을 진행해야 할 긴급성과 기존 임시 면접교섭 결정의 집행 가능성 간 관계도 충분히 설명되지 않았다(13~15항).",
      ];
      summary.background = "이혼한 부모 사이에 두 자녀의 면접교섭 분쟁이 계속됐다. 가정법원은 2023년 1월 격주 주말 면접교섭을 임시로 정했으나 3월부터 교섭이 중단됐다. 양측의 기일 변경과 어머니의 법관기피신청 등이 이어지자 아버지는 절차 신속화를 신청했다.";
      summary.caseStructure = "쾰른 고등법원이 가사절차법 제155c조에 따른 신속화 항고를 배척하자 청구인은 헌법소원과 임시명령을 신청했다. 연방헌법재판소 제1부 제2소부는 전원일치로 헌법소원을 심리 불수리했다.";
      summary.implications = "재판소는 개별 사건에서 절차의 성질, 당사자에게 미치는 영향, 난이도와 당사자의 절차상 행동 등을 종합해 기간의 적정성을 평가한다는 기준을 재확인했다.";
      summary.practicalNotes = "절차 지연을 다투는 헌법소원은 하급심이 판단한 지연 원인에 구체적으로 대응하고, 판단에 필요한 소송기록을 제출해야 한다.";
      summary.referencedProvisions.push({
        jurisdiction: "DE", lawName: "GOBVerfG", article: "§ 40 Abs. 3",
        description: "헌법소원 불수리에 따라 임시명령 신청이 판단 대상을 잃는다는 규정", confidence: "high",
      });
      result.tags = result.tags.map(tag => tag === "헌법소원 각하" ? "헌법소원 불수리" : tag);
      break;
    case "2 BvL 13/23":
      return null;
    default:
      throw Error("german_ecli.unreviewed_docket");
  }
  return result;
}
