import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseAuthTokenJson, parseWhoamiAccountId } from "../d1-copy-data";
import type { D1RuntimeDatabase } from "../../lib/cloudflare/d1/runtime-binding";

function wrangler(...args:string[]) {
  const result=spawnSync(process.execPath,["node_modules/wrangler/bin/wrangler.js",...args,"--json"],
    {encoding:"utf8",windowsHide:true,timeout:60000,env:{...process.env,WRANGLER_SEND_METRICS:"false"}});
  if(result.status!==0)throw Error("audit.wrangler_auth");
  return result.stdout;
}

export function connect() {
  const account=parseWhoamiAccountId(wrangler("whoami"),process.env.CLOUDFLARE_ACCOUNT_ID??null);
  const token=parseAuthTokenJson(wrangler("auth","token"));
  const bindings=JSON.parse(readFileSync("wrangler.jsonc","utf8")).d1_databases as {database_name:string;database_id:string}[];
  const ids=bindings.filter(b=>/^worldcons_(?:core|ingest|search|ops)$/.test(b.database_name));
  if(new Set(ids.map(b=>b.database_id)).size!==4)throw Error("audit.bindings");
  const reads:string[]=[];
  async function request<T>(path:string,body?:unknown) {
    if(body!==undefined && !/^\/(?:d1\/database\/[a-f0-9-]+\/query|vectorize\/v2\/indexes\/worldcons-search\/get_by_ids)$/.test(path))
      throw Error("audit.read_only");
    const res=await fetch("https://api.cloudflare.com/client/v4/accounts/"+account+path,{
      method:body===undefined?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(45000),
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data=await res.json() as {result:T;success:boolean;result_info?:{total_count?:number;cursor?:string;count?:number}};
    if(!res.ok || data.success!==true || data.result==null)throw Error("audit."+path.split("/")[1]+"_"+res.status);
    return {...data,ray:res.headers.get("cf-ray")?.split("-")[0]};
  }
  function db(name:string):D1RuntimeDatabase {
    const id=ids.find(b=>b.database_name==="worldcons_"+name)?.database_id;
    if(!id)throw Error("audit.missing_db");
    return {prepare(sql) {
      if(!/^\s*(?:SELECT|WITH)\s/i.test(sql)||/;|--|\/\*|\b(?:INSERT|UPDATE|DELETE|DROP|ATTACH|ALTER|PRAGMA|CREATE|REPLACE)\b/i.test(sql))
        throw Error("audit.select_only");
      let params:unknown[]=[];
      return {bind(...args){params=args;return this;},async all<T>(){
        const {result,ray}=await request<{results:T[];success:boolean;meta:{changed_db:boolean;rows_written:number}}[]>(
          "/d1/database/"+id+"/query",{sql,params});
        const [row]=result;
        if(result.length!==1 || row.success!==true || row.meta.changed_db!==false || row.meta.rows_written!==0 ||
          !Array.isArray(row.results))throw Error("audit.read_failed");
        // Cloudflare sometimes omits response metadata on larger results.
        // Record only the database and exact Ray ID after checking both
        // read-only indicators on our own SELECT response.
        if(ray && /^[a-f0-9]{16}$/i.test(ray))reads.push(id+"/"+ray.toLowerCase());
        return {success:true,results:row.results};
      }};
    }};
  }
  return {reads,request,ids:ids.map(b=>b.database_id),db:{ingest:db("ingest"),core:db("core"),search:db("search"),ops:db("ops")}};
}
export type Client=ReturnType<typeof connect>;
