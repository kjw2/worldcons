import assert from "node:assert/strict";
import test from "node:test";
import { validateSpainShortAutoSource } from "../lib/ingest/spain-short-source";
import {
  crawlNativeStageCandidate,
  type NativeCrawlerBindings,
  type NativeStageCandidate,
} from "../workers/async-pipeline/src/native-crawler";

const officialUrl = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32148";
const now = new Date("2026-12-03T09:00:00.000Z");
const robots = "User-agent: *\nAllow: /\nCrawl-delay: 0";
const requiredSections = [
  "RESOLUCIONES_ANTECEDENTES",
  "RESOLUCIONES_FUNDAMENTOS",
  "RESOLUCIONES_DICTAMEN",
] as const;

// Synthetic prose only. No source judgment text is copied into this fixture.
function shortPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ID: 32148,
    TIPO_RESOLUCION: "AUTO",
    NUMERO_RESOLUCION: 55,
    ANNO_RESOLUCION: 2026,
    FECHA_REGISTRO: "22/09/2026 0:00:00",
    FECHA_FIRMA: "22 de septiembre de 2026",
    CONTENIDO_IRRELEVANTE_PARA_INTERNET: false,
    ECLI: null,
    RESOLUCIONES_ANTECEDENTES: [{
      TEXTO: "<p>La parte solicitante presentó un escrito identificado en el expediente de prueba y fue emplazada para aportar sus observaciones. La documentación recibida describe los antecedentes necesarios para resolver la petición.</p>",
    }],
    RESOLUCIONES_FUNDAMENTOS: [{
      TEXTO: "<p>La sala examina los antecedentes incorporados al expediente y expresa las razones procesales que sustentan la decisión. La motivación se conserva íntegramente en esta sección de la resolución.</p>",
    }],
    RESOLUCIONES_DICTAMEN: [{
      TEXTO: "<p>La sala acuerda archivar la petición descrita en los antecedentes y comunicar la resolución a las partes personadas. Incorpórese la constancia de comunicación al expediente.</p>",
    }],
    ...overrides,
  };
}

function malformedSectionPayload(section: (typeof requiredSections)[number], value: unknown) {
  const payload = shortPayload({ [section]: value });
  const other = requiredSections.find((name) => name !== section)!;
  const entries = payload[other] as Array<{ TEXTO: string }>;
  // Keep the remaining real text above 500 but below 2000. A missing/malformed
  // section must be rejected for its structure, not merely for a low total length.
  entries[0].TEXTO += "<p>La documentación adicional mantiene las razones de la decisión y las actuaciones registradas.</p>".repeat(7);
  return payload;
}

