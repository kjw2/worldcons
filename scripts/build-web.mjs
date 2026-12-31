import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// Vinext embeds a new build id in its JS graph on every build. Keep the
// preceding two graphs so open documents can finish their dynamic imports.
const dir = "dist/client/_next/static";
const manifest = ".cache/web-asset-history.json";
const history = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : [];
const read = () => existsSync(dir) ? readdirSync(dir, {recursive:true,withFileTypes:true})
  .filter(f => f.isFile() && /\.(?:js|css|woff2?)$/.test(f.name))
  .map(f => relative(dir, join(f.parentPath, f.name)).replaceAll("\\","/")) : [];
const previous = read();
const retained = new Set(history.slice(0,2).flat());
const files = new Map(previous.filter(p => !history.length || retained.has(p))
  .map(p => [p, readFileSync(join(dir,p))]));
const result = spawnSync(process.execPath, ["node_modules/vinext/dist/cli.js","build",...process.argv.slice(2)], {stdio:"inherit"});
if (result.status !== 0) process.exit(result.status ?? 1);
const current = read();
if (!current.some(p=>p.startsWith("chunks/index-"))) throw Error("Missing client entry");
for (const [name, bytes] of files) {
  const target = join(dir,name);
  if (existsSync(target)) {
    if (!readFileSync(target).equals(bytes)) throw Error("Asset collision: "+name);
    continue;
  }
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,bytes);
}

// Pre-retention clients requested these known deleted chunks. Use explicit
// temporary redirects only, never guess for unknown names or emit fake JS.
const retired = [
  "navigation-progress-DI1LOQZp.js",
  "index-CmwfFSAE.js",
  "layout-segment-context-CItdXTBu.js",
  "vinext-Bx_PnnDC.js",
  "intent-prefetch-link-BNQL3Hzm.js",
  "intent-prefetch-link-DRPDWbkB.js",
  "public-site-header-Cxmh8nIx.js",
  "article-grid-Pu8RHtzS.js"
];
const redirects = "dist/client/_redirects";
const rules = [];
for (const name of retired) {
  if (existsSync(join(dir,"chunks",name))) continue;
  const base = name.slice(0,-12);
  const candidates = current.filter(p => p.startsWith("chunks/"+base+"-") && p.length === name.length+7 && p.endsWith(".js"));
  if (candidates.length !== 1) throw Error("Review retired chunk mapping: "+name);
  rules.push("/_next/static/chunks/"+name+" /_next/static/"+candidates[0]+" 302");
}
if (rules.length) writeFileSync(redirects,"\n"+rules.join("\n")+"\n",{flag:"a"});
mkdirSync(".cache",{recursive:true});
writeFileSync(manifest,JSON.stringify([current,...(history.length ? history.slice(0,2) : [previous])]));
console.log("Web assets: current",current.length,"retained",files.size,"redirects",rules.length);
