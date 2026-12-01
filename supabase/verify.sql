begin;

do $$
declare
  table_name text;
  probe_id uuid := gen_random_uuid();
begin
  foreach table_name in array array[
    'customers', 'orders', 'order_items', 'conversations',
    'messages', 'refund_decisions', 'trace_events', 'visitor_sessions'
  ] loop
    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = table_name
        and c.relkind = 'r' and c.relrowsecurity
    ) then
      raise exception 'Missing application table or disabled RLS: %', table_name;
    end if;
  end loop;

  if not exists (
    select 1 from public.customers c
    join public.orders o on o.customer_id = c.id
    join public.order_items i on i.order_id = o.id
    where c.email = 'maya.chen@example.com' and o.id = 'ORD-1001'
      and i.id = 'itm_001' and not i.final_sale
  ) then
    raise exception 'Eligible refund demo seed is missing or inconsistent';
  end if;

  if not exists (
    select 1 from public.order_items
    where id = 'itm_002' and order_id = 'ORD-1002' and final_sale
  ) then
    raise exception 'Final sale demo seed is missing or inconsistent';
  end if;

  insert into public.conversations (id, scenario_id)
    values (probe_id, 'database-verification');
  insert into public.messages (conversation_id, role, content)
    values (probe_id, 'user', 'Database verification probe');
  insert into public.refund_decisions (
    conversation_id, order_id, status, amount_cents, rule_ids,
    eligible_item_ids, denied_item_ids, explanation
  ) values (
    probe_id, 'ORD-1001', 'needs_info', 0, array['R010'],
    '{}', '{}', 'Database verification probe'
  );
  insert into public.trace_events (
    conversation_id, step_name, event_type, tool_name,
    input_json, output_json, latency_ms, token_input, token_output,
    estimated_cost_usd, retry_count, error, rule_ids
  ) values (
    probe_id, 'verify_database', 'tool', 'verifyOrderOwnership',
    '{"orderId":"ORD-1001"}'::jsonb, '{"status":"missing_email"}'::jsonb,
    1, 0, 0, 0, 0, null, array['R010']
  );

  if not exists (
    select 1 from public.conversations c
    join public.messages m on m.conversation_id = c.id
    join public.refund_decisions d on d.conversation_id = c.id
    join public.trace_events t on t.conversation_id = c.id
    where c.id = probe_id and m.role = 'user' and d.status = 'needs_info'
      and t.output_json ->> 'status' = 'missing_email'
  ) then
    raise exception 'Conversation, message, decision, and trace round trip failed';
  end if;

  begin
    insert into public.messages (conversation_id, role, content)
      values (gen_random_uuid(), 'user', 'Invalid parent probe');
    raise exception 'Expected the conversation foreign key to reject an orphan message';
  exception when foreign_key_violation then
    null;
  end;

  begin
    insert into public.refund_decisions (conversation_id, status, explanation)
      values (probe_id, 'invalid', 'Invalid status probe');
    raise exception 'Expected the decision status constraint to reject an invalid status';
  exception when check_violation then
    null;
  end;

end $$;

do $$
declare
  probe_id uuid := gen_random_uuid();
  turn_id uuid := gen_random_uuid();
  attempt_id uuid := gen_random_uuid();
  revision timestamptz;
  proposal jsonb := '{
    "status":"approved","amountCents":12999,"ruleIds":["R001"],
    "eligibleItemIds":["itm_001"],"deniedItemIds":[],"explanation":"Verification probe"
  }';
begin
  if has_function_privilege('anon', 'public.get_completed_turn(text, uuid, uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.save_completed_turn(text, uuid, uuid, uuid, timestamptz, text, text, jsonb)', 'EXECUTE') then
    raise exception 'A browser role can execute privileged turn functions';
  end if;

  set local role service_role;
  insert into public.visitor_sessions (id, expires_at) values ('verification-session', now() + interval '1 hour');
  insert into public.conversations (id, session_id, initial_turn_id)
  values (probe_id, 'verification-session', turn_id) returning updated_at into revision;

  begin
    perform public.save_completed_turn(
      'verification-session', probe_id, turn_id, attempt_id, revision, 'user text', 'assistant text',
      jsonb_set(proposal, '{status}', '"invalid"')
    );
    raise exception 'Expected the invalid decision to fail';
  exception when check_violation then
    null;
  end;

  if exists (select 1 from public.messages where conversation_id = probe_id)
     or exists (select 1 from public.refund_decisions where conversation_id = probe_id)
     or not exists (select 1 from public.conversations where id = probe_id and updated_at = revision) then
    raise exception 'A failed turn left partial writes';
  end if;

  begin
    perform public.save_completed_turn('different-session', probe_id, turn_id, attempt_id, revision, 'user text', 'assistant text', proposal);
    raise exception 'A different visitor wrote to this conversation';
  exception when no_data_found then
    null;
  end;

  perform public.save_completed_turn('verification-session', probe_id, turn_id, attempt_id, revision, 'user text', 'assistant text', proposal);
  if not exists (
    select 1 from public.save_completed_turn(
      'verification-session', probe_id, turn_id, attempt_id, revision, 'user text', 'different assistant text', proposal
    )
    where assistant_message = 'assistant text' and decision->>'amount_cents' = '12999'
  ) or (select count(*) from public.messages where conversation_id = probe_id) <> 2
    or (select count(*) from public.refund_decisions where conversation_id = probe_id) <> 1 then
    raise exception 'Replay did not return exactly one completed turn';
  end if;

  raise notice 'Database verification passed';
end $$;

rollback;
