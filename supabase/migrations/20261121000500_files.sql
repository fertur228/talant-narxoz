-- Object names never leave the file gateway.
create table public.tn_files (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.tn_accounts(id) on delete cascade,
  kind text not null check (kind in ('portfolio','avatar','logo')),
  display_name text not null check (length(display_name) between 1 and 180),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  created_at timestamptz not null default now(),
  retired_at timestamptz
);
alter table public.tn_files enable row level security;
revoke all on public.tn_files from public, anon, authenticated;
grant select on public.tn_files to authenticated;
grant all on public.tn_files to service_role;
create policy tn_files_own on public.tn_files for select to authenticated
  using (owner_id=auth.uid() and public.tn_role() is not null and retired_at is null);
create function public.tn_retire_file(p_id uuid) returns void language sql security definer set search_path='' as $$
  update public.tn_files set retired_at=now() where id=p_id and retired_at is null
$$;
revoke all on function public.tn_retire_file(uuid) from public, anon, authenticated;
grant execute on function public.tn_retire_file(uuid) to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('tn-private','tn-private',false,10485760,array['image/png','image/jpeg','image/webp','application/pdf']);
create policy tn_private_objects on storage.objects as restrictive for all to anon,authenticated
  using(bucket_id <> 'tn-private') with check(bucket_id <> 'tn-private');
create policy tn_private_bucket on storage.buckets as restrictive for all to anon,authenticated
  using(id <> 'tn-private') with check(id <> 'tn-private');
