-- All access goes through the API using the service role. RLS is on with no
-- policies, so the public (anon) key cannot read or write anything.

create table exam_cycles (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  year int not null,
  institute_name text not null,
  roll_prefix text not null default 'INST' check (roll_prefix ~ '^[A-Z0-9]{2,10}$'),
  fee_paise int not null check (fee_paise >= 100),
  currency text not null default 'INR',
  eligibility_rules text not null default '',
  syllabus text not null default '',
  instructions text not null default '',
  refund_policy text not null default '',
  privacy_notice text not null default '',
  contact_email text not null default '',
  contact_phone text not null default '',
  screening_required boolean not null default true,
  question_count int not null default 10 check (question_count > 0),
  pass_mark int not null default 6 check (pass_mark >= 0),
  test_duration_seconds int not null default 600 check (test_duration_seconds >= 60),
  max_attempts int not null default 2 check (max_attempts > 0),
  hold_minutes int not null default 15 check (hold_minutes between 5 and 60),
  status text not null default 'draft' check (status in ('draft','open','closed'))
);
create unique index one_open_cycle on exam_cycles (status) where status = 'open';

create table exam_slots (
  id uuid primary key default gen_random_uuid(),
  exam_cycle_id uuid not null references exam_cycles,
  exam_date date not null,
  session text not null,
  reporting_time text not null,
  venue text not null,
  capacity int not null check (capacity >= 0),
  status text not null default 'open' check (status in ('open','closed')),
  unique (exam_cycle_id, exam_date, session, venue)
);

create table questions (
  id uuid primary key default gen_random_uuid(),
  exam_cycle_id uuid not null references exam_cycles,
  prompt text not null,
  options jsonb not null,
  correct_index int not null check (correct_index >= 0),
  active boolean not null default true
);

create table candidates (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  dob date not null,
  gender text,
  email text not null,
  phone text not null,
  alt_phone text,
  address text not null,
  qualification text not null,
  school text not null,
  passing_year int not null,
  marks numeric(5,2) not null,
  created_at timestamptz not null default now()
);

create table eligibility_attempts (
  id uuid primary key default gen_random_uuid(),
  exam_cycle_id uuid not null references exam_cycles,
  email text not null,
  question_ids jsonb not null,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  score int,
  passed boolean,
  token uuid unique
);

create table applications (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique default 'APP-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,10)),
  candidate_id uuid not null references candidates,
  exam_cycle_id uuid not null references exam_cycles,
  email text not null,
  slot_id uuid references exam_slots,
  attempt_id uuid unique references eligibility_attempts,
  status text not null default 'pending_payment'
    check (status in ('pending_payment','processing','failed','confirmed','cancelled','refunded')),
  hold_expires_at timestamptz,
  roll_number text unique,
  access_token uuid not null default gen_random_uuid(),
  verify_token uuid not null unique default gen_random_uuid(),
  status_reason text,
  attended_at timestamptz,
  submitted_at timestamptz not null default now(),
  confirmed_at timestamptz
);
create unique index one_confirmed_per_email on applications (exam_cycle_id, email) where status = 'confirmed';
create index applications_slot on applications (slot_id);