function candidate(metadata: Record<string, unknown> = {}): NativeStageCandidate {
  return {
    sourceKey: "es-tribunal-constitucional",
    url: officialUrl,
    title: "AUTO 55/2026",
    publishedAt: "2026-09-22T00:00:00.000Z",
    contentType: "order",
    metadata: {
      hjId: "32148",
      caseNumber: "55/2026",
      resolutionType: "AUTO",
      collection: {},
      ...metadata,
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function flags(result: Awaited<ReturnType<typeof crawlNativeStageCandidate>>) {
  return object(result.candidate.metadata.collection);
}

function reviewReason(result: Awaited<ReturnType<typeof crawlNativeStageCandidate>>) {
  const review = result.candidate.metadata.review;
  return review && typeof review === "object" ? (review as Record<string, unknown>).reason : undefined;
}

function response(body: string, status = 200, contentType = "text/html") {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

const noDatabase = {
  prepare(_sql: string): never {
    throw new Error("A source fetch must not query or mutate Core/Ingest.");
  },
  async batch(_statements: unknown[]): Promise<never> {
    throw new Error("A source fetch must not submit a database batch.");
  },
};
const bindings: NativeCrawlerBindings = {
  WORLDCONS_CORE: noDatabase,
  WORLDCONS_INGEST: noDatabase,
  WORLDCONS_RAW: {
    async put(_key: string, _value: Uint8Array): Promise<never> {
      throw new Error("This JSON source probe must not write an artifact.");
    },
  },
};

async function crawl(payload: Record<string, unknown>, item = candidate()) {
  const requests: string[] = [];
  const originalNow = Date.now;
  let tick = 0;
  // Preserve source throttling behavior without spending real seconds in offline tests.
  Date.now = () => now.getTime() + tick++ * 10_000;
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (/\/(?:HJ\/)?Resolucion\/Api\/json\/\d+$/.test(url)) {
        return response(JSON.stringify(payload), 200, "application/json");
      }
      if (/\/HJ\/es\/Resolucion\/Show\/\d+$/.test(url)) {
        return response("<html><main>No detail heading is available in this fixture.</main></html>", 404);
      }
      throw new Error("Unexpected network request: " + url);
    };
    const result = await crawlNativeStageCandidate(structuredClone(item), bindings, { fetch: fetcher, now });
    return { result, requests };
  } finally {
    Date.now = originalNow;
  }
}

function assessment(
  payload = shortPayload(),
  overrides: Partial<Parameters<typeof validateSpainShortAutoSource>[0]> = {},
) {
  return validateSpainShortAutoSource({
    payload,
    requestedHjId: "32148",
    candidateUrl: officialUrl,
    dateValidationOk: true,
    decisionDate: "2026-09-22",
    // This helper test concerns identity/shape. Native tests below exercise real HTML cleaning.
    cleanHtml: (text) => text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    ...overrides,
  });
}

test("short AUTO collection accepts current official identity without requiring ECLI or votes", async () => {
  const payload = shortPayload();
  assert.equal(payload.ECLI, null);
  assert.equal(payload.RESOLUCIONES_VOTOS_PARTICULARES, undefined);
  const { result, requests } = await crawl(payload);
  assert.equal(result.status, 200);
  assert.equal(result.fetched, true);
  assert.ok(result.text.length > 300 && result.text.length < 2_000);
  assert.match(result.text, /La parte solicitante presentó/);
  assert.match(result.text, /La sala examina los antecedentes/);
  assert.match(result.text, /La sala acuerda archivar/);
  assert.doesNotMatch(result.text, /<p>|<\/p>/);
  assert.notEqual(result.text, result.candidate.title + "\n" + officialUrl);
  assert.equal(result.candidate.metadata.ecli, undefined);
  assert.equal(result.candidate.publishedAt, "2026-09-22T00:00:00.000Z");
  assert.equal(result.candidate.contentType, "order");
  assert.equal(flags(result).sourceUrlVerified, true);
  assert.equal(flags(result).strictSourceTextAvailable, true);
  assert.equal(flags(result).sourceTextAvailable, true);
  assert.equal(flags(result).publishable, true);
  assert.equal(reviewReason(result), undefined);
  assert.equal(requests.filter((url) => url.includes("/Resolucion/Api/json/")).length, 1);
  const quality = object(result.candidate.metadata.sourceTextQuality);
  assert.equal(quality.policy, "spain-hj-short-auto-v1");
  assert.equal(quality.accepted, true);
  assert.equal(quality.cleanedTextLength, result.text.length);
  assert.equal("text" in quality, false, "source quality evidence must not duplicate the body");
});

test("short AUTO collection preserves optional separate votes and decodes official HTML", async () => {
  const vote = "La opinión separada conserva una explicación propia de la decisión y expone de forma completa sus razones adicionales.";
  const payload = shortPayload({
    RESOLUCIONES_ANTECEDENTES: [{ TEXTO: "<p>Las partes &amp; sus representantes aportaron los documentos y las observaciones suficientes para describir los antecedentes de esta petición.</p>" }],
    RESOLUCIONES_VOTOS_PARTICULARES: [{ TEXTO: "<p>" + vote + "</p>" }],
  });
  const { result } = await crawl(payload);
  assert.equal(flags(result).sourceTextAvailable, true);
  assert.match(result.text, /Las partes & sus representantes/);
  assert.ok(result.text.endsWith(vote));
  assert.equal(flags(result).publishable, true);
});

test("short source identity requires the URL, requested HJ id and response ID to agree", async (t) => {
  const cases: Array<{ name: string; payload: Record<string, unknown>; item: NativeStageCandidate }> = [
    { name: "response belongs to another HJ document", payload: shortPayload({ ID: 32149 }), item: candidate() },
    { name: "metadata request differs from canonical URL", payload: shortPayload({ ID: 32149 }), item: candidate({ hjId: "32149" }) },
    { name: "URL differs from request and response", payload: shortPayload(), item: { ...candidate(), url: officialUrl.replace("32148", "32149") } },
  ];
  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const { result } = await crawl(entry.payload, entry.item);
      assert.equal(flags(result).sourceTextAvailable, false);
      assert.equal(flags(result).publishable, false);
      assert.equal(reviewReason(result), "strict_source_text_gate_failed");
      assert.ok(result.text.length < 200, "a rejected short source must retain the metadata-only fallback");
    });
  }
});

