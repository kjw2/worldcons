import assert from "node:assert/strict";
import test from "node:test";
import { sha } from "../scripts/lib/germany-audit-official";
import { matchesArchivedUrl, sameOrder, verifyRenderings } from "../scripts/verify-spain-hj-renderings";

test("fold only whitespace in the complete order and preserve item numbers",()=>{
  const text="Fallo/Dictamen\n\n1º Estimar.\n2º Devolver.";
  assert.ok(sameOrder(text,"1º Estimar.\n\n2º  Devolver."));
  assert.equal(sameOrder(text,"1º Estimar."),false);
  assert.equal(sameOrder(text,"1º Estimar. 3º Devolver."),false);
  assert.equal(sameOrder(text+"\n\n---\n\n"+text, "1º Estimar. 2º Devolver."),false);
});

test("a historical HJ ACTION URL cannot grant another case or host the same identity",()=>{
  const base="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/";
  const suffix="?ACTION=disposiciones-citadas";
  assert.ok(matchesArchivedUrl(32109,base+"32109"));
  assert.ok(matchesArchivedUrl(32110,base+"32110"+suffix));
  assert.equal(matchesArchivedUrl(32109,base+"32109"+suffix),false);
  for(const bad of [base+"32110",base+"32110"+suffix+"&x=1",base+"32109"+suffix,base.replace(".es/",".example/")+"32110"+suffix])
    assert.equal(matchesArchivedUrl(32110,bad),false);
});

const raw = {ID:123, TIPO_RESOLUCION:"AUTO", NUMERO_RESOLUCION:32, ANNO_RESOLUCION:2026,
  RESOLUCIONES_CABECERA:[{TEXTO:"Cabecera de prueba"}],
  RESOLUCIONES_ANTECEDENTES:[{NUMERO:1,TEXTO:"Antecedente."}],
  RESOLUCIONES_DICTAMEN:[{TEXTO:"Disposición."}]};
const native = "Antecedente.\n\nDisposición.";
const full = "Cabecera\n\nCabecera de prueba\n\n---\n\nAntecedentes\n\n1. Antecedente.\n\n---\n\nFallo/Dictamen\n\nDisposición.";
const current = { body:native,published:full,contentHash:sha("Antecedente. Disposición."),summary:"a",publicSummary:"b" };
const expected = {hj:123,no:32,body:sha(native),publicBody:sha(full),summary:sha("a"),pubSummary:sha("b")};

test("one HJ object reproduces two stored formats without equating summaries",()=>{
  const v=verifyRenderings(raw,native,current,expected);
  assert.equal(v.sectionCount,3);
  assert.equal(v.summariesIdentical,false);
});

test("mismatched identity, restrictions and drift on either side fail closed",()=>{
  for (const changed of [{ID:124},{TIPO_RESOLUCION:"SENTENCIA"},{NUMERO_RESOLUCION:31},{CONTENIDO_IRRELEVANTE_PARA_INTERNET:true}])
    assert.throws(()=>verifyRenderings({...raw,...changed},native,current,expected),/identity/);
  assert.throws(()=>verifyRenderings({...raw,RESOLUCIONES_CABECERA:[]},native,current,expected),/published/);
  assert.throws(()=>verifyRenderings(raw,native+"!",current,expected),/core/);
  assert.throws(()=>verifyRenderings(raw,native,{...current,publicSummary:"a"},expected),/summary/);
});
