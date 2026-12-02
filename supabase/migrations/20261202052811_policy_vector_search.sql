create schema if not exists extensions;
create extension if not exists vector with schema extensions;
grant usage on schema extensions to service_role;

create table public.policy_passages (
  corpus_revision text not null,
  passage_key text not null,
  embedding extensions.vector(512) not null,
  primary key (corpus_revision, passage_key)
);

alter table public.policy_passages enable row level security;
revoke all on public.policy_passages from public, anon, authenticated;
grant select, insert, update on public.policy_passages to service_role;

create function public.match_policy_passages(
  query_embedding extensions.vector(512),
  revision text
)
returns table (passage_key text, similarity double precision)
language sql
stable
set search_path = ''
as $$
  select passage_key, 1 - (embedding operator(extensions.<=>) query_embedding)
  from public.policy_passages
  where corpus_revision = revision
  order by embedding operator(extensions.<=>) query_embedding, passage_key
  limit 3
$$;

revoke execute on function public.match_policy_passages(extensions.vector, text) from public, anon, authenticated;
grant execute on function public.match_policy_passages(extensions.vector, text) to service_role;