test("short source helper rejects unsafe or coerced identifiers and unsupported resolution types", async (t) => {
  const cases: Array<{ name: string; field: string; value: unknown }> = [
    { name: "missing response ID", field: "ID", value: undefined },
    { name: "zero response ID", field: "ID", value: 0 },
    { name: "negative response ID", field: "ID", value: -32148 },
    { name: "unsafe response ID", field: "ID", value: Number.MAX_SAFE_INTEGER + 1 },
    { name: "exponent string response ID", field: "ID", value: "3.2148e4" },
    { name: "object response ID", field: "ID", value: { id: 32148 } },
    { name: "array response ID", field: "ID", value: [32148] },
    { name: "object resolution number", field: "NUMERO_RESOLUCION", value: { number: 55 } },
    { name: "fractional resolution number", field: "NUMERO_RESOLUCION", value: 55.5 },
    { name: "exponent string resolution number", field: "NUMERO_RESOLUCION", value: "5.5e1" },
    { name: "object resolution year", field: "ANNO_RESOLUCION", value: { year: 2026 } },
    { name: "exponent string resolution year", field: "ANNO_RESOLUCION", value: "2.026e3" },
    { name: "different resolution year", field: "ANNO_RESOLUCION", value: 2025 },
    { name: "SENTENCIA is outside the short AUTO policy", field: "TIPO_RESOLUCION", value: "SENTENCIA" },
    { name: "DECLARACION is outside the short AUTO policy", field: "TIPO_RESOLUCION", value: "DECLARACION" },
    { name: "object resolution type", field: "TIPO_RESOLUCION", value: { type: "AUTO" } },
  ];
  for (const entry of cases) {
    await t.test(entry.name, () => {
      const checked = assessment(shortPayload({ [entry.field]: entry.value }));
      assert.equal(checked.accepted, false);
      assert.ok(checked.reason);
    });
  }
  const strings = assessment(shortPayload({ ID: "32148", NUMERO_RESOLUCION: "55", ANNO_RESOLUCION: "2026" }));
  assert.equal(strings.accepted, true, "decimal string fields are a supported official JSON representation");
});

test("short source preserves the shared 500-character floor and the existing 2000-character path", () => {
  const withLength = (length: number) => {
    const pieces = [
      "Se conservan los antecedentes de la petición y los documentos presentados por las partes.",
      "La sala expone las razones procesales que permiten resolver esta petición.",
      "Se acuerda comunicar la resolución a todas las partes y conservarla en el expediente.",
    ];
    const extra = length - pieces.join("\n\n").length;
    assert.ok(extra > 0);
    pieces[1] += " La motivación continúa con razones verificables.".repeat(100).slice(0, extra - 1) + ".";
    return shortPayload(Object.fromEntries(requiredSections.map((section, index) => [
      section, [{ TEXTO: pieces[index] }],
    ])));
  };
  const below = assessment(withLength(499));
  assert.equal(below.accepted, false);
  assert.equal(below.reason, "below_minimum_length");
  for (const length of [500, 1999]) {
    const accepted = assessment(withLength(length));
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.cleanedTextLength, length);
  }
  const existing = assessment(withLength(2000));
  assert.equal(existing.accepted, false);
  assert.equal(existing.reason, "legacy_length_path");
});

