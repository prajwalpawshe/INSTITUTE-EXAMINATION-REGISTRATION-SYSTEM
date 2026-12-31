-- Candidate photo and signature (small JPEGs, base64). Readable only through the API.
-- Safe to run more than once: the local server applies it on every start.
create table if not exists application_files (
  application_id uuid primary key references applications on delete cascade,
  photo text not null,
  signature text not null,
  updated_at timestamptz not null default now()
);
alter table application_files enable row level security;

-- Saves the form and the images together, or neither.
create or replace function save_application(p_data jsonb, p_token uuid, p_photo text, p_signature text)
returns jsonb language plpgsql as $$
declare r jsonb;
begin
  r := submit_application(p_data, p_token);
  insert into application_files (application_id, photo, signature) values ((r->>'id')::uuid, p_photo, p_signature)
    on conflict (application_id) do update set photo = excluded.photo, signature = excluded.signature, updated_at = now();
  return r;
end $$;

create or replace function get_application_files(p_id uuid) returns jsonb language sql as $$
  select coalesce((select jsonb_build_object('photo', photo, 'signature', signature)
    from application_files where application_id = p_id), '{}'::jsonb);
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on application_files from anon, authenticated;
    revoke execute on function save_application(jsonb, uuid, text, text), get_application_files(uuid) from public, anon, authenticated;
    grant execute on function save_application(jsonb, uuid, text, text), get_application_files(uuid) to service_role;
    grant all on application_files to service_role;
  end if;
end $$;
