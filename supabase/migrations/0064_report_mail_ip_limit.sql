-- =====================================================================
-- 0064 — a visitor report's confirmation mails, counted per IP
-- (slice 58b)
--
-- 0063 caps the confirmation mail one MAILBOX receives (3 an hour, 10 a
-- day, every attempt counted), and the server caps the ATTEMPTS one IP
-- makes (report:ip:h / :d, 10 an hour, 40 a day, lib/rate-limit.ts). An
-- IP could still have the form send up to 10 mails an hour, 40 a day, to
-- as many different addresses as it typed: the form as a mail cannon
-- that spends NGUEZA's sending reputation, from ngueza.co.ao, on
-- addresses that never asked for anything.
--
-- From here request_report_confirmation() also holds a per-IP allowance
-- of mails ACTUALLY SENT: 3 an hour, 10 a day (REPORT_RULES.mailPerIpHour
-- / mailPerIpDay; LIMITS.reportMailIpHour / reportMailIpDay). Only a call
-- that answers send_mail = true counts; an attempt whose mailbox is spent,
-- or whose IP has already had its mails, costs that IP nothing. It is in
-- the database, next to the mailbox allowance and in the same call, for
-- the reasons 0063 gives for that one: the decision to mail is one place,
-- and a spent allowance costs the same work as a fresh one.
--
-- Same work, so the same time: whatever the mailbox's and the IP's state,
-- the call runs the same statements. Both IP windows are created if new
-- (hits 0), locked, read, and then both updated, by one or by zero. So the
-- visitor's answer ('pending', always) and how long it takes still tell
-- nobody whether a mail went, and the server still mails after the
-- response (lib/reports.ts, after()).
--
-- The key is the IP the server reads (lib/rate-limit.ts clientIp), hashed
-- as lib/rate-limit.ts hashes every key: sha256 of the bucket, a zero
-- byte and the trimmed, lower-cased value. The table never holds the raw
-- address. A missing IP is NOT a free pass: it is the key 'unknown', one
-- allowance shared by every request that arrives without one. On Vercel
-- the edge always sets x-real-ip, so that is a misrouted request (or a
-- local dev server); sharing one small allowance means stripping the
-- header buys an attacker nothing, at worst stops mail for others in the
-- same state, and never sends more.
--
-- Two windows must agree before either counts, so the check and the count
-- are one locked step, not rate_limit_hit() twice: counting the hour and
-- then finding the day spent would charge the hour for a mail never sent.
-- Locks are taken in one order (mailbox hour, mailbox day, IP hour, IP
-- day), so two calls never wait on each other in a circle.
--
-- The new parameter comes last, with a default: the build running today
-- calls the function with 7 arguments, which still resolve here (its
-- requests then share the 'unknown' allowance until the deploy). Apply
-- BEFORE the deploy; the new build passes the IP and needs the 8th
-- parameter. tests/migration-0064.sh rehearses both.
-- =====================================================================

drop function request_report_confirmation(text, text, uuid, text, text, text, integer);

