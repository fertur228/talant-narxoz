-- Staff can correct any existing employer, including a name-only inline partner.
-- This is a patch by employer UUID. It cannot create or transfer an employer.
create function public.tn_update_company(p_employer uuid,p_data jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  current_company public.tn_employers%rowtype;
  company_name text; about text; website_ text; contact_ text; logo uuid;
begin
  if public.tn_role() is distinct from 'university' then
    raise exception 'Исправлять сведения о компании может сотрудник университета.' using errcode='42501';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Передайте поля профиля компании.' using errcode='22023';
  end if;
  select * into current_company from public.tn_employers where id=p_employer for update;
  if not found then raise exception 'Компания не найдена.' using errcode='P0002'; end if;
  company_name:=public.tn_job_section(p_data,'name',current_company.name,150);
  about:=public.tn_job_section(p_data,'description',current_company.description,2000);
  contact_:=public.tn_job_section(p_data,'contact',current_company.contact,250);
  website_:=public.tn_job_section(p_data,'website',current_company.website,500);
  if company_name='' then raise exception 'Укажите название компании.' using errcode='22023',detail='name'; end if;
  if p_data?'website' and website_<>'' and website_ !~* '^https?://([[:alnum:]]([[:alnum:]-]*[[:alnum:]])?([.][[:alnum:]]([[:alnum:]-]*[[:alnum:]])?)*|\[[[:xdigit:]:.]+\])(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$' then
    raise exception 'Введите полный адрес сайта с https:// или http://.' using errcode='22023',detail='website';
  end if;
  logo:=current_company.logo_id;
  if p_data?'logo_id' then
    begin
      logo:=nullif(p_data->>'logo_id','')::uuid;
    exception when invalid_text_representation then
      raise exception 'Выберите загруженное изображение.' using errcode='22023',detail='logo';
    end;
    if logo is not null and not exists(select from public.tn_files f where f.id=logo and f.kind='logo' and f.retired_at is null
        and f.mime_type in ('image/jpeg','image/png','image/webp') and
        (f.id=current_company.logo_id or (f.owner_id=auth.uid() and not exists(
          select from public.tn_employers e where e.logo_id=f.id and e.id<>p_employer))) for share) then
      raise exception 'Выберите загруженное вами изображение.' using errcode='22023',detail='logo';
    end if;
  end if;
  update public.tn_employers set name=company_name,description=about,website=website_,contact=contact_,logo_id=logo where id=p_employer;
  return p_employer;
end $$;
revoke all on function public.tn_update_company(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.tn_update_company(uuid,jsonb) to authenticated;
