-- @d1-verify {"type":"table","name":"ops_native_workflow_runs_v1","sqlIncludes":["instance_id text not null","primary key (kind, scheduled_at)","'deferred'"]}
create table if not exists ops_native_workflow_runs_v1 (
  kind text not null,
  scheduled_at text not null,
  instance_id text not null unique,
  started_at text not null,
  completed_at text,
  status text not null check (status in ('running','success','failed','deferred')),
  primary key (kind, scheduled_at),
  check ((status='running' and completed_at is null) or (status<>'running' and completed_at is not null and completed_at>=started_at))
);
