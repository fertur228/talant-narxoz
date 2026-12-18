-- A card writes only its fields. Other open cards, the avatar, and skills
-- attached to achievements are independent of this edit.
create function public.tn_update_profile_section(p_section text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    allowed text[];
    ids uuid[];
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Редактировать профиль может только его владелец.' using errcode='42501';
    end if;
    allowed := case p_section
        when 'about' then array['bio']
        when 'contacts' then array['linkedin','telegram','github']
        when 'github' then array['github']
        when 'skills' then array['skills']
    end;
    if allowed is null or jsonb_typeof(p_data) is distinct from 'object'
        or p_data = '{}'::jsonb or p_data - allowed <> '{}'::jsonb then
        raise exception 'Проверьте поля выбранного раздела.' using errcode='22023';
    end if;
    perform 1 from public.tn_students where id=uid for update;
    if not found then raise exception 'Сначала заполните профиль студента.'; end if;

    if p_section = 'skills' then
        if jsonb_typeof(p_data->'skills') is distinct from 'array' then
            raise exception 'Выберите навыки из списка.' using errcode='22023';
        end if;
        if jsonb_array_length(p_data->'skills') > 100 then
            raise exception 'Выберите не более 100 навыков.' using errcode='22023';
        end if;
        ids := public.tn_resolve_skills(array(select value::uuid from jsonb_array_elements_text(p_data->'skills')));
        delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
        insert into public.tn_student_skills(student_id,skill_id)
            select uid,unnest(ids) on conflict do nothing;
        return jsonb_build_object('skills',ids);
    end if;

    if exists (select from jsonb_each(p_data) where jsonb_typeof(value) <> 'string') then
        raise exception 'Введите текстовое значение.' using errcode='22023';
    end if;
    if p_section = 'about' then
        if length(p_data->>'bio') > 300 then
            raise exception 'Сократите био до 300 символов.' using errcode='22023';
        end if;
        update public.tn_students set bio=p_data->>'bio' where id=uid;
    else
        -- Both the contacts and GitHub cards may change the GitHub URL.
        -- Omitted contact fields retain their latest stored values.
        update public.tn_students set linkedin=coalesce(p_data->>'linkedin',linkedin),
            telegram=coalesce(p_data->>'telegram',telegram),
            github=coalesce(p_data->>'github',github) where id=uid;
    end if;
    return p_data;
exception
    when check_violation then raise exception 'Проверьте адрес профиля в указанной социальной сети.' using errcode='22023';
    when invalid_text_representation then raise exception 'Выберите навык из справочника.' using errcode='22023';
end $$;

revoke all on function public.tn_update_profile_section(text,jsonb) from public, anon, authenticated;
grant execute on function public.tn_update_profile_section(text,jsonb) to authenticated;
notify pgrst,'reload schema';