create function request_report_confirmation(
  p_email text, p_target_type text, p_target_id uuid, p_reason text, p_detail text,
  p_token_hash text, p_valid_hours integer, p_ip text default null,
  out outcome text, out send_mail boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email   citext := lower(btrim(coalesce(p_email, '')));
  v_detail  text := nullif(btrim(replace(coalesce(p_detail, ''), E'\r\n', E'\n')), '');
  v_key     text;
  v_hour    boolean;
  v_day     boolean;
  -- The per-IP allowance of mails sent (REPORT_RULES.mailPerIpHour /
  -- mailPerIpDay). Bucket names are LIMITS.reportMailIpHour / Day's.
  v_ip      text := coalesce(nullif(lower(btrim(p_ip)), ''), 'unknown');
  v_ip_hkey text;
  v_ip_dkey text;
  v_ip_hwin timestamptz := to_timestamp(floor(extract(epoch from now()) / 3600) * 3600);
  v_ip_dwin timestamptz := to_timestamp(floor(extract(epoch from now()) / 86400) * 86400);
  v_ip_hits_h integer;
  v_ip_hits_d integer;
begin
  if p_reason is null or p_reason not in ('fake_listing', 'misleading_photos', 'fake_review',
                                          'no_show', 'offensive', 'wrong_info', 'other') then
    raise exception 'unknown reason %', p_reason
      using errcode = 'check_violation', constraint = 'report_reason_invalid';
  end if;
  if char_length(coalesce(v_detail, '')) > 1000 then
    raise exception 'a report''s detail has at most 1000 characters'
      using errcode = 'check_violation', constraint = 'report_detail_too_long';
  end if;
  if p_target_type not in ('provider', 'review', 'media')
     or p_target_id is null or not report_target_ok(p_target_type, p_target_id, null) then
    raise exception 'nothing a visitor can report here'
      using errcode = 'check_violation', constraint = 'report_target_invalid';
  end if;

  -- The mailbox, as 0063: both windows counted on every call, as
  -- lib/rate-limit.ts allowAll does.
  v_key  := coalesce(report_email_key(v_email::text), '');
  v_hour := rate_limit_hit('report:email:h',
              encode(sha256(convert_to('report:email:h', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              3, 3600);
  v_day  := rate_limit_hit('report:email:d',
              encode(sha256(convert_to('report:email:d', 'UTF8') || '\x00'::bytea || convert_to(v_key, 'UTF8')), 'hex'),
              10, 86400);

  -- The IP: mails sent, not attempts. Create both windows if new, lock
  -- them, decide, then count one into both only if the mail goes. Every
  -- statement runs whatever the outcome.
  v_ip_hkey := encode(sha256(convert_to('report:mailip:h', 'UTF8') || '\x00'::bytea || convert_to(v_ip, 'UTF8')), 'hex');
  v_ip_dkey := encode(sha256(convert_to('report:mailip:d', 'UTF8') || '\x00'::bytea || convert_to(v_ip, 'UTF8')), 'hex');
  insert into rate_limit_hits (bucket, key, window_start, hits)
  values ('report:mailip:h', v_ip_hkey, v_ip_hwin, 0),
         ('report:mailip:d', v_ip_dkey, v_ip_dwin, 0)
  on conflict (bucket, key, window_start) do nothing;
  select hits into v_ip_hits_h from rate_limit_hits
   where bucket = 'report:mailip:h' and key = v_ip_hkey and window_start = v_ip_hwin
     for update;
  select hits into v_ip_hits_d from rate_limit_hits
   where bucket = 'report:mailip:d' and key = v_ip_dkey and window_start = v_ip_dwin
     for update;

  send_mail := v_hour and v_day and v_ip_hits_h < 3 and v_ip_hits_d < 10;

  update rate_limit_hits set hits = hits + send_mail::integer
   where (bucket, key, window_start) in (('report:mailip:h', v_ip_hkey, v_ip_hwin),
                                         ('report:mailip:d', v_ip_dkey, v_ip_dwin));

  insert into report_confirmations (token_hash, email, target_type, target_id, reason, detail, expires_at)
  values (p_token_hash, v_email, p_target_type, p_target_id, p_reason, v_detail,
          now() + make_interval(hours => p_valid_hours));
  outcome := 'pending';
end $$;

comment on function request_report_confirmation(text, text, uuid, text, text, text, integer, text) is
  'A visitor''s report, held until its email is confirmed (slices 58, 58b). service_role only. outcome '
  'is pending whether or not the email already reported the target (confirm_report says so) and '
  'whether or not a mail goes. send_mail is false past 3 attempts an hour / 10 a day for the mailbox, '
  'or past 3 mails sent an hour / 10 a day for the IP (p_ip; null or blank shares the key unknown); '
  'only a call that answers true counts toward the IP. Same work either way.';

revoke all on function request_report_confirmation(text, text, uuid, text, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function request_report_confirmation(text, text, uuid, text, text, text, integer, text)
  to service_role;
