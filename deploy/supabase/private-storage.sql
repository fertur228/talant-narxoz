-- Выполните в SQL Editor своего проекта или через psql с ON_ERROR_STOP=1.
-- Для Django используйте TALANT_S3_BUCKET=talant-private и серверные S3-ключи.
begin;

do $$
begin
    if (select count(*) from pg_class where oid in
        ('storage.objects'::regclass, 'storage.buckets'::regclass) and relrowsecurity) <> 2 then
        raise exception 'Для приватного бакета включите RLS в storage.objects и storage.buckets';
    end if;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('talant-private', 'talant-private', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

-- Ограничения действуют даже при наличии общих разрешающих политик для других бакетов.
drop policy if exists talant_private_objects on storage.objects;
create policy talant_private_objects on storage.objects as restrictive
    for all to anon, authenticated using (bucket_id <> 'talant-private')
    with check (bucket_id <> 'talant-private');

drop policy if exists talant_private_bucket on storage.buckets;
create policy talant_private_bucket on storage.buckets as restrictive
    for all to anon, authenticated using (id <> 'talant-private')
    with check (id <> 'talant-private');

commit;
