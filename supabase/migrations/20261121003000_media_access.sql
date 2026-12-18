create function public.tn_file_access(p_file uuid,p_user uuid,p_token text)
returns setof public.tn_files language sql stable security definer set search_path='' as $$
  select f.* from public.tn_files f where f.id=p_file and f.retired_at is null
    and ((p_user is not null and f.owner_id=p_user)
      or (f.kind in ('avatar','portfolio') and public.tn_student_file_allowed(f.id,p_token,p_user))
      or (f.kind='logo' and public.tn_company_file_allowed(f.id,p_user)))
$$;
revoke all on function public.tn_file_access(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.tn_file_access(uuid,uuid,text) to service_role;

-- Retire abandoned uploads only when no portfolio or company record references them.
create function public.tn_media_garbage() returns setof public.tn_files
language plpgsql security definer set search_path='' as $$
begin
  update public.tn_files f set retired_at=now()
  where f.id in (select candidate.id from public.tn_files candidate
    where candidate.retired_at is null and candidate.created_at < now()-interval '1 day'
      and not exists(select from public.tn_students s where s.avatar_id=candidate.id)
      and not exists(select from public.tn_entries e where e.file_id=candidate.id)
      and not exists(select from public.tn_employers c where c.logo_id=candidate.id)
    order by candidate.created_at limit 8 for update skip locked)
    and f.retired_at is null;
  return query select f.* from public.tn_files f where f.retired_at is not null order by retired_at limit 8;
end
$$;
revoke all on function public.tn_media_garbage() from public, anon, authenticated;
grant execute on function public.tn_media_garbage() to service_role;