create table payments (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications,
  order_id text not null,
  payment_id text unique,
  amount_paise int not null,
  currency text not null,
  status text not null default 'created' check (status in ('created','failed','paid','unmatched','refunded')),
  method text,
  note text,
  verified_via text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payments_order on payments (order_id);

create table roll_counters (key text primary key, last_value int not null);
create table webhook_events (event_id text primary key, received_at timestamptz not null default now());

create table email_logs (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications,
  recipient text not null,
  template text not null,
  status text not null,
  provider_reference text,
  sent_at timestamptz not null default now()
);

create table admit_cards (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references applications,
  version int not null,
  generated_at timestamptz not null default now(),
  unique (application_id, version)
);

create table admin_users (user_id text primary key, role text not null check (role in ('admin','viewer')));

create table admin_audit_logs (
  id bigint generated always as identity primary key,
  admin_id text not null,
  action text not null,
  record_ref text,
  summary text,
  at timestamptz not null default now()
);

-- ───────────────────────── helpers ─────────────────────────

create function open_cycle() returns exam_cycles language plpgsql as $$
declare c exam_cycles;
begin
  select * into c from exam_cycles where status = 'open';
  if not found then raise exception 'APP:Registration is not open at the moment.'; end if;
  return c;
end $$;

-- Seats taken: confirmed, plus unexpired holds.
create function seats_taken(p_slot uuid, p_except uuid default null) returns int language sql as $$
  select count(*)::int from applications
  where slot_id = p_slot and id is distinct from p_except
    and (status = 'confirmed'
         or (status in ('pending_payment','processing','failed') and hold_expires_at > clock_timestamp()));
$$;

create function audit(p_admin text, p_action text, p_ref text, p_summary text) returns void language sql as $$
  insert into admin_audit_logs (admin_id, action, record_ref, summary) values (p_admin, p_action, p_ref, p_summary);
$$;

-- ───────────────────────── public ─────────────────────────

create function get_public_exam() returns jsonb language plpgsql as $$
declare c exam_cycles;
begin
  c := open_cycle();
  return jsonb_build_object(
    'cycle', to_jsonb(c),
    'slots', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'exam_date', s.exam_date, 'session', s.session,
        'reporting_time', s.reporting_time, 'venue', s.venue, 'capacity', s.capacity,
        'remaining', greatest(s.capacity - seats_taken(s.id), 0),
        'status', s.status) order by s.exam_date, s.session)
      from exam_slots s where s.exam_cycle_id = c.id and s.exam_date >= current_date), '[]'::jsonb));
end $$;

create function start_test(p_email text) returns jsonb language plpgsql as $$
declare c exam_cycles; a eligibility_attempts; v_email text := lower(trim(p_email)); v_ids jsonb; v_used int;
begin
  c := open_cycle();
  perform pg_advisory_xact_lock(hashtext(v_email));
  select * into a from eligibility_attempts
   where exam_cycle_id = c.id and email = v_email and submitted_at is null
     and started_at + make_interval(secs => c.test_duration_seconds) > now()
   order by started_at desc limit 1;
  if not found then
    select count(*) into v_used from eligibility_attempts where exam_cycle_id = c.id and email = v_email;
    if v_used >= c.max_attempts then raise exception 'APP:No screening attempts left for this email address.'; end if;
    select jsonb_agg(id) into v_ids from (
      select id from questions where exam_cycle_id = c.id and active order by random() limit c.question_count) q;
    if v_ids is null or jsonb_array_length(v_ids) < c.question_count then
      raise exception 'APP:The screening test is not ready. Please contact the institute.';
    end if;
    insert into eligibility_attempts (exam_cycle_id, email, question_ids) values (c.id, v_email, v_ids) returning * into a;
  end if;
  return jsonb_build_object(
    'attempt_id', a.id,
    'seconds_left', greatest(0, floor(extract(epoch from (a.started_at + make_interval(secs => c.test_duration_seconds) - now())))),
    'pass_mark', c.pass_mark,
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'prompt', q.prompt, 'options', q.options) order by t.ord)
      from jsonb_array_elements_text(a.question_ids) with ordinality t(qid, ord) join questions q on q.id = t.qid::uuid));
end $$;

create function submit_test(p_attempt uuid, p_answers jsonb) returns jsonb language plpgsql as $$
declare a eligibility_attempts; c exam_cycles; v_score int;
begin
  select * into a from eligibility_attempts where id = p_attempt for update;
  if not found then raise exception 'APP:Test attempt not found.'; end if;
  if a.submitted_at is not null then raise exception 'APP:This attempt was already submitted.'; end if;
  select * into c from exam_cycles where id = a.exam_cycle_id;
  -- 15 second grace for network delay
  if now() > a.started_at + make_interval(secs => c.test_duration_seconds + 15) then
    update eligibility_attempts set submitted_at = now(), score = 0, passed = false where id = a.id;
    return jsonb_build_object('score', 0, 'total', jsonb_array_length(a.question_ids), 'passed', false, 'timed_out', true);
  end if;
  select count(*) into v_score from jsonb_array_elements_text(a.question_ids) t(qid)
    join questions q on q.id = t.qid::uuid where p_answers ->> t.qid = q.correct_index::text;
  update eligibility_attempts set submitted_at = now(), score = v_score, passed = v_score >= c.pass_mark,
    token = case when v_score >= c.pass_mark then gen_random_uuid() end
   where id = a.id returning * into a;
  return jsonb_build_object('score', a.score, 'total', jsonb_array_length(a.question_ids),
    'passed', a.passed, 'token', a.token, 'email', a.email);
end $$;

create function submit_application(p_data jsonb, p_token uuid default null) returns jsonb language plpgsql as $$
declare c exam_cycles; t eligibility_attempts; app applications; v_cand uuid; v_email text := lower(trim(p_data->>'email'));
begin
  c := open_cycle();
  if p_token is not null then
    select * into t from eligibility_attempts where token = p_token and passed and exam_cycle_id = c.id for update;
    if not found then raise exception 'APP:Your eligibility token is not valid.'; end if;
    if t.email <> v_email then raise exception 'APP:Use the same email address as your screening test.'; end if;
  elsif c.screening_required then
    raise exception 'APP:Please pass the screening test first.';
  end if;
  if exists (select 1 from applications where exam_cycle_id = c.id and email = v_email and status = 'confirmed') then
    raise exception 'APP:A confirmed registration already exists for this email address.';
  end if;

  if t.id is not null then select * into app from applications where attempt_id = t.id for update; end if;
  if app.id is not null and app.status in ('confirmed','cancelled','refunded') then
    raise exception 'APP:This application can no longer be edited.';
  end if;

  if app.id is null then
    insert into candidates (full_name, dob, gender, email, phone, alt_phone, address, qualification, school, passing_year, marks)
    values (p_data->>'full_name', (p_data->>'dob')::date, p_data->>'gender', v_email, p_data->>'phone', p_data->>'alt_phone',
      p_data->>'address', p_data->>'qualification', p_data->>'school', (p_data->>'passing_year')::int, (p_data->>'marks')::numeric)
    returning id into v_cand;
    insert into applications (candidate_id, exam_cycle_id, email, attempt_id) values (v_cand, c.id, v_email, t.id) returning * into app;
  else
    update candidates set full_name = p_data->>'full_name', dob = (p_data->>'dob')::date, gender = p_data->>'gender',
      phone = p_data->>'phone', alt_phone = p_data->>'alt_phone', address = p_data->>'address',
      qualification = p_data->>'qualification', school = p_data->>'school',
      passing_year = (p_data->>'passing_year')::int, marks = (p_data->>'marks')::numeric
     where id = app.candidate_id;
  end if;
  return jsonb_build_object('id', app.id, 'access_token', app.access_token);
end $$;

-- Full view of one application (used by the status page, emails and admit card).
create function application_view(p_id uuid) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', a.id, 'reference', a.reference, 'status', a.status, 'status_reason', a.status_reason,
    'roll_number', a.roll_number, 'hold_expires_at', a.hold_expires_at, 'verify_token', a.verify_token,
    'access_token', a.access_token, 'email', a.email, 'full_name', k.full_name, 'phone', k.phone,
    'slot_id', s.id, 'exam_date', s.exam_date, 'session', s.session, 'reporting_time', s.reporting_time, 'venue', s.venue,
    'exam_title', c.title, 'institute_name', c.institute_name, 'instructions', c.instructions,
    'contact_email', c.contact_email, 'contact_phone', c.contact_phone,
    'fee_paise', c.fee_paise, 'currency', c.currency,
    'paid_paise', p.amount_paise, 'payment_id', p.payment_id)
  from applications a
  join candidates k on k.id = a.candidate_id
  join exam_cycles c on c.id = a.exam_cycle_id
  left join exam_slots s on s.id = a.slot_id
  left join lateral (select * from payments where application_id = a.id and status = 'paid' limit 1) p on true
  where a.id = p_id;
$$;

create function get_application(p_id uuid, p_access uuid) returns jsonb language plpgsql as $$
begin
  if not exists (select 1 from applications where id = p_id and access_token = p_access) then
    raise exception 'APP:Application not found.';
  end if;
  return application_view(p_id);
end $$;

create function hold_slot(p_id uuid, p_access uuid, p_slot uuid) returns jsonb language plpgsql as $$
declare app applications; s exam_slots; c exam_cycles;
begin
  c := open_cycle();
  select * into app from applications where id = p_id and access_token = p_access and exam_cycle_id = c.id for update;
  if not found then raise exception 'APP:Application not found.'; end if;
  if app.status not in ('pending_payment','processing','failed') then
    raise exception 'APP:This application is already %.', app.status;
  end if;
  -- The row lock serialises everyone competing for this slot.
  select * into s from exam_slots where id = p_slot and exam_cycle_id = c.id for update;
  if not found or s.status <> 'open' or s.exam_date < current_date then
    raise exception 'APP:That date is not available.';
  end if;
  if seats_taken(s.id, app.id) >= s.capacity then raise exception 'APP:That session is full. Choose another.'; end if;
  update applications set slot_id = s.id, status = 'pending_payment',
    hold_expires_at = clock_timestamp() + make_interval(mins => c.hold_minutes) where id = app.id;
  return application_view(app.id);
end $$;

create function record_order(p_id uuid, p_order text, p_amount int, p_currency text) returns void language plpgsql as $$
begin
  update applications set status = 'processing' where id = p_id and status in ('pending_payment','failed','processing');
  if not found then raise exception 'APP:This application cannot be paid.'; end if;
  insert into payments (application_id, order_id, amount_paise, currency) values (p_id, p_order, p_amount, p_currency);
end $$;

-- ───────────────────────── payment outcomes ─────────────────────────

-- Call only after the signature / gateway status has been verified. Safe to repeat.
create function confirm_payment(p_order text, p_payment text, p_amount int, p_currency text, p_method text, p_via text)
returns jsonb language plpgsql as $$
declare pay payments; app applications; s exam_slots; c exam_cycles; v_problem text; v_key text; v_seq int;
begin
  -- One lock per order, so callback and webhook cannot process it in parallel.
  perform pg_advisory_xact_lock(hashtext(p_order));
  select * into pay from payments where payment_id = p_payment;
  if found then
    return jsonb_build_object('application_id', pay.application_id, 'newly_confirmed', false, 'outcome', pay.status);
  end if;
  select * into pay from payments where order_id = p_order order by (payment_id is null) desc, created_at limit 1;
  if not found then raise exception 'APP:Unknown payment order.'; end if;
  select * into app from applications where id = pay.application_id for update;

  if pay.payment_id is not null then
    -- A second, different payment on the same order: keep it for refund.
    insert into payments (application_id, order_id, payment_id, amount_paise, currency, status, method, note, verified_via)
    values (app.id, p_order, p_payment, p_amount, p_currency, 'unmatched', p_method, 'Extra payment on the same order', p_via);
    return jsonb_build_object('application_id', app.id, 'newly_confirmed', false, 'outcome', 'unmatched');
  end if;

  select * into s from exam_slots where id = app.slot_id for update;
  select * into c from exam_cycles where id = app.exam_cycle_id;

  v_problem := case
    when p_amount <> pay.amount_paise or p_currency <> pay.currency then 'Amount or currency mismatch'
    when app.status in ('confirmed','cancelled','refunded') then 'Application already ' || app.status
    when s.id is null or seats_taken(s.id, app.id) >= s.capacity then 'Paid after the seat hold expired and the session filled'
    when exists (select 1 from applications where exam_cycle_id = app.exam_cycle_id and email = app.email and status = 'confirmed')
      then 'Email already has a confirmed registration'
  end;

  if v_problem is not null then
    update payments set payment_id = p_payment, status = 'unmatched', method = p_method, note = v_problem,
      verified_via = p_via, updated_at = now() where id = pay.id;
    return jsonb_build_object('application_id', app.id, 'newly_confirmed', false, 'outcome', 'unmatched', 'reason', v_problem);
  end if;

  v_key := c.roll_prefix || '-' || c.year;
  insert into roll_counters (key, last_value) values (v_key, 1)
    on conflict (key) do update set last_value = roll_counters.last_value + 1 returning last_value into v_seq;

  update payments set payment_id = p_payment, status = 'paid', method = p_method, verified_via = p_via, updated_at = now() where id = pay.id;
  update applications set status = 'confirmed', confirmed_at = now(), hold_expires_at = null,
    roll_number = v_key || '-' || lpad(v_seq::text, 6, '0') where id = app.id;
  return jsonb_build_object('application_id', app.id, 'newly_confirmed', true, 'outcome', 'paid');
end $$;

-- The seat stays held until expiry so the candidate can retry.
create function fail_payment(p_order text) returns void language plpgsql as $$
begin
  update payments set status = 'failed', updated_at = now() where order_id = p_order and status = 'created';
  update applications set status = 'failed'
   where id in (select application_id from payments where order_id = p_order) and status = 'processing';
end $$;

create function refund_payment(p_payment text) returns void language plpgsql as $$
declare pay payments; v_was text;
begin
  select * into pay from payments where payment_id = p_payment for update;
  if not found or pay.status = 'refunded' then return; end if;
  v_was := pay.status;
  update payments set status = 'refunded', updated_at = now() where id = pay.id;
  -- Refunding an extra or unmatched payment must not cancel a good registration.
  if v_was = 'paid' then
    update applications set status = 'refunded', status_reason = 'Payment refunded' where id = pay.application_id;
  end if;
end $$;

create function webhook_seen(p_event text) returns boolean language sql as $$
  select exists (select 1 from webhook_events where event_id = p_event);
$$;
create function webhook_record(p_event text) returns void language sql as $$
  insert into webhook_events (event_id) values (p_event) on conflict do nothing;
$$;

create function log_email(p_app uuid, p_to text, p_template text, p_status text, p_ref text) returns void language sql as $$
  insert into email_logs (application_id, recipient, template, status, provider_reference) values (p_app, p_to, p_template, p_status, p_ref);
$$;

create function record_admit_card(p_app uuid) returns void language sql as $$
  insert into admit_cards (application_id, version)
  select p_app, coalesce(max(version), 0) + 1 from admit_cards where application_id = p_app
  on conflict do nothing;
$$;

create function verify_admit(p_token uuid) returns jsonb language sql as $$
  select coalesce((select jsonb_build_object('valid', a.status = 'confirmed', 'roll_number', a.roll_number,
     'exam_date', s.exam_date, 'session', s.session)
   from applications a left join exam_slots s on s.id = a.slot_id where a.verify_token = p_token),
   jsonb_build_object('valid', false));
$$;

-- ───────────────────────── admin ─────────────────────────

create function admin_role(p_user text) returns text language sql as $$
  select role from admin_users where user_id = p_user;
$$;

create function admin_overview() returns jsonb language sql as $$
  select jsonb_build_object(
    'cycles', coalesce((select jsonb_agg(to_jsonb(c) order by c.year desc) from exam_cycles c), '[]'::jsonb),
    'slots', coalesce((select jsonb_agg(to_jsonb(s) || jsonb_build_object(
        'confirmed', (select count(*) from applications a where a.slot_id = s.id and a.status = 'confirmed'),
        'taken', seats_taken(s.id),
        'present', (select count(*) from applications a where a.slot_id = s.id and a.attended_at is not null))
        order by s.exam_date, s.session) from exam_slots s), '[]'::jsonb),
    'questions', coalesce((select jsonb_agg(to_jsonb(q) order by q.prompt) from questions q), '[]'::jsonb),
    'counts', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) n from applications group by status) x), '{}'::jsonb),
    'revenue_paise', (select coalesce(sum(amount_paise), 0) from payments where status = 'paid'),
    'unmatched', (select count(*) from payments where status = 'unmatched'),
    'audit', coalesce((select jsonb_agg(to_jsonb(l) order by l.id desc) from
        (select * from admin_audit_logs order by id desc limit 100) l), '[]'::jsonb));
