-- Admin tools: candidate details and edits, offline payments, deletes.
-- Safe to run more than once.
create or replace function admin_application(p_id uuid) returns jsonb language sql as $$
  select application_view(a.id) || jsonb_build_object(
    'dob', k.dob, 'gender', k.gender, 'alt_phone', k.alt_phone, 'address', k.address, 'qualification', k.qualification,
    'school', k.school, 'passing_year', k.passing_year, 'marks', k.marks)
  from applications a join candidates k on k.id = a.candidate_id where a.id = p_id;
$$;

create or replace function admin_update_candidate(p_admin text, p_id uuid, p_data jsonb) returns void language plpgsql as $$
declare app applications; v_email text := lower(trim(p_data->>'email'));
begin
  select * into app from applications where id = p_id for update;
  if not found then raise exception 'APP:Application not found.'; end if;
  update candidates set full_name = p_data->>'full_name', dob = (p_data->>'dob')::date, gender = p_data->>'gender',
    email = v_email, phone = p_data->>'phone', alt_phone = p_data->>'alt_phone', address = p_data->>'address',
    qualification = p_data->>'qualification', school = p_data->>'school',
    passing_year = (p_data->>'passing_year')::int, marks = (p_data->>'marks')::numeric
   where id = app.candidate_id;
  update applications set email = v_email where id = app.id;
  perform audit(p_admin, 'edit_candidate', app.reference, p_data->>'full_name');
end $$;

-- Fee received outside the website (cash, UPI, bank). Issues the Roll Number.
create or replace function admin_mark_paid(p_admin text, p_id uuid, p_method text, p_note text) returns jsonb language plpgsql as $$
declare app applications; c exam_cycles; r jsonb; v_order text := 'offline_' || gen_random_uuid();
begin
  select * into app from applications where id = p_id for update;
  if not found or app.status not in ('pending_payment','processing','failed') then
    raise exception 'APP:This application is not awaiting payment.';
  end if;
  if app.slot_id is null then raise exception 'APP:The candidate has not chosen an exam date yet.'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'APP:Enter the receipt or transaction number.'; end if;
  select * into c from exam_cycles where id = app.exam_cycle_id;
  insert into payments (application_id, order_id, amount_paise, currency, note)
  values (app.id, v_order, c.fee_paise, c.currency, p_note);
  r := confirm_payment(v_order, 'offline_pay_' || gen_random_uuid(), c.fee_paise, c.currency, p_method, 'admin');
  -- Raising rolls the payment row back.
  if not (r->>'newly_confirmed')::boolean then raise exception 'APP:%', coalesce(r->>'reason', 'Could not confirm.'); end if;
  perform audit(p_admin, 'mark_paid', app.reference, p_method || ' ' || p_note);
  return r;
end $$;

create or replace function admin_delete_slot(p_admin text, p_id uuid) returns void language plpgsql as $$
begin
  perform 1 from exam_slots where id = p_id for update;
  if not found then raise exception 'APP:Slot not found.'; end if;
  if exists (select 1 from applications where slot_id = p_id) then
    raise exception 'APP:Candidates are linked to this date. Set its status to closed instead.';
  end if;
  delete from exam_slots where id = p_id;
  perform audit(p_admin, 'delete_slot', p_id::text, '');
end $$;

create or replace function admin_delete_question(p_admin text, p_id uuid) returns void language plpgsql as $$
declare v_prompt text;
begin
  delete from questions where id = p_id returning prompt into v_prompt;
  if not found then raise exception 'APP:Question not found.'; end if;
  perform audit(p_admin, 'delete_question', p_id::text, v_prompt);
end $$;

-- New dates and questions now keep the status chosen on the form.
create or replace function admin_save_slot(p_admin text, p_data jsonb) returns uuid language plpgsql as $$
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
    insert into exam_slots (exam_cycle_id, exam_date, session, reporting_time, venue, capacity, status)
    values ((p_data->>'exam_cycle_id')::uuid, (p_data->>'exam_date')::date, p_data->>'session', p_data->>'reporting_time',
      p_data->>'venue', (p_data->>'capacity')::int, coalesce(p_data->>'status', 'open')) returning id into v_id;
  end if;
  perform audit(p_admin, 'save_slot', v_id::text, p_data::text);
  return v_id;
end $$;

create or replace function admin_save_question(p_admin text, p_data jsonb) returns uuid language plpgsql as $$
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
    insert into questions (exam_cycle_id, prompt, options, correct_index, active)
    values ((p_data->>'exam_cycle_id')::uuid, p_data->>'prompt', p_data->'options', (p_data->>'correct_index')::int,
      coalesce((p_data->>'active')::boolean, true)) returning id into v_id;
  end if;
  perform audit(p_admin, 'save_question', v_id::text, p_data->>'prompt');
  return v_id;
end $$;

do $$
declare f text;
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    foreach f in array array['admin_application(uuid)', 'admin_update_candidate(text,uuid,jsonb)',
      'admin_mark_paid(text,uuid,text,text)', 'admin_delete_slot(text,uuid)', 'admin_delete_question(text,uuid)',
      'admin_save_slot(text,jsonb)', 'admin_save_question(text,jsonb)'] loop
      execute format('revoke execute on function %s from public, anon, authenticated', f);
      execute format('grant execute on function %s to service_role', f);
    end loop;
  end if;
end $$;
