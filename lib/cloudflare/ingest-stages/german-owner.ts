import { sha256Canonical } from "../e2e/contracts";

type WebsiteOwner = { owner:string; url:string; version:string; hash:string };

// The fenced translate result binds the NeuRIS candidate, normalization and
// acquisition hash (job key) to one exact public website version.
export async function websiteOwnerRef(key:string, owner:WebsiteOwner) {
  const hash=await sha256Canonical({policy:"bverfg-website-owner-v1",key,...owner});
  return "existing_owner:"+owner.owner+":court-v1:"+hash;
}

export function websiteOwnerId(ref:string) {
  return /^existing_owner:([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):court-v1:[a-f0-9]{64}$/.exec(ref)?.[1];
}