$$;

create function admin_applications(p_search text default '', p_slot uuid default null, p_status text default '')
returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.submitted_at desc), '[]'::jsonb) from (
    select a.id, a.reference, a.roll_number, a.status, a.submitted_at, a.attended_at, a.slot_id,
           k.full_name, k.email, k.phone, k.dob, k.gender, k.qualification, k.school, k.passing_year, k.marks,
           s.exam_date, s.session, s.venue, p.payment_id, p.amount_paise
    from applications a
    join candidates k on k.id = a.candidate_id
    left join exam_slots s on s.id = a.slot_id
    left join lateral (select * from payments where application_id = a.id and status = 'paid' limit 1) p on true
    where (p_slot is null or a.slot_id = p_slot)
      and (p_status = '' or a.status = p_status)
      and (p_search = '' or strpos(lower(concat_ws(' ', k.full_name, k.email, k.phone, a.roll_number, a.reference, s.exam_date, a.id)), lower(p_search)) > 0)
  ) x;
$$;

create function admin_payments(p_status text default '') returns jsonb language sql as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (
    select p.order_id, p.payment_id, p.amount_paise, p.currency, p.status, p.method, p.note, p.verified_via, p.created_at,
           a.reference, a.roll_number, a.email
    from payments p join applications a on a.id = p.application_id
    where p_status = '' or p.status = p_status
  ) x;
$$;

create function admin_save_cycle(p_admin text, p_data jsonb) returns uuid language plpgsql as $$
declare v exam_cycles; v_old exam_cycles; v_id uuid := nullif(p_data->>'id','')::uuid;
begin
  if v_id is not null then
    select * into v_old from exam_cycles where id = v_id for update;
    v := jsonb_populate_record(v_old, p_data - 'id');
    update exam_cycles set (title, year, institute_name, roll_prefix, fee_paise, eligibility_rules, syllabus, instructions,
      refund_policy, privacy_notice, contact_email, contact_phone, screening_required, question_count, pass_mark,
      test_duration_seconds, max_attempts, hold_minutes, status)
      = (v.title, v.year, v.institute_name, v.roll_prefix, v.fee_paise, v.eligibility_rules, v.syllabus, v.instructions,
      v.refund_policy, v.privacy_notice, v.contact_email, v.contact_phone, v.screening_required, v.question_count, v.pass_mark,
      v.test_duration_seconds, v.max_attempts, v.hold_minutes, v.status)
     where id = v_id;
  else
    insert into exam_cycles (title, year, institute_name, fee_paise)
    values (p_data->>'title', (p_data->>'year')::int, p_data->>'institute_name', (p_data->>'fee_paise')::int)
    returning id into v_id;
  end if;
  perform audit(p_admin, 'save_cycle', v_id::text, p_data::text);
  return v_id;
end $$;

create function admin_save_slot(p_admin text, p_data jsonb) returns uuid language plpgsql as $$
declare v exam_slots; v_id uuid := nullif(p_data->>'id','')::uuid; v_confirmed int;
begin
  if v_id is not null then
    select * into v from exam_slots where id = v_id for update;
    if not found then raise exception 'APP:Slot not found.'; end if;
    v := jsonb_populate_record(v, p_data - 'id' - 'exam_cycle_id');
    select count(*) into v_confirmed from applications where slot_id = v_id and status = 'confirmed';
    if v.capacity < v_confirmed then raise exception 'APP:Capacity cannot be below the % confirmed candidates.', v_confirmed; end if;
    update exam_slots set exam_date = v.exam_date, session = v.session, reporting_time = v.reporting_time,
      venue = v.venue, capacity = v.capacity, status = v.status where id = v_id;
  else
    insert into exam_slots (exam_cycle_id, exam_date, session, reporting_time, venue, capacity)
    values ((p_data->>'exam_cycle_id')::uuid, (p_data->>'exam_date')::date, p_data->>'session',
      p_data->>'reporting_time', p_data->>'venue', (p_data->>'capacity')::int) returning id into v_id;
  end if;
  perform audit(p_admin, 'save_slot', v_id::text, p_data::text);
  return v_id;
