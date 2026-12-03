-- Records one inbound text, and the consent change it carries, in a single
-- transaction. Used by the inbound webhook (M5).
--
-- The message insert doubles as a duplicate check: messages has a unique index
-- on (provider, provider_message_id), so a second delivery of the same Twilio
-- MessageSid inserts nothing. The consent event is written only when the
-- message is new, so a retried START can never undo a later STOP.
--
-- p_consent is 'opt_out' for STOP and similar words, 'opt_in' for START or
-- UNSTOP, and null for everything else (HELP and ordinary replies).
-- Returns true when the text was new, false for a duplicate.
create function public.record_inbound_sms(
  p_contact_id            uuid,
  p_body                  text,
  p_provider              text,
  p_provider_message_id   text,
  p_sandbox_redirected_to text default null,
  p_consent               public.consent_type default null
)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  insert into public.messages (
    contact_id, direction, body, provider, provider_message_id, status, sandbox_redirected_to
  )
  values (
    p_contact_id, 'inbound', p_body, p_provider, p_provider_message_id, 'received',
    p_sandbox_redirected_to
  )
  on conflict (provider, provider_message_id) where provider_message_id is not null
  do nothing;

  -- FOUND is false when the insert above did nothing.
  if not found then
    return false;
  end if;

  if p_consent is not null then
    insert into public.consent_events (contact_id, type, channel, raw_body)
    values (p_contact_id, p_consent, 'sms_keyword', p_body);
  end if;

  return true;
end;
$$;

-- Only server code may call it, not the public REST API (same as import_contacts).
revoke execute on function public.record_inbound_sms(uuid, text, text, text, text, public.consent_type)
  from public, anon, authenticated;
grant execute on function public.record_inbound_sms(uuid, text, text, text, text, public.consent_type)
  to service_role;