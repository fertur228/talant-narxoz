-- A representative submits only the fields changed since opening the shared card.
create function public.tn_patch_own_company(p_employer uuid,p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  company public.tn_employers%rowtype;
begin
  if public.tn_role() is distinct from 'company' or p_employer is null
    or public.tn_lock_company_member(auth.uid()) is distinct from p_employer then
    raise exception 'У вас больше нет доступа к этому профилю компании.' using errcode='42501';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Передайте поля профиля компании.' using errcode='22023';
  end if;
  select * into strict company from public.tn_employers where id=p_employer for update;
  return public.tn_save_employer(p_employer,jsonb_build_object(
    'name',company.name,'description',company.description,'website',company.website,
    'contact',company.contact,'logo_id',company.logo_id) || p_data,false);
end $$;
revoke all on function public.tn_patch_own_company(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tn_patch_own_company(uuid,jsonb) to authenticated;
