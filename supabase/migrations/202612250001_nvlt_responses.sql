-- One row per saved NVLT question, including late NVLT-only completions.
-- The existing session JSON remains authoritative for compatibility. The trigger
-- mirrors it in the same database transaction, so the two cannot drift on save.
create table if not exists public.nvlt_responses (
  session_id text not null references public.sessions(id) on delete cascade,
  level text not null,
  question_order integer not null,
  nvlt_version text not null,
  duration_ms integer not null check (duration_ms >= 0),
  selections jsonb not null,
  selection_1 integer,
  selection_2 integer,
  selection_3 integer,
  submitted_at timestamptz not null,
  follow_up boolean not null default false,
  nvlt_completed boolean not null default false,
  primary key (session_id, level, question_order)
);

alter table public.nvlt_responses enable row level security;
revoke all on public.nvlt_responses from anon, authenticated;
grant select, insert, update, delete on public.nvlt_responses to service_role;

create or replace function public.write_nvlt_responses(p_session_id text, p_nvlt jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_nvlt is null or jsonb_typeof(p_nvlt->'questions') is distinct from 'array' then return; end if;
  insert into public.nvlt_responses (
    session_id, level, question_order, nvlt_version, duration_ms, selections,
    selection_1, selection_2, selection_3, submitted_at, follow_up, nvlt_completed
  )
  select p_session_id, q.item->>'level', (q.item->>'order')::integer, p_nvlt->>'version',
    (q.item->>'durationMs')::integer, q.item->'selections',
    (q.item->'selections'->>0)::integer, (q.item->'selections'->>1)::integer,
    (q.item->'selections'->>2)::integer, (p_nvlt->>'submittedAt')::timestamptz,
    coalesce((p_nvlt->>'followUp')::boolean, false), not (p_nvlt ? 'nextQuestionIndex')
  from jsonb_array_elements(p_nvlt->'questions') with ordinality as q(item, position)
  where q.position <= coalesce((p_nvlt->>'nextQuestionIndex')::integer, jsonb_array_length(p_nvlt->'questions'))
  on conflict (session_id, level, question_order) do update set
    nvlt_version = excluded.nvlt_version, duration_ms = excluded.duration_ms,
    selections = excluded.selections, selection_1 = excluded.selection_1,
    selection_2 = excluded.selection_2, selection_3 = excluded.selection_3,
    submitted_at = excluded.submitted_at, follow_up = excluded.follow_up,
    nvlt_completed = excluded.nvlt_completed;
end;
$$;

revoke all on function public.write_nvlt_responses(text, jsonb) from public, anon, authenticated;

create or replace function public.sync_session_nvlt_responses()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.write_nvlt_responses(new.id, new.questionnaire->'nvlt');
  elsif old.questionnaire->'nvlt' is distinct from new.questionnaire->'nvlt' then
    perform public.write_nvlt_responses(new.id, new.questionnaire->'nvlt');
  end if;
  return new;
end;
$$;

revoke all on function public.sync_session_nvlt_responses() from public, anon, authenticated;
drop trigger if exists sessions_sync_nvlt_responses on public.sessions;
create trigger sessions_sync_nvlt_responses
after insert or update of questionnaire on public.sessions
for each row execute function public.sync_session_nvlt_responses();

-- Backfill existing NVLT records without changing sessions or other tables.
select public.write_nvlt_responses(id, questionnaire->'nvlt')
from public.sessions where jsonb_typeof(questionnaire->'nvlt') = 'object';
