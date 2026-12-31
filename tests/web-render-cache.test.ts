import assert from "node:assert/strict";
import { articleTitleForDisplay } from "../lib/ui/article-title";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ArticleLoading from "../app/articles/[slug]/(detail)/loading";
import { validatedDetailCache, versionedCache } from "../lib/cloudflare/render-cache";

test("worker parser entry exports the identical HTML loader without Node fetch helpers", async () => {
  const full = await import("cheerio");
  const parser = await import(new URL("./load-parse.js", import.meta.resolve("cheerio")).href);
  assert.equal(parser.load, full.load);
});

test("article display keeps spacing and strips literal, shortened and parenthetical dockets", () => {
  const display = (caseNumber: string, title: string) =>
    articleTitleForDisplay({ caseNumber, originalTitle: title, koreanTitle: title, sourceMetadata: {} });
  assert.equal(display("2024-6349 AN", "  선거  결정 (북부 제15선거구) "), "선거 결정 (북부 제15선거구)");
  assert.equal(display("2024-6349 AN", "선거 (2024-6349 AN) 결정"), "선거 결정");
  assert.equal(display("2024-6349 AN", "선거 결정 제2024-6349호"), "선거");
  assert.equal(display("1 BvR 23/26", "사건 1 BvR 23/26"), "사건");
  assert.equal(display("ABC", "사건 (abc)"), "사건");
});

test("detail loading markup stays small across both streaming boundaries", () => {
  const html = renderToStaticMarkup(createElement(ArticleLoading));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /자료를 불러오는 중입니다/);
  assert.match(html, /aria-hidden="true"/);
  assert.ok(Buffer.byteLength(html) < 1600);
  assert.ok((html.match(/<[a-z]+/g) ?? []).length <= 12);
});

test("fresh publication, related data and build scope HTML reuse", async () => {
  const entries = new Map<string,Response>();
  const storage = {
    async put(k:string,v:Response) { entries.set(k,v); },
    async match(k:string) { return entries.get(k); },
    async delete(k:string) { return entries.delete(k); },
  };
  const url = "https://site.test/articles/de-abc";
  const req = new Request(url);
  const scope = (build:string,data:unknown) => validatedDetailCache(versionedCache(storage,build), req, async slug => {
    assert.equal(slug, "de-abc");
    return data;
  });
  const data = {article: {title:"public"},related:["b"]};
  const original = await scope("v1",data);
  await original!.put(url,new Response("public"));
  assert.ok(await (await scope("v1",data))!.match(url));
  assert.equal(await scope("v1",null),null);
  assert.equal(await (await scope("v1",{...data,related:[]}))!.match(url),undefined);
  assert.equal(await (await scope("v1",{...data,article:{title:"changed"}}))!.match(url),undefined);
  assert.equal(await (await scope("v2",data))!.match(url),undefined);
  assert.equal(versionedCache(storage,undefined),null);
  await assert.rejects(validatedDetailCache(storage,req,async()=>{throw Error("guard")}),/guard/);
  for (const header of ["cookie","authorization","rsc","range","next-router-prefetch"]) {
    assert.equal(await validatedDetailCache(storage,new Request(url,{headers:{[header]:"1"}}),async()=>assert.fail()),null);
  }
  for (const suffix of ["/print","?preview=1","?_rsc=x","/"]) {
    assert.equal(await validatedDetailCache(storage,new Request(url+suffix),async()=>assert.fail()),null);
  }
});
