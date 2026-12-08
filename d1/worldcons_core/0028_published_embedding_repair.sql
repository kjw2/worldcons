-- Derived embedding recovery only. Immutable source and publication rows are unchanged.
-- @d1-verify {"type":"table","name":"published_embedding_repairs_v1","sqlIncludes":["article_id text primary key","version_id text not null","lease_token text","attempt_count integer not null"]}
-- @d1-verify {"type":"index","name":"published_embedding_repairs_v1_due_idx","sqlIncludes":["next_attempt_at","article_id"]}
-- @d1-verify {"type":"table","name":"published_embedding_provider_state_v1","sqlIncludes":["provider_key text primary key","next_attempt_at text","lease_token text"]}
create table if not exists published_embedding_repairs_v1 (
  article_id text primary key not null,
  version_id text not null,
  lease_token text,
  lease_until text,
  attempt_count integer not null default 0 check(attempt_count>=0),
  next_attempt_at text,
  last_error text,
  verified_at text,
  updated_at text not null
);
create index if not exists published_embedding_repairs_v1_due_idx
  on published_embedding_repairs_v1(next_attempt_at,article_id);
create table if not exists published_embedding_provider_state_v1 (
  provider_key text primary key not null,
  lease_token text,
  lease_until text,
  next_attempt_at text,
  updated_at text not null
);
