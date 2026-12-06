import type { SummarySchemaOutput } from "@/lib/ai/schema";

export const peppSummary: SummarySchemaOutput = {
  koreanTitle: "독일 연방헌법재판소, ECB 팬데믹 긴급매입프로그램 관련 권한쟁의·헌법소원 각하",
  originalTitle: "Beschluss vom 14. Oktober 2026",
  summary: {
    coreSummary: [
      "독일 연방헌법재판소 제2부는 2026년 10월 14일 권한쟁의심판(2 BvE 7/20)과 헌법소원(2 BvR 420/21)을 병합하고, 두 사건을 부적법 각하했다. 신청인과 청구인들의 필요비용 상환 신청도 받아들이지 않았다.",
      "연방의회 AfD 교섭단체가 자기 권리의 침해를 주장한 부분에는 행사할 수 있는 기관법상 권리가 제시되지 않았다. 연방의회의 예산상 총괄책임 침해 주장 및 담보 요건 완화 조치에 관한 헌법소원 부분에서도 해당 신청·소원 적격이 인정되지 않았다.",
      "나머지 주장에는 명백하고 구조적으로 중대한 권한유월 또는 통화적 재정지원 금지 위반을 뒷받침할 구체적인 소명이 부족했다. 재판부는 각 청구의 적법요건을 판단했다.",
    ],
    referencedProvisions: [
      { jurisdiction: "Germany", lawName: "독일 기본법 (GG)", article: "Art. 94 Abs. 1 Nr. 1", description: "헌법기관의 권리·의무를 다투는 권한쟁의심판의 근거", confidence: "high" },
      { jurisdiction: "Germany", lawName: "연방헌법재판소법 (BVerfGG)", article: "§ 64 Abs. 1", description: "권한쟁의심판에서 신청인이 주장해야 하는 권리 침해 또는 직접적 위험", confidence: "high" },
      { jurisdiction: "Germany", lawName: "독일 기본법 (GG)", article: "Art. 38 Abs. 1 Satz 1", description: "헌법소원에서 주장된 선거권과 민주적 자기결정권의 근거", confidence: "high" },
      { jurisdiction: "EU", lawName: "유럽연합기능조약 (AEUV)", article: "Art. 123 Abs. 1", description: "통화적 국가재정지원 금지에 관한 신청인과 청구인 주장의 근거", confidence: "high" },
      { jurisdiction: "Germany", lawName: "연방헌법재판소법 (BVerfGG)", article: "§ 34a Abs. 3", description: "이 사건의 필요비용 상환 신청에 적용된 재량 규정", confidence: "high" },
    ],
    background: "유럽중앙은행은 코로나19 팬데믹에 대응하여 긴급매입프로그램(PEPP)을 도입하고 담보 요건을 일시 완화했다. 연방의회 AfD 교섭단체와 헌법소원 청구인들은 이 조치들이 유럽중앙은행의 권한을 넘거나 통화적 국가재정지원 금지에 위배된다고 보았다. 이들은 독일 연방정부와 연방의회가 통합책임에 따라 시정 조치를 취하지 않았다고 주장했다.",
    caseStructure: "연방의회 교섭단체가 제기한 권한쟁의심판과 개인들이 제기한 헌법소원을 병합했다. 독일 연방은행의 매입 참여 중단과 보유 채권 매각에 관한 요구는 별도의 판단을 요하지 않는 제안으로 보았다. 주문에서 권한쟁의심판 신청과 헌법소원을 각하하고 필요비용 상환 신청을 거절했다.",
    implications: "권한유월 주장을 적법하게 제기하려면 명백하고 구조적으로 중대한 권한 위반의 가능성을 구체적으로 소명해야 한다. 결정 요지는 권한에 관한 주요 행위자들의 논거를 함께 살피고, 통합책임을 지는 헌법기관이 해당 조치와 그 권한 근거를 실질적으로 심의한 경위에 비중을 두어야 한다고 설명한다.",
    practicalNotes: "주문은 절차적 각하다. 비용 상환은 연방헌법재판소법 제34a조 제3항에 따른 재량 판단이며, 재판부는 예외적으로 상환을 명할 사정이 없다고 보았다.",
  },
  entities: [
    { name: "Bundesverfassungsgericht", type: "court", normalizedName: "독일 연방헌법재판소" },
    { name: "Europäische Zentralbank", type: "institution", normalizedName: "유럽중앙은행" },
    { name: "Deutscher Bundestag", type: "institution", normalizedName: "독일 연방의회" },
    { name: "Bundesregierung", type: "institution", normalizedName: "독일 연방정부" },
    { name: "Deutsche Bundesbank", type: "institution", normalizedName: "독일 연방은행" },
    { name: "AfD-Fraktion im Deutschen Bundestag", type: "party", normalizedName: "독일 연방의회 AfD 교섭단체" },
    { name: "Pandemic Emergency Purchase Programme", type: "topic", normalizedName: "팬데믹 긴급매입프로그램" },
    { name: "Organstreitverfahren", type: "procedure", normalizedName: "권한쟁의심판" },
    { name: "Verfassungsbeschwerde", type: "procedure", normalizedName: "헌법소원" },
    { name: "Ultra-vires", type: "doctrine", normalizedName: "권한유월" },
  ],
  tags: ["유럽중앙은행", "PEPP", "권한유월", "통합책임", "통화적 국가재정지원", "적법요건"],
  categories: ["헌법재판", "유럽연합법", "통화정책"],
  riskFlags: [],
};

export const adoptionDissent =
  "오트·아이페르트·메슬링 재판관은 결론과 이유 모두에 반대하는 별개의견을 냈다. 이들은 약한 효력의 성년입양에서 출생성을 가족성으로 사용해 온 피입양자가 장기간의 성 사용이나 자녀와의 동일한 성 등 인격권상 특별한 사정이 있어도 그 성을 단독으로 유지할 수 없게 한 구 민법이 일반적 인격권에 위배된다고 보았다. 복성은 입양자의 신청에 의존하므로 피입양자의 권리 침해를 완화하지 못하며, 새로 형성된 부모·자녀 관계를 성으로 드러내려는 공익만으로 그 제한을 정당화할 수 없다고 판단했다.";
