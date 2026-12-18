from __future__ import annotations

import secrets
from collections.abc import Callable
from functools import wraps
from itertools import chain
from pathlib import Path

from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.core.paginator import Paginator
from django.db import transaction
from django.db.models import Q, QuerySet
from django.http import FileResponse, Http404, HttpRequest, HttpResponse, JsonResponse, QueryDict
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from skills.models import Skill

from .attachments import CONTENT_TYPES, thumbnail
from .collections import collection_context
from .forms import EntryForm, ProfileForm, ProfileSectionForm, SharingForm
from .github_activity import read_activity
from .github_calendar import github_login
from .models import Course, PortfolioEntry, Specialty, StudentProfile

CATALOG_ROLES = ("university", "company")


def role_required(*roles: str) -> Callable:
    def decorator(view: Callable) -> Callable:
        @login_required
        @wraps(view)
        def guarded(request: HttpRequest, *args, **kwargs) -> HttpResponse:
            if not request.user.is_active or request.user.role not in roles:
                raise PermissionDenied
            return view(request, *args, **kwargs)

        return guarded

    return decorator


student_required = role_required("student")
catalog_required = role_required(*CATALOG_ROLES)


def portfolio(
    request: HttpRequest,
    person: StudentProfile,
    *,
    owner: bool = False,
    token: str = "",
    university_email: str = "",
    catalog_query: str | None = None,
    section: str = "",
    cards_only: bool = False,
) -> HttpResponse:
    share_url = ""
    if owner and person.share_token:
        share_url = request.build_absolute_uri(reverse("students:shared", args=[person.share_token]))
    login = github_login(person.github)
    activity_url = ""
    if login:
        activity_url = (
            reverse("students:shared_github_activity", args=[token])
            if token
            else reverse("students:github_activity", args=[person.pk])
        )
    template = "students/collection.html" if section else "students/portfolio.html"
    if cards_only:
        template = "students/collection_content.html" if section else "students/portfolio_cards.html"
    response = render(
        request,
        template,
        {
            "person": person,
            "owner": owner,
            "token": token,
            "share_url": share_url,
            "github_login": login,
            "github_activity_url": activity_url,
            "university_email": university_email,
            "catalog_query": catalog_query,
            "from_catalog": catalog_query is not None,
            **collection_context(
                person, owner=owner, token=token, catalog_query=catalog_query, section=section
            ),
        },
    )
    response["X-Robots-Tag"] = "noindex, nofollow, noarchive"
    response["Referrer-Policy"] = "same-origin"
    return response


@never_cache
@student_required
@require_GET
def profile(request: HttpRequest, section: str = "") -> HttpResponse:
    person = StudentProfile.objects.filter(user=request.user).select_related("course", "faculty").first()
    if person is None:
        return redirect("students:edit")
    return portfolio(request, person, owner=True, section=section)


def editor_return(request: HttpRequest, slug: str) -> str:
    if request.GET.get("from") == slug:
        return reverse("students:profile_collection", args=[slug])
    return reverse("students:profile")


@student_required
@require_http_methods(["GET", "POST"])
@transaction.atomic
def edit_profile(request: HttpRequest) -> HttpResponse:
    return_url = editor_return(request, "skills")
    person = StudentProfile.objects.select_for_update().filter(user=request.user).first()
    photo_url = reverse("students:asset", args=[person.pk, "photo", 0]) if person and person.photo else ""
    form = ProfileForm(
        request.POST if request.method == "POST" else None,
        request.FILES or None,
        instance=person or StudentProfile(user=request.user),
    )
    form.guard_against_stale_profile()
    if request.method == "POST" and form.is_valid():
        saved = form.save()
        messages.success(request, "Профиль сохранён.")
        if (
            request.GET.get("from") != "skills"
            and "github" in form.changed_data
            and github_login(saved.github)
        ):
            return redirect(reverse("students:profile", fragment="github-activity-heading"))
        return redirect(return_url)
    return render(
        request,
        "students/form.html",
        {
            "form": form,
            "title": "Редактировать профиль" if person else "Создать профиль",
            "cancel": bool(person),
            "editor_kind": "profile",
            "initial_photo": photo_url,
            "return_url": return_url,
            "return_collection": request.GET.get("from") == "skills",
        },
    )


