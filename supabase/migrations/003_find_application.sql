-- "Find my application". Safe to run more than once.
create table if not exists lookup_attempts (email text not null, at timestamptz not null default now());
create index if not exists lookup_attempts_email on lookup_attempts (email, at);
alter table lookup_attempts enable row level security;

-- With p_dob and p_phone both null the caller only emails the result to p_email.
-- Otherwise both must match the application.
create or replace function find_applications(p_email text, p_dob date default null, p_phone text default null)
returns jsonb language plpgsql as $$
declare v_email text := lower(trim(p_email));
begin
  perform pg_advisory_xact_lock(hashtext('find:' || v_email));
  delete from lookup_attempts where at < now() - interval '1 hour';
  if (select count(*) from lookup_attempts where email = v_email) >= 5 then
    raise exception 'APP:Too many attempts for this email. Try again in an hour.';
  end if;
  insert into lookup_attempts (email) values (v_email);
  return coalesce((select jsonb_agg(x order by x.submitted_at desc) from (
    select a.id, a.access_token, a.reference, a.status, a.roll_number, a.submitted_at
    from applications a join candidates k on k.id = a.candidate_id
    where a.email = v_email
      and ((p_dob is null and p_phone is null)
        or (k.dob = p_dob and right(regexp_replace(k.phone, '\D', '', 'g'), 10) = right(regexp_replace(p_phone, '\D', '', 'g'), 10)))
    order by a.submitted_at desc limit 5) x), '[]'::jsonb);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on lookup_attempts from anon, authenticated;
    revoke execute on function find_applications(text, date, text) from public, anon, authenticated;
    grant execute on function find_applications(text, date, text) to service_role;
    grant all on lookup_attempts to service_role;
  end if;
end $$;