test("short source helper requires current successful calendar-date validation and official HJ origin", async (t) => {
  const cases: Array<{ name: string; input: Partial<Parameters<typeof validateSpainShortAutoSource>[0]> }> = [
    { name: "fresh date validation is false", input: { dateValidationOk: false } },
    { name: "decision date is missing", input: { decisionDate: undefined } },
    { name: "decision date is an impossible calendar date", input: { decisionDate: "2026-02-31" } },
    { name: "decision date has a different year", input: { decisionDate: "2025-09-22" } },
    { name: "candidate is on a different official country's host", input: { candidateUrl: "https://www.conseil-constitutionnel.fr/decision/2026/32148.htm" } },
    { name: "candidate is on a lookalike host", input: { candidateUrl: "https://hj.tribunalconstitucional.es.example.com/HJ/es/Resolucion/Show/32148" } },
  ];
  for (const entry of cases) {
    await t.test(entry.name, () => assert.equal(assessment(shortPayload(), entry.input).accepted, false));
  }
});

test("short source requires every substantive section after the real native HTML cleaner", async (t) => {
  for (const section of requiredSections) {
    for (const [name, value] of [
      ["missing", undefined],
      ["empty array", []],
      ["empty text", [{ TEXTO: "" }]],
      ["markup and executable content only", [{ TEXTO: "<script>ignored()</script><style>p{display:block}</style><p>&nbsp;</p>" }]],
      ["placeholder", [{ TEXTO: "Sin contenido" }]],
    ] as const) {
      await t.test(section + ": " + name, async () => {
        const { result } = await crawl(malformedSectionPayload(section, value));
        assert.equal(flags(result).sourceTextAvailable, false);
        assert.equal(flags(result).publishable, false);
        assert.equal(reviewReason(result), "strict_source_text_gate_failed");
      });
    }
  }
});

test("malformed short section entries are rejected without coercion or crawler exceptions", async (t) => {
  const malformed = [
    null,
    { TEXTO: null },
    { TEXTO: { text: "Unexpected object" } },
    { TEXTO: ["Unexpected array"] },
    { TEXTO: 12345 },
  ];
  for (const entry of malformed) {
    await t.test(JSON.stringify(entry), async () => {
      const { result } = await crawl(malformedSectionPayload("RESOLUCIONES_FUNDAMENTOS", [entry]));
      assert.equal(flags(result).sourceTextAvailable, false);
      assert.equal(flags(result).publishable, false);
      assert.equal(reviewReason(result), "strict_source_text_gate_failed");
      assert.doesNotMatch(result.text, /\[object Object\]|Unexpected object|Unexpected array/);
    });
  }
});

test("a malformed optional vote cannot be silently dropped from a short complete source", async () => {
  const { result } = await crawl(shortPayload({
    RESOLUCIONES_VOTOS_PARTICULARES: [{ TEXTO: { text: "A separate opinion must not be coerced or omitted." } }],
  }));
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(reviewReason(result), "strict_source_text_gate_failed");
});

test("fresh invalid source dates cannot reuse old valid candidate metadata", async () => {
  const item = candidate({
    dateValidation: { ok: true },
    sourceTextQuality: { policy: "spain-hj-short-auto-v1", accepted: true, cleanedTextLength: 587 },
    decisionDate: "2026-09-22",
    officialDecisionDate: "2026-09-22",
    review: { required: true, reason: "strict_source_text_gate_failed" },
  });
  const { result, requests } = await crawl(shortPayload({ FECHA_REGISTRO: "31/02/2026" }), item);
  assert.ok(requests.some((url) => url === officialUrl), "the existing official-detail recovery is attempted");
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(object(result.candidate.metadata.dateValidation).ok, false);
  assert.equal(object(result.candidate.metadata.sourceTextQuality).accepted, false);
  assert.equal(result.candidate.publishedAt, undefined);
  assert.equal(result.candidate.metadata.decisionDate, undefined);
  assert.equal(reviewReason(result), "date_validation_failed");
});

test("a stale accepted source marker cannot validate an unsupported current response", async () => {
  const { result } = await crawl(shortPayload({ TIPO_RESOLUCION: "UNSUPPORTED" }), candidate({
    dateValidation: { ok: true },
    decisionDate: "2026-09-22",
    sourceTextQuality: { policy: "spain-hj-short-auto-v1", accepted: true, cleanedTextLength: 587 },
    review: { required: true, reason: "strict_source_text_gate_failed" },
  }));
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(object(result.candidate.metadata.sourceTextQuality).accepted, false);
  assert.equal(reviewReason(result), "strict_source_text_gate_failed");
});

