-- Review the existing bio before a resume import. Only the owner can read the comparison value.
create or replace function public.tn_resume_import_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    own_id uuid := auth.uid();
    result jsonb;
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    select jsonb_build_object(
        'bio', p.bio,
        'contacts', jsonb_build_object('linkedin', p.linkedin, 'telegram', p.telegram, 'github', p.github),
        'skills', (select coalesce(jsonb_agg(distinct label), '[]')
            from public.tn_student_all_skills(own_id) linked
            join public.tn_skills s on s.id = linked.id
            cross join lateral unnest(array[s.name, s.name_ru]) label
            where nullif(label, '') is not null)
    ) into result from public.tn_students p where p.id = own_id;
    if result is null then
        raise exception 'Сначала заполните основные данные профиля.' using errcode = '22023';
    end if;
    return result;
end $$;

create function public.tn_import_resume_bio(p_bio text, p_expected text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    current_bio text;
    reviewed text := regexp_replace(p_bio, '^[[:space:]]+|[[:space:]]+$', '', 'g');
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Войдите в аккаунт студента.' using errcode = '42501';
    end if;
    if reviewed is null or length(reviewed) not between 1 and 300 or p_expected is null or length(p_expected) > 300 then
        raise exception 'Введите описание длиной от 1 до 300 символов.' using errcode = '22023', detail = 'bio';
    end if;
    select p.bio into current_bio from public.tn_students p where p.id = auth.uid() for update;
    if not found then
        raise exception 'Сначала заполните основные данные профиля.' using errcode = '22023';
    end if;
    if current_bio <> reviewed then
        if current_bio <> p_expected then
            raise exception 'Описание в профиле изменилось. Сверьте текст и подтвердите замену.'
                using errcode = 'PT409', detail = jsonb_build_object('current', current_bio)::text;
        end if;
        update public.tn_students set bio = reviewed where id = auth.uid();
    end if;
    return jsonb_build_object('kind', 'about', 'bio', reviewed);
end $$;
revoke all on function public.tn_import_resume_bio(text,text) from public, anon, authenticated;
grant execute on function public.tn_import_resume_bio(text,text) to authenticated;
