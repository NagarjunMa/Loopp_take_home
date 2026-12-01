create table if not exists public.visitor_sessions (
  id text primary key,
  expires_at timestamptz not null
);
alter table public.visitor_sessions enable row level security;
grant select, insert, delete on public.visitor_sessions to service_role;

alter table public.conversations
  add column if not exists session_id text references public.visitor_sessions(id) on delete cascade,
  add column if not exists initial_turn_id uuid;

create unique index if not exists conversations_session_initial_turn
  on public.conversations(session_id, initial_turn_id);

alter table public.messages add column if not exists turn_id uuid;
alter table public.trace_events add column if not exists attempt_id uuid;
alter table public.refund_decisions add column if not exists turn_id uuid;

create unique index if not exists messages_conversation_turn_role
  on public.messages(conversation_id, turn_id, role);
create unique index if not exists refund_decisions_conversation_turn
  on public.refund_decisions(conversation_id, turn_id);

grant select on public.customers, public.orders, public.order_items to service_role;
grant select, insert, update, delete on public.conversations, public.messages,
  public.refund_decisions, public.trace_events to service_role;

create or replace function public.get_completed_turn(p_session_id text, p_conversation_id uuid, p_turn_id uuid)
returns table(user_message text, assistant_message text, decision jsonb)
language sql
stable
security invoker
set search_path = ''
as $$
  select u.content, a.content, to_jsonb(d)
  from public.refund_decisions d
  join public.conversations c on c.id = d.conversation_id
  join public.visitor_sessions s on s.id = c.session_id
  join public.messages u on u.conversation_id = d.conversation_id and u.turn_id = d.turn_id
  join public.messages a on a.conversation_id = d.conversation_id and a.turn_id = d.turn_id
  where d.conversation_id = p_conversation_id and d.turn_id = p_turn_id
    and c.session_id = p_session_id and s.expires_at > now()
    and u.role = 'user' and a.role = 'assistant';
$$;

create or replace function public.save_completed_turn(
  p_session_id text, p_conversation_id uuid, p_turn_id uuid, p_attempt_id uuid, p_previous_updated_at timestamptz,
  p_user_message text, p_assistant_message text, p_decision jsonb
)
returns table(user_message text, assistant_message text, decision jsonb)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_updated_at timestamptz;
  completed_at timestamptz;
begin
  select c.updated_at into current_updated_at
  from public.conversations c
  join public.visitor_sessions s on s.id = c.session_id
  where c.id = p_conversation_id and c.session_id = p_session_id and s.expires_at > now()
  for update of c;

  if not found then
    raise sqlstate 'P0002' using message = 'Conversation unavailable';
  end if;

  return query select * from public.get_completed_turn(p_session_id, p_conversation_id, p_turn_id);
  if found then
    return;
  end if;

  if current_updated_at is distinct from p_previous_updated_at then
    raise sqlstate '40001' using message = 'Conversation changed';
  end if;

  completed_at := greatest(clock_timestamp(), current_updated_at + interval '1 microsecond');
  insert into public.messages (conversation_id, turn_id, role, content, created_at)
  values (p_conversation_id, p_turn_id, 'user', p_user_message, completed_at),
         (p_conversation_id, p_turn_id, 'assistant', p_assistant_message, completed_at);

  insert into public.refund_decisions (
    conversation_id, turn_id, order_id, status, amount_cents, rule_ids,
    eligible_item_ids, denied_item_ids, explanation, created_at
  ) values (
    p_conversation_id, p_turn_id, p_decision->>'orderId', p_decision->>'status',
    (p_decision->>'amountCents')::integer, array(select jsonb_array_elements_text(p_decision->'ruleIds')),
    array(select jsonb_array_elements_text(p_decision->'eligibleItemIds')),
    array(select jsonb_array_elements_text(p_decision->'deniedItemIds')),
    p_decision->>'explanation', completed_at
  );
  insert into public.trace_events (conversation_id, attempt_id, step_name, event_type, output_json, rule_ids, created_at)
  values (p_conversation_id, p_attempt_id, 'persist_turn', 'graph',
          jsonb_build_object('status', p_decision->>'status', 'amountCents', p_decision->'amountCents'),
          array(select jsonb_array_elements_text(p_decision->'ruleIds')), completed_at);

  update public.conversations set updated_at = completed_at where id = p_conversation_id;

  return query select * from public.get_completed_turn(p_session_id, p_conversation_id, p_turn_id);
end;
$$;

create or replace function public.record_conversation_trace(p_session_id text, p_event jsonb)
returns setof public.trace_events
language sql
security invoker
set search_path = ''
as $$
  insert into public.trace_events (
    conversation_id, attempt_id, step_name, event_type, tool_name, input_json, output_json,
    latency_ms, token_input, token_output, estimated_cost_usd, retry_count, error, rule_ids
  )
  select e.conversation_id, e.attempt_id, e.step_name, e.event_type, e.tool_name, e.input_json, e.output_json,
    e.latency_ms, e.token_input, e.token_output, e.estimated_cost_usd, e.retry_count, e.error, e.rule_ids
  from jsonb_populate_record(null::public.trace_events, p_event) e
  join public.conversations c on c.id = e.conversation_id
  join public.visitor_sessions s on s.id = c.session_id
  where c.session_id = p_session_id and s.expires_at > now()
  returning *;
$$;

revoke execute on function public.get_completed_turn(text, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.save_completed_turn(text, uuid, uuid, uuid, timestamptz, text, text, jsonb)
  from public, anon, authenticated;
revoke execute on function public.record_conversation_trace(text, jsonb) from public, anon, authenticated;
grant execute on function public.get_completed_turn(text, uuid, uuid) to service_role;
grant execute on function public.save_completed_turn(text, uuid, uuid, uuid, timestamptz, text, text, jsonb)
  to service_role;
grant execute on function public.record_conversation_trace(text, jsonb) to service_role;