def set_sharing(person: StudentProfile, enable: bool) -> None:
    if enable and not person.share_token:
        person.share_token = secrets.token_urlsafe(32)
    elif not enable:
        person.share_token = None
    person.save(update_fields=["share_token"])


@student_required
@require_http_methods(["GET", "POST"])
@transaction.atomic
def inline_section(request: HttpRequest, section: str) -> HttpResponse:
    person = get_object_or_404(StudentProfile.objects.select_for_update(), user=request.user)
    if section in ("projects", "certificates"):
        if request.method != "GET":
            raise Http404
        return redirect("students:profile_collection", section=section)

    data = request.POST if request.method == "POST" else None
    if section == "sharing":
        title = "Доступ к профилю"
        form = SharingForm(data, initial={"enabled": bool(person.share_token)}, auto_id="sharing_%s")
    elif section in ProfileSectionForm.sections:
        title = ProfileSectionForm.sections[section][0]
        form = ProfileSectionForm(data, instance=person, section=section, auto_id=section + "_%s")
    else:
        raise Http404
    if request.method == "POST":
        if not form.is_valid():
            return JsonResponse({"errors": form.errors}, status=422)
        if section == "sharing":
            set_sharing(person, form.cleaned_data["enabled"])
        else:
            form.save_section()
        return portfolio(request, person, owner=True, cards_only=True)
    return render(request, "students/inline_form.html", {"title": title, "form": form, "action": request.path})


@student_required
@require_POST
@transaction.atomic
def sharing(request: HttpRequest) -> HttpResponse:
    person = get_object_or_404(StudentProfile.objects.select_for_update(), user=request.user)
    enable = request.POST.get("enabled") == "1"
    set_sharing(person, enable)
    messages.success(request, "Доступ по ссылке включён." if enable else "Доступ по ссылке закрыт.")
    return redirect("students:profile")


@never_cache
@require_GET
def shared(request: HttpRequest, token: str, section: str = "") -> HttpResponse:
    person = get_object_or_404(StudentProfile, share_token=token, user__is_active=True)
    return portfolio(request, person, token=token, section=section)


def entry_result(request: HttpRequest, person: StudentProfile, kind: str) -> HttpResponse:
    slug = kind + "s"
    section = slug if request.GET.get("from") == slug else ""
    return portfolio(request, person, owner=True, section=section, cards_only=True)


@student_required
@require_http_methods(["GET", "POST"])
@transaction.atomic
def entry_form(request: HttpRequest, kind: str, pk: int | None = None) -> HttpResponse:
    if kind not in PortfolioEntry.Kind.values:
        raise Http404
    return_url = editor_return(request, kind + "s")
    person = get_object_or_404(StudentProfile.objects.select_for_update(), user=request.user)
    entry = (
        get_object_or_404(PortfolioEntry.objects.select_for_update(), pk=pk, profile=person, kind=kind)
        if pk
        else PortfolioEntry(profile=person, kind=kind)
    )
    # ModelForm validation can apply an unsaved replacement to its instance.
    stored_attachment = (
        {"pk": entry.pk, "profile_id": person.pk, "title": entry.title, "is_pdf": entry.is_pdf}
        if entry.file
        else None
    )
    form = EntryForm(
        request.POST if request.method == "POST" else None, request.FILES or None, instance=entry, kind=kind,
        auto_id=kind + "_%s" if request.headers.get("X-Talant-Inline") == "1" else "id_%s",
    )
    inline = request.headers.get("X-Talant-Inline") == "1"
    if request.method == "POST" and form.is_valid():
        if not pk:
            entry.submission_key = form.cleaned_data["submission"]
        replay = (
            not pk
            and entry.submission_key
            and person.entries.filter(kind=kind, submission_key=entry.submission_key).exists()
        )
        if not replay:
            form.save()
        if inline:
            return entry_result(request, person, kind)
        # A retried response can arrive after the original message cookie was received.
        queue = messages.get_messages(request)
        already_queued = replay and any(str(message) == "Запись сохранена." for message in queue)
        queue.used = False
        if not already_queued:
            messages.success(request, "Запись сохранена.")
        return redirect(return_url)
    action = "Редактировать" if pk else "Добавить"
    noun = "проект" if kind == "project" else "сертификат"
    query = {"from": kind + "s"} if request.GET.get("from") == kind + "s" else None
    delete_url = reverse("students:entry_delete", args=[pk], query=query) if pk else ""
    if inline:
        if request.method == "POST":
            return JsonResponse({"errors": form.errors}, status=422)
        return render(request, "students/entry_dialog_form.html", {
            "title": f"{action} {noun}", "editor_kind": kind, "form": form,
            "stored_attachment": stored_attachment, "action": request.get_full_path(),
            "delete_url": delete_url, "entry": entry,
        })
    return render(
        request,
        "students/form.html",
        {
            "form": form,
            "title": f"{action} {noun}",
            "cancel": True,
            "editor_kind": kind,
            "delete_url": delete_url,
            "stored_attachment": stored_attachment,
            "return_url": return_url,
            "return_collection": request.GET.get("from") == kind + "s",
        },
    )