end $$;

create function admin_save_question(p_admin text, p_data jsonb) returns uuid language plpgsql as $$
declare v_id uuid := nullif(p_data->>'id','')::uuid;
begin
  if jsonb_array_length(p_data->'options') < 2
     or (p_data->>'correct_index')::int not between 0 and jsonb_array_length(p_data->'options') - 1 then
    raise exception 'APP:A question needs at least two options and a valid correct answer.';
  end if;
  if v_id is not null then
    update questions set prompt = p_data->>'prompt', options = p_data->'options',
      correct_index = (p_data->>'correct_index')::int, active = coalesce((p_data->>'active')::boolean, true) where id = v_id;
  else
    insert into questions (exam_cycle_id, prompt, options, correct_index)
    values ((p_data->>'exam_cycle_id')::uuid, p_data->>'prompt', p_data->'options', (p_data->>'correct_index')::int)
    returning id into v_id;
  end if;
  perform audit(p_admin, 'save_question', v_id::text, p_data->>'prompt');
  return v_id;
end $$;

create function admin_move(p_admin text, p_id uuid, p_slot uuid) returns void language plpgsql as $$
declare app applications; s exam_slots;
begin
  select * into app from applications where id = p_id for update;
  if not found or app.status <> 'confirmed' then raise exception 'APP:Only confirmed candidates can be moved.'; end if;
  select * into s from exam_slots where id = p_slot and exam_cycle_id = app.exam_cycle_id for update;
  if not found or s.status <> 'open' then raise exception 'APP:Target slot is not open.'; end if;
  if seats_taken(s.id, app.id) >= s.capacity then raise exception 'APP:Target slot is full.'; end if;
  update applications set slot_id = s.id where id = app.id;
  perform audit(p_admin, 'move_candidate', app.reference, coalesce(app.slot_id::text,'-') || ' -> ' || s.id);
end $$;

create function admin_cancel(p_admin text, p_id uuid, p_reason text) returns void language plpgsql as $$
declare app applications;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'APP:A reason is required.'; end if;
  update applications set status = 'cancelled', status_reason = p_reason, hold_expires_at = null
   where id = p_id and status <> 'cancelled' returning * into app;
  if not found then raise exception 'APP:Application not found or already cancelled.'; end if;
  perform audit(p_admin, 'cancel', app.reference, p_reason);
end $$;

create function admin_attendance(p_admin text, p_roll text, p_slot uuid default null) returns jsonb language plpgsql as $$
declare app applications;
begin
  select * into app from applications where roll_number = upper(trim(p_roll)) for update;
  if not found or app.status <> 'confirmed' then raise exception 'APP:No confirmed registration for that Roll Number.'; end if;
  if p_slot is not null and app.slot_id <> p_slot then raise exception 'APP:This candidate is booked in a different session.'; end if;
  if app.attended_at is null then
    update applications set attended_at = now() where id = app.id;
    perform audit(p_admin, 'attendance', app.roll_number, 'present');
  end if;
  return application_view(app.id) || jsonb_build_object('already_marked', app.attended_at is not null);
end $$;

create function admin_log(p_admin text, p_action text, p_ref text, p_summary text) returns void language sql as $$
  select audit(p_admin, p_action, p_ref, p_summary);
$$;

-- ───────────────────────── lock down ─────────────────────────

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
  -- These roles exist on Supabase only.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on all functions in schema public from public, anon, authenticated;
    revoke all on all tables in schema public from anon, authenticated;
    grant execute on all functions in schema public to service_role;
  end if;
end $$;
