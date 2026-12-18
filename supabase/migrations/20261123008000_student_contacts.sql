-- Contact details are deliberately empty until the owner supplies them; login email stays separate.
alter table public.tn_students
    add column phone text not null default '',
    add column contact_email text not null default '',
    add constraint tn_student_phone_format check (phone='' or (
        length(phone)<=40 and phone ~ '^[+]?[0-9 ()-]+$'
        and length(translate(phone,'+ ()-','')) between 7 and 15
    )),
    add constraint tn_student_contact_email_format check (contact_email='' or (
        length(contact_email)<=254 and length(split_part(contact_email,'@',1))<=64
        and contact_email ~ $mail$^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+([.][A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$$mail$
        and contact_email !~* '%(0a|0d)'
    ));

-- Both edit surfaces report the failing control, while keeping unrelated validation intact.
create function public.tn_report_contact_constraint(p_constraint text) returns void
language plpgsql set search_path='' as $$
begin
    if p_constraint='tn_student_phone_format' then
        raise exception 'Введите от 7 до 15 цифр. Можно использовать + в начале номера, пробелы, скобки и дефисы.'
            using errcode='22023',detail='phone';
    elsif p_constraint='tn_student_contact_email_format' then
        raise exception 'Введите электронную почту в формате name@example.com.'
            using errcode='22023',detail='contact_email';
    end if;
end $$;
revoke all on function public.tn_report_contact_constraint(text) from public, anon, authenticated, service_role;

create or replace function public.tn_save_student(p_data jsonb, p_skills uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ids uuid[];
    avatar uuid := nullif(p_data->>'avatar_id','')::uuid;
    original uuid := nullif(p_data->>'avatar_original_id','')::uuid;
    crop jsonb := nullif(p_data->'avatar_crop', 'null'::jsonb);
    previous public.tn_students;
    failed_check text;
    status text;
    frame text;
begin
    if public.tn_role() is distinct from 'student' then raise exception 'Редактировать профиль может только студент.'; end if;
    -- Updating the owner's handle serializes concurrent profile saves, even the first.
    if (p_data?'phone' and jsonb_typeof(p_data->'phone') is distinct from 'string') then
        raise exception 'Введите номер телефона текстом.' using errcode='22023',detail='phone';
    end if;
    if (p_data?'contact_email' and jsonb_typeof(p_data->'contact_email') is distinct from 'string') then
        raise exception 'Введите адрес почты текстом.' using errcode='22023',detail='contact_email';
    end if;
    perform public.tn_set_handle(p_data->>'handle');
    select * into previous from public.tn_students where id=uid for update;
    status := coalesce(p_data->>'search_status', previous.search_status, 'none');
    frame := coalesce(p_data->>'avatar_frame', previous.avatar_frame, 'none');
    if status not in ('job','internship','none') or frame not in ('job','internship','working','none') then
        raise exception 'Выберите допустимые статус поиска и ободок.' using errcode='22023';
    end if;
    if frame <> 'none' then
        -- Without a submitted status, an explicit frame carries its status.
        -- For conflicting legacy submissions the catalog status wins, even on retry.
        if not (p_data ? 'search_status') then
            status := case frame when 'working' then 'none' else frame end;
        else
            frame := case status when 'none' then 'working' else status end;
        end if;
    end if;
    perform public.tn_check_student_file(avatar,'avatar');
    if not (p_data ? 'avatar_original_id') and avatar=previous.avatar_id then
        -- Clients opened before the upgrade can still save unrelated fields.
        original := previous.avatar_original_id;
        crop := previous.avatar_crop;
    end if;
    if original is not null and original=previous.avatar_id and previous.avatar_original_id is null and avatar<>original then
        -- First edit of a legacy uncropped avatar. Reuse the stored bytes without
        -- downloading and uploading them again. The new crop becomes the shareable image.
        perform public.tn_check_student_file(original,'avatar');
        update public.tn_files set kind='avatar_original' where id=original;
    else
        perform public.tn_check_student_file(original,'avatar_original');
    end if;
    ids := public.tn_resolve_skills(coalesce(p_skills,'{}'::uuid[]));
    insert into public.tn_students (id,full_name,course,faculty,specialty,bio,search_status,open_projects,
        avatar_frame,avatar_id,avatar_original_id,avatar_crop,linkedin,telegram,github,phone,contact_email)
    values(uid,btrim(p_data->>'full_name'),(p_data->>'course')::smallint,p_data->>'faculty',nullif(p_data->>'specialty',''),
        coalesce(p_data->>'bio',''),status,coalesce((p_data->>'open_projects')::boolean,false),
        frame,avatar,original,crop,
        coalesce(p_data->>'linkedin',''),coalesce(p_data->>'telegram',''),coalesce(p_data->>'github',''),
        coalesce(btrim(p_data->>'phone'),previous.phone,''),coalesce(btrim(p_data->>'contact_email'),previous.contact_email,''))
    on conflict (id) do update set full_name=excluded.full_name,course=excluded.course,faculty=excluded.faculty,
        specialty=excluded.specialty,bio=excluded.bio,search_status=excluded.search_status,open_projects=excluded.open_projects,
        avatar_frame=excluded.avatar_frame,avatar_id=excluded.avatar_id,avatar_original_id=excluded.avatar_original_id,
        avatar_crop=excluded.avatar_crop,linkedin=excluded.linkedin,telegram=excluded.telegram,github=excluded.github,
        phone=excluded.phone,contact_email=excluded.contact_email;
    delete from public.tn_student_skills where student_id=uid and not skill_id=any(ids);
    insert into public.tn_student_skills(student_id,skill_id) select uid,unnest(ids) on conflict do nothing;
exception when check_violation then
    get stacked diagnostics failed_check=constraint_name;
    perform public.tn_report_contact_constraint(failed_check);
    raise;
end $$;

create or replace function public.tn_update_profile_section(p_section text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    allowed text[];
    failed_check text;
    ids uuid[];
begin
    if public.tn_role() is distinct from 'student' then
        raise exception 'Редактировать профиль может только его владелец.' using errcode='42501';
    end if;
    allowed := case p_section
        when 'about' then array['bio']
        when 'contacts' then array['linkedin','telegram','github','phone','contact_email']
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
            github=coalesce(p_data->>'github',github),
            phone=coalesce(btrim(p_data->>'phone'),phone),
            contact_email=coalesce(btrim(p_data->>'contact_email'),contact_email) where id=uid;
    end if;
    return p_data;
exception
    when check_violation then
        get stacked diagnostics failed_check=constraint_name;
        perform public.tn_report_contact_constraint(failed_check);
        raise exception 'Проверьте адрес профиля в указанной социальной сети.' using errcode='22023';
    when invalid_text_representation then raise exception 'Выберите навык из справочника.' using errcode='22023';
end $$;

create or replace function public.tn_student_profile(p_student uuid default null,p_token text default '',p_section text default '')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
    person public.tn_students; uid uuid := auth.uid(); owner boolean; payload jsonb;
    section text; cap int; entry_kind text; total int; items jsonb;
begin
    if coalesce(p_section,'') not in ('','projects','certificates','skills') then return null; end if;
    if nullif(p_token,'') is not null then
        select s.* into person from public.tn_students s join public.tn_shares g on g.student_id=s.id where g.token=p_token;
    else
        if public.tn_role() is null or (p_student is not null and p_student<>uid and not public.tn_can_browse_students(uid)) then return null; end if;
        select s.* into person from public.tn_students s where s.id=coalesce(p_student,uid);
    end if;
    if person.id is null or not exists(
        select 1 from public.tn_verified_accounts a where a.id=person.id and a.role='student'
    ) then return null; end if;
    owner := coalesce(person.id=uid and coalesce(p_token,'')='',false);
    -- Only fields explicitly meant for portfolio visitors are eligible for this projection.
    payload := jsonb_build_object('full_name',person.full_name,'course',person.course,'faculty',person.faculty,
        'specialty',person.specialty,'bio',person.bio,'search_status',person.search_status,'open_projects',person.open_projects,
        'avatar_frame',person.avatar_frame,'avatar_id',person.avatar_id,'linkedin',person.linkedin,'telegram',person.telegram,
        'github',person.github,'phone',person.phone,'contact_email',person.contact_email,'section_order',person.section_order,
        'handle',(select handle from public.tn_handles where account_id=person.id),'owner',owner);
    if owner then
        payload := payload || jsonb_build_object('avatar_original_id',person.avatar_original_id,'avatar_crop',person.avatar_crop,
            'share_token',(select token from public.tn_shares where student_id=uid),
            'manual_skills',coalesce((select jsonb_agg(skill_id order by added_at,skill_id) from public.tn_student_skills where student_id=uid),'[]'::jsonb));
    end if;
    if not owner and nullif(p_token,'') is null and public.tn_role()='university' then
        payload := payload || jsonb_build_object('university_email',(select email from auth.users where id=person.id));
    end if;
    foreach section in array array['projects','certificates','skills'] loop
        if coalesce(p_section,'')<>'' and section<>p_section then continue; end if;
        cap := case when section=p_section then null else 1 end;
        if section='skills' then
            select count(*) into total from public.tn_student_all_skills(person.id);
            select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'name',q.name) order by q.last_added desc,q.name,q.id),'[]'::jsonb)
                into items from (select * from public.tn_student_all_skills(person.id) order by last_added desc,name,id limit cap) q;
        else
            entry_kind := case when section='projects' then 'project' else 'certificate' end;
            select count(*) into total from public.tn_entries where student_id=person.id and kind=entry_kind;
            select coalesce(jsonb_agg(public.tn_entry_data(q.entry) order by q.effective_date desc, q.added_at desc,q.id desc),'[]'::jsonb) into items
            from (select e as entry,case when entry_kind='certificate' then coalesce(e.issued_on,(e.added_at at time zone 'UTC')::date) end effective_date,e.added_at,e.id
                from public.tn_entries e where e.student_id=person.id and e.kind=entry_kind
                order by effective_date desc,e.added_at desc,e.id desc limit cap) q;
        end if;
        payload := payload || jsonb_build_object(section,jsonb_build_object('count',total,'items',items));
    end loop;
    return payload;
end $$;

notify pgrst, 'reload schema';