test("official signature mismatch still blocks a structurally complete short source", async () => {
  const { result } = await crawl(shortPayload({ FECHA_FIRMA: "23 de septiembre de 2026" }));
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(reviewReason(result), "date_validation_failed");
});

test("explicit official internet restriction continues to block a complete short source", async () => {
  const { result } = await crawl(shortPayload({ CONTENIDO_IRRELEVANTE_PARA_INTERNET: true }));
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(reviewReason(result), "official_metadata_requires_review");
  assert.ok(result.text.length < 200);
});

test("non-doctrinal advisory is retained as metadata, not a source/publication veto", async () => {
  const advisory="Este auto no incorpora doctrina constitucional.";
  const { result } = await crawl(shortPayload({ AVISO: advisory }));
  assert.equal(flags(result).sourceTextAvailable, true);
  assert.equal(flags(result).publishable, true);
  assert.equal(reviewReason(result), undefined);
  assert.equal(result.candidate.metadata.notice, advisory);
  assert.equal(object(result.candidate.metadata.sourceTextQuality).accepted, true);
});

test("fresh official recheck clears only the exact obsolete two-field advisory review", async () => {
  const { result } = await crawl(shortPayload(),candidate({
    review:{required:true,reason:"official_metadata_requires_review"}
  }));
  assert.equal(flags(result).sourceTextAvailable,true);
  assert.equal(flags(result).publishable,true);
  assert.equal(reviewReason(result),undefined);
});

test("fresh successful source validation clears only the old strict source-text review", async () => {
  const { result } = await crawl(shortPayload(), candidate({
    review: { required: true, reason: "strict_source_text_gate_failed" },
  }));
  assert.equal(flags(result).sourceTextAvailable, true);
  assert.equal(flags(result).publishable, true);
  assert.equal(reviewReason(result), undefined);
  assert.equal(object(result.candidate.metadata.sourceTextQuality).accepted, true);
});

test("failed short source validation retains the old strict review", async () => {
  const { result } = await crawl(shortPayload({ RESOLUCIONES_DICTAMEN: [] }), candidate({
    review: { required: true, reason: "strict_source_text_gate_failed" },
  }));
  assert.equal(flags(result).sourceTextAvailable, false);
  assert.equal(flags(result).publishable, false);
  assert.equal(reviewReason(result), "strict_source_text_gate_failed");
});

test("successful short text collection preserves unrelated required review and cannot authorize publication", async (t) => {
  for (const reason of ["operator_review_required", "official_metadata_requires_review", "date_validation_failed"]) {
    await t.test(reason, async () => {
      const review = { required: true, reason, note: "Keep the independent review decision." };
      const { result } = await crawl(shortPayload(), candidate({ review }));
      assert.equal(flags(result).sourceTextAvailable, true);
      assert.equal(flags(result).publishable, false);
      assert.deepEqual(result.candidate.metadata.review, review);
    });
  }
});

test("the existing sufficiently long official JSON path does not require the new short-source identity fields", async () => {
  const longText = "Texto sintético extenso de una resolución oficial con antecedentes y fundamentos conservados. ".repeat(35);
  const payload = shortPayload({
    ID: undefined,
    TIPO_RESOLUCION: "SENTENCIA",
    RESOLUCIONES_ANTECEDENTES: undefined,
    RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: "<p>" + longText + "</p>" }],
    RESOLUCIONES_DICTAMEN: undefined,
  });
  const { result } = await crawl(payload);
  assert.ok(result.text.length >= 2_000);
  assert.equal(flags(result).sourceTextAvailable, true);
  assert.equal(flags(result).publishable, true);
  assert.equal(reviewReason(result), undefined);
  const refreshed = await crawl(payload, candidate({
    review: { required: true, reason: "strict_source_text_gate_failed" },
  }));
  assert.equal(flags(refreshed.result).sourceTextAvailable, true);
  assert.equal(flags(refreshed.result).publishable, true);
  assert.equal(reviewReason(refreshed.result), undefined);
});