@student_required
@require_http_methods(["GET", "POST"])
@transaction.atomic
def delete_entry(request: HttpRequest, pk: int) -> HttpResponse:
    entry = get_object_or_404(PortfolioEntry.objects.select_for_update(), pk=pk, profile__user=request.user)
    return_url = editor_return(request, entry.kind + "s")
    inline = request.headers.get("X-Talant-Inline") == "1"
    if request.method == "POST":
        person = entry.profile
        entry.delete()
        if inline:
            return entry_result(request, person, entry.kind)
        messages.success(request, "Запись удалена.")
        return redirect(return_url)
    if inline:
        return render(request, "students/inline_form.html", {
            "title": "Удалить запись?", "delete_entry": entry, "action": request.path,
        })
    return render(request, "students/delete.html", {"entry": entry, "return_url": return_url})


CATALOG_FIELDS = ("name", "skill", "course", "specialty", "status", "projects")


def catalog_params(request: HttpRequest, *, include_page: bool = False) -> QueryDict:
    params = QueryDict(mutable=True)
    for field in CATALOG_FIELDS:
        value = request.GET.get(field, "").strip()
        if value:
            params[field] = value
    if include_page and request.GET.get("page", "").isdigit():
        params["page"] = request.GET["page"]
    return params


@never_cache
@catalog_required
@require_GET
def catalog(request: HttpRequest) -> HttpResponse:
    people = StudentProfile.objects.filter(user__is_active=True).select_related(
        "user", "course", "faculty", "specialty"
    )
    params = catalog_params(request)
    filters = {key: params.get(key, "") for key in CATALOG_FIELDS}
    if filters["name"]:
        query = " ".join(filters["name"].casefold().split())
        if query.startswith("@"):
            people = people.filter(user__handle__istartswith=query[1:]) if query[1:] else people.none()
        else:
            people = people.filter(Q(search_name__contains=query) | Q(user__handle__istartswith=query))
    if filters["skill"]:
        matching = Skill.objects.search(filters["skill"]).values_list("id", flat=True)
        people = people.filter(Q(skills__in=matching) | Q(entries__skills__in=matching))
    for field in ("course", "specialty"):
        value = filters[field]
        if value:
            if value.isascii() and value.isdigit() and len(value) < 10:
                people = people.filter(**{field + "_id": int(value)})
            else:
                people = people.none()
    if filters["status"]:
        people = people.filter(search_status=filters["status"])
    if filters["projects"] == "1":
        people = people.filter(open_projects=True)
    page = Paginator(people.distinct(), 24).get_page(request.GET.get("page"))
    # Fetch skills from all three origins for this page in batches.
    people_on_page = page.object_list.prefetch_related("skills", "entries__skills")
    for person in people_on_page:
        related = (skill for entry in person.entries.all() for skill in entry.skills.all())
        labels = dict.fromkeys(str(skill) for skill in chain(person.skills.all(), related))
        person.skill_preview = list(labels)[:3]
    page.object_list = list(people_on_page)
    courses = list(Course.objects.all())
    course_names = {str(course.pk): str(course) for course in courses}
    specialties = list(Specialty.digital_school_programs())
    specialty_names = {str(specialty.pk): specialty.name for specialty in specialties}
    statuses = dict(StudentProfile.Status.choices)
    labels = {
        "name": filters["name"],
        "skill": f"Навык: {filters['skill']}",
        "course": course_names.get(filters["course"], "Выбранный курс"),
        "specialty": specialty_names.get(filters["specialty"], "Выбранная специальность"),
        "status": statuses.get(filters["status"], "Выбранный статус"),
        "projects": "Проекты университета",
    }
    chips = []
    for field in params:
        remaining = params.copy()
        remaining.pop(field)
        chips.append({"label": labels[field], "query": remaining.urlencode()})
    count = page.paginator.count
    last_digit = count % 10
    noun = "студентов"
    if not 11 <= count % 100 <= 14:
        if last_digit == 1:
            noun = "студент"
        elif 2 <= last_digit <= 4:
            noun = "студента"
    catalog_query = params.copy()
    if page.number > 1:
        catalog_query["page"] = str(page.number)
    return render(
        request,
        "students/catalog.html",
        {
            "page": page,
            "filters": filters,
            "params": params.urlencode(),
            "catalog_query": catalog_query.urlencode(),
            "courses": courses,
            "specialties": specialties,
            "chips": chips,
            "filter_count": sum(bool(filters[key]) for key in ("course", "specialty", "status", "projects")),
            "count_label": f"{count} {noun}",
            "statuses": StudentProfile.Status.choices,
        },
    )


@never_cache
@catalog_required
@require_GET
def detail(request: HttpRequest, pk: int, section: str = "") -> HttpResponse:
    person = get_object_or_404(StudentProfile.objects.select_related("user"), pk=pk, user__is_active=True)
    return portfolio(
        request,
        person,
        university_email=person.user.email if request.user.role == "university" else "",
        catalog_query=catalog_params(request, include_page=True).urlencode(),
        section=section,
    )


def visible_profiles(request: HttpRequest, token: str) -> QuerySet[StudentProfile]:
    people = StudentProfile.objects.filter(user__is_active=True)
    if token:
        return people.filter(share_token=token)
    if not request.user.is_authenticated or not request.user.is_active:
        return people.none()
    if request.user.role in CATALOG_ROLES:
        return people
    return people.filter(user=request.user, user__role="student")


@never_cache
@require_GET
def github_activity(request: HttpRequest, pk: int | None = None, token: str = "") -> JsonResponse:
    people = visible_profiles(request, token)
    if pk is not None:
        people = people.filter(pk=pk)
    person = people.values("pk", "github").first()
    login = github_login(person["github"]) if person else None
    response = JsonResponse({"state": "not_found"}, status=404)
    if login:
        activity = read_activity(login)
        # The owner can revoke the link or change accounts while GitHub responds.
        if people.filter(pk=person["pk"], github=person["github"]).exists():
            response = JsonResponse(activity)
    response["X-Robots-Tag"] = "noindex, nofollow, noarchive"
    response["Referrer-Policy"] = "no-referrer"
    return response


@never_cache
@require_GET
def asset(request: HttpRequest, pk: int, kind: str, resource_id: int = 0, token: str = "") -> HttpResponse:
    grant = visible_profiles(request, token).filter(pk=pk)
    person = get_object_or_404(grant)
    if kind == "photo":
        field, name = person.photo, "Фото"
    elif kind in {"entry", "entry-view", "entry-preview"}:
        entry = get_object_or_404(PortfolioEntry, pk=resource_id, profile=person)
        field, name = entry.file, entry.title
    else:
        raise Http404
    if not field:
        raise Http404
    extension = Path(field.name).suffix.lower()
    if extension not in CONTENT_TYPES or (kind == "photo" and extension == ".pdf"):
        raise Http404
    try:
        stream = field.open("rb")
    except FileNotFoundError as error:
        raise Http404 from error
    if kind == "entry-preview":
        with stream:
            image = thumbnail(stream, extension)
        # A slow render may outlive the link or a concurrent file replacement.
        if not grant.filter(entries__pk=resource_id, entries__file=field.name).exists():
            raise Http404
        response = HttpResponse(image, content_type="image/webp", status=200 if image else 422)
    else:
        response = FileResponse(
            stream,
            content_type=CONTENT_TYPES[extension],
            as_attachment=kind == "entry",
            filename=name + extension,
        )
    response["X-Robots-Tag"] = "noindex, nofollow, noarchive"
    response["X-Content-Type-Options"] = "nosniff"
    response["Referrer-Policy"] = "no-referrer"
    response["Content-Security-Policy"] = "default-src 'none'; sandbox"
    return response
