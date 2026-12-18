from __future__ import annotations

import re
from collections.abc import Callable
from datetime import timedelta
from functools import wraps

from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q
from django.http import FileResponse, Http404, HttpRequest, HttpResponse, JsonResponse, QueryDict
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from skills.models import Skill

from .forms import EmployerForm, ExtensionForm, PartnerForm, StaffEmployerForm, VacancyForm
from .models import Employer, EmployerInvitation, EmployerMembership, Vacancy, employer_name_key
from .team import current_company


def roles(*allowed: str) -> Callable:
    def decorate(view: Callable) -> Callable:
        @login_required
        @wraps(view)
        def checked(request: HttpRequest, *args, **kwargs) -> HttpResponse:
            if not request.user.is_active or request.user.role not in allowed:
                raise PermissionDenied
            return view(request, *args, **kwargs)

        return checked

    return decorate


def may_edit(user, vacancy: Vacancy, company: Employer | None) -> bool:
    if company:
        return vacancy.employer_id == company.pk and vacancy.author.role == "company"
    return (
        user.is_authenticated
        and user.is_active
        and user.role == "university"
        and vacancy.author_id == user.pk
    )


def company_context_changed(request: HttpRequest, company: Employer | None) -> bool:
    expected = request.POST.get("expected_employer")
    return expected is not None and expected != (str(company.pk) if company else "")


def company_changed_response(request: HttpRequest) -> HttpResponse:
    return render(request, "jobs/company_changed.html", status=409)


def board_params(source: QueryDict) -> QueryDict:
    # Only board controls travel with a vacancy. The destination always stays local.
    params = QueryDict(mutable=True)
    for key in ("q", "kind", "employment", "work_format", "skill", "sort", "page"):
        if value := source.get(key, "").strip()[:150]:
            params[key] = value
    return params


@require_GET
def board(request: HttpRequest) -> HttpResponse:
    jobs = Vacancy.objects.live().select_related("employer").prefetch_related("skills")
    query = request.GET.get("q", "").strip()[:150]
    if query:
        pattern = re.escape(query)
        jobs = jobs.filter(
            Q(title__iregex=pattern)
            | Q(employer__name__iregex=pattern)
            | Q(skills__in=Skill.objects.search(query))
        ).distinct()
    for field in ("kind", "employment", "work_format"):
        if value := request.GET.get(field):
            jobs = jobs.filter(**{field: value})
    skill = request.GET.get("skill", "").strip()[:150]
    if skill:
        jobs = jobs.filter(skills__in=Skill.objects.search(skill)).distinct()
    sort = request.GET.get("sort", "new")
    ordering = {
        "new": ("-published_at", "-pk"),
        "old": ("published_at", "pk"),
        "deadline": ("deadline", "pk"),
    }
    jobs = jobs.order_by(*ordering.get(sort, ordering["new"]))
    page = Paginator(jobs, 12).get_page(request.GET.get("page"))
    params = board_params(request.GET)
    params.pop("page", None)
    list_params = params.copy()
    if page.number > 1:
        list_params["page"] = str(page.number)
    type_links = []
    for key, label in [("", "Все"), ("internship", "Стажировки"), ("job", "Работа")]:
        link = params.copy()
        if key:
            link["kind"] = key
        else:
            link.pop("kind", None)
        type_links.append((label, link.urlencode(), params.get("kind", "") == key))
    filters = []
    for key, label, values in [
        ("q", "Поиск", {}),
        ("kind", "Тип", dict(Vacancy.Kind.choices)),
        ("employment", "Занятость", dict(Vacancy.Employment.choices)),
        ("work_format", "Формат", dict(Vacancy.Format.choices)),
        ("skill", "Навык", {}),
    ]:
        if value := params.get(key):
            without = params.copy()
            without.pop(key)
            filters.append((f"{label} · {values.get(value, value)}", without.urlencode()))
    extra_count = sum(bool(params.get(key)) for key in ("employment", "work_format", "skill"))

    return render(
        request,
        "jobs/board.html",
        {
            "page": page,
            "q": query,
            "skill_text": skill,
            "params": params.urlencode(),
            "sort": sort,
            "type_links": type_links,
            "list_params": list_params.urlencode(),
            "extra_count": extra_count,
            "active_filters": filters,
            "filtered": any(key in params for key in ("q", "kind", "employment", "work_format", "skill")),
            "formats": Vacancy.Format.choices,
            "employments": Vacancy.Employment.choices,
        },
    )


@require_GET
def detail(request: HttpRequest, pk: int) -> HttpResponse:
    job = get_object_or_404(
        Vacancy.objects.select_related("employer__representative", "author").prefetch_related("skills"), pk=pk
    )
    live = Vacancy.objects.live().filter(pk=pk).exists()
    staff = request.user.is_authenticated and request.user.role == "university" and request.user.is_active
    company = current_company(request.user)
    own_company = company is not None and company.pk == job.employer_id
    if not (live or staff or own_company):
        raise Http404
    editable = may_edit(request.user, job, company)
    if request.GET.get("source") == "board" or not (own_company or staff):
        back_url = reverse("jobs:board", query=board_params(request.GET), fragment=f"vacancy-{pk}")
    else:
        back_url = reverse("jobs:manage")
    return render(
        request, "jobs/detail.html", {"job": job, "live": live, "editable": editable, "back_url": back_url}
    )


def save_company_card(form: EmployerForm, original_logo: str) -> bool:
    saved = form.instance
    try:
        with transaction.atomic():
            saved.save()
    except IntegrityError:
        if saved.logo and saved.logo.name != original_logo and saved.logo._committed:
            saved.logo.storage.delete(saved.logo.name)
            saved.logo = original_logo
        if (
            saved.created_from_vacancy
            and Employer.objects.filter(name_key=employer_name_key(saved.name), created_from_vacancy=True)
            .exclude(pk=saved.pk)
            .exists()
        ):
            form.add_error("name", "Карточка работодателя с таким названием уже есть.")
            return False
        raise
    if original_logo and original_logo != saved.logo.name:
        transaction.on_commit(lambda: saved.logo.storage.delete(original_logo))
    return True


@roles("university")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def employer_edit(request: HttpRequest, pk: int) -> HttpResponse:
    employer = get_object_or_404(Employer.objects.select_for_update(), pk=pk)
    original_logo = employer.logo.name or ""
    form = StaffEmployerForm(
        request.POST if request.method == "POST" else None, request.FILES or None, instance=employer
    )
    if request.method == "POST" and form.is_valid() and save_company_card(form, original_logo):
        messages.success(request, "Карточка компании сохранена.")
        return redirect(reverse("jobs:companies", fragment=f"employer-{employer.pk}"))
    return render(
        request, "jobs/company_profile.html", {"form": form, "employer": employer, "staff_edit": True}
    )


@roles("company")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def company_profile(request: HttpRequest) -> HttpResponse:
    employer = current_company(request.user, writing=request.method == "POST")
    if request.method == "POST" and company_context_changed(request, employer):
        return company_changed_response(request)
    original_logo = employer.logo.name if employer and employer.logo else ""
    form = EmployerForm(
        request.POST if request.method == "POST" else None, request.FILES or None, instance=employer
    )
    if request.method == "POST" and form.is_valid():
        saved = form.save(commit=False)
        if not employer:
            saved.representative = request.user
        if saved.approval == Employer.Approval.REJECTED:
            saved.approval = Employer.Approval.PENDING
        if save_company_card(form, original_logo):
            messages.success(request, "Профиль компании сохранён.")
            return redirect("jobs:company_profile")
    invites = EmployerInvitation.objects.filter(
        email=request.user.email.lower(), status="pending"
    ).select_related("employer")
    return render(
        request, "jobs/company_profile.html", {"form": form, "employer": employer, "invitations": invites}
    )


@require_GET
def logo(request: HttpRequest, pk: int) -> HttpResponse:
    employer = get_object_or_404(Employer, pk=pk)
    internal = (
        request.user.is_authenticated
        and request.user.is_active
        and (request.user.role == "university" or current_company(request.user) == employer)
    )
    if not employer.logo or not (internal or Vacancy.objects.live().filter(employer=employer).exists()):
        raise Http404
    try:
        response = FileResponse(employer.logo.open("rb"), content_type="image/png")
    except FileNotFoundError as exc:
        raise Http404 from exc
    response["Cache-Control"] = "private, no-store"
    return response


@roles("university")
@require_GET
def companies(request: HttpRequest) -> HttpResponse:
    employers = Employer.objects.select_related("representative").annotate(
        has_members=Exists(
            EmployerMembership.objects.filter(employer_id=OuterRef("pk"), removed_at__isnull=True)
        )
    )
    query = request.GET.get("q", "").strip()[:150]
    choices = dict(Employer.Approval.choices, partner="Партнёры без аккаунта")
    status = request.GET.get("status", "")
    if status not in choices:
        status = ""
    if query:
        employers = employers.filter(name_key__contains=employer_name_key(query))
    if status == "partner":
        employers = employers.filter(has_members=False)
    elif status:
        employers = employers.filter(approval=status, has_members=True)
    count = len(employers)
    noun = "компаний"
    if not 11 <= count % 100 <= 14:
        if count % 10 == 1:
            noun = "компания"
        elif 2 <= count % 10 <= 4:
            noun = "компании"
    return render(request, "jobs/companies.html", {
        "employers": employers, "query": query, "status": status, "choices": choices.items(),
        "status_label": choices.get(status), "count_label": f"{count} {noun}",
    })


@roles("university")
@require_GET
def employer_search(request: HttpRequest) -> JsonResponse:
    query = employer_name_key(request.GET.get("q", "")[:150])
    companies = Employer.objects.annotate(
        has_members=Exists(
            EmployerMembership.objects.filter(employer_id=OuterRef("pk"), removed_at__isnull=True)
        )
    )
    exact = list(companies.filter(name_key=query).order_by("pk")) if query else []
    remaining = max(0, 20 - len(exact))
    suggestions = (
        companies.filter(name_key__contains=query).exclude(name_key=query).order_by("name_key", "pk")
    )
    other = list(suggestions[: remaining + 1])
    rows = [
        {
            "id": item.pk,
            "name": item.name,
            "description": item.description,
            "website": item.website,
            "contact": item.contact,
            "partner": not item.has_members,
            "exact": item.name_key == query,
            "logo_url": reverse("jobs:logo", args=(item.pk,)) if item.logo else "",
        }
        for item in [*exact, *other[:remaining]]
    ]
    response = JsonResponse({"rows": rows, "complete": len(other) <= remaining, "exact_count": len(exact)})
    response["Cache-Control"] = "private, no-store"
    return response


@roles("university")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def partner_create(request: HttpRequest) -> HttpResponse:
    form = PartnerForm(request.POST if request.method == "POST" else None, request.FILES or None)
    if request.method == "POST" and form.is_valid():
        data = form.cleaned_data
        employer, _ = Employer.objects.get_or_create(
            partner_created_by=request.user,
            creation_key=data["request_key"],
            defaults={
                **{field: data[field] for field in EmployerForm.Meta.fields},
                "approval": Employer.Approval.APPROVED,
            },
        )
        notice = f"Партнёр «{employer.name}» добавлен."
        if messages.Message(messages.SUCCESS, notice) not in messages.get_messages(request):
            messages.success(request, notice)
        return redirect(
            reverse("jobs:companies", query={"status": "partner"}, fragment=f"employer-{employer.pk}")
        )
    return render(request, "jobs/company_profile.html", {"form": form, "partner": True})


@roles("university")
@require_POST
@transaction.atomic
def review(request: HttpRequest, pk: int, decision: str) -> HttpResponse:
    if decision not in (Employer.Approval.APPROVED, Employer.Approval.REJECTED):
        raise Http404
    employer = get_object_or_404(
        Employer.objects.select_for_update().filter(
            Exists(EmployerMembership.objects.filter(employer_id=OuterRef("pk"), removed_at__isnull=True))
        ),
        pk=pk,
    )
    employer.approval = decision
    employer.save(update_fields=["approval"])
    messages.success(request, f"{employer.name} · {employer.get_approval_display()}")
    filters = {}
    query = request.POST.get("q", "").strip()[:150]
    if query:
        filters["q"] = query
    status = request.POST.get("list_status")
    if status in Employer.Approval.values:
        filters["status"] = status
    return redirect(reverse("jobs:companies", query=filters))


@roles("company", "university")
@require_GET
def manage(request: HttpRequest) -> HttpResponse:
    jobs = Vacancy.objects.select_related("employer", "author").order_by("-created_at")
    employer = None
    if request.user.role == "company":
        employer = current_company(request.user)
        jobs = jobs.filter(employer=employer)
    return render(request, "jobs/manage.html", {"vacancies": jobs, "employer": employer})


@roles("company", "university")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def edit(request: HttpRequest, pk: int | None = None) -> HttpResponse:
    university = request.user.role == "university"
    employer = current_company(request.user, writing=request.method == "POST")
    if not university and request.method == "POST" and company_context_changed(request, employer):
        return company_changed_response(request)
    job = (
        get_object_or_404(
            Vacancy.objects.select_for_update(of=("self",)).select_related("employer", "author"), pk=pk
        )
        if pk
        else None
    )
    if job and not may_edit(request.user, job, employer):
        raise PermissionDenied
    if not (employer or university):
        messages.info(request, "Заполните профиль компании перед созданием вакансии.")
        return redirect("jobs:company_profile")
    form = VacancyForm(
        request.POST if request.method == "POST" else None, instance=job, university=university
    )
    if university and not pk and request.method == "GET" and (partner_id := request.GET.get("employer")):
        if not partner_id.isascii() or not partner_id.isdigit() or len(partner_id) > 18:
            raise Http404
        partner = get_object_or_404(Employer, pk=int(partner_id))
        form.initial.update(employer=partner.pk, new_employer=partner.name)
        form.selected_employer = partner
    displayed_employer = (
        (form.selected_employer or (job.employer if job and not form.is_bound else None))
        if university
        else employer
    )
    if displayed_employer and displayed_employer.description:
        form.fields["company_about"].widget.attrs["placeholder"] = displayed_employer.description
    if request.method == "POST" and form.is_valid():
        saved = form.save(commit=False)
        if not pk:
            key = form.cleaned_data.get("request_key")
            if key and Vacancy.objects.filter(author=request.user, creation_key=key).exists():
                messages.success(request, "Черновик вакансии уже создан.")
                return redirect("jobs:manage")
            saved.creation_key = key
        if university:
            employer = form.cleaned_data.get("employer")
            if employer is None:
                name = form.cleaned_data["new_employer"]
                employer, _ = Employer.objects.get_or_create(
                    name_key=employer_name_key(name),
                    created_from_vacancy=True,
                    defaults={
                        "name": name,
                        "approval": Employer.Approval.APPROVED,
                        "partner_created_by": request.user,
                    },
                )
        saved.employer = employer
        if not pk:
            saved.author = request.user
        saved.save()
        form.save_m2m()
        messages.success(request, "Вакансия сохранена." if pk else "Черновик вакансии создан.")
        return redirect("jobs:manage")
    return render(request, "jobs/edit.html", {"job": job, "form": form, "employer": employer})


@roles("company", "university")
@require_POST
@transaction.atomic
def action(request: HttpRequest, pk: int, action: str) -> HttpResponse:
    employer = current_company(request.user, writing=request.method == "POST")
    job = get_object_or_404(
        Vacancy.objects.select_for_update(of=("self",)).select_related("employer", "author"), pk=pk
    )
    if action in {"hide", "restore"}:
        if request.user.role != "university":
            raise PermissionDenied
        job.hidden = action == "hide"
        job.save(update_fields=["hidden"])
        messages.success(request, "Вакансия скрыта." if job.hidden else "Скрытие отменено.")
    elif action in {"publish", "close"}:
        if not may_edit(request.user, job, employer):
            raise PermissionDenied
        if action == "publish":
            if job.hidden or (
                request.user.role == "company" and job.employer.approval != Employer.Approval.APPROVED
            ):
                raise PermissionDenied
            if job.deadline < timezone.localdate():
                messages.error(request, "Срок истёк. Продлите публикацию.")
                return redirect("jobs:manage")
            if job.state != Vacancy.State.PUBLISHED:
                job.state = Vacancy.State.PUBLISHED
                job.published_at = timezone.now()
                job.save(update_fields=["state", "published_at"])
            messages.success(request, "Вакансия опубликована.")
        else:
            job.state = Vacancy.State.CLOSED
            job.save(update_fields=["state"])
            messages.success(request, "Вакансия закрыта.")
    else:
        raise Http404
    return redirect("jobs:manage")


@roles("company", "university")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def extend(request: HttpRequest, pk: int) -> HttpResponse:
    employer = current_company(request.user, writing=request.method == "POST")
    job = get_object_or_404(
        Vacancy.objects.select_for_update(of=("self",)).select_related("employer", "author"), pk=pk
    )
    if not may_edit(request.user, job, employer):
        raise PermissionDenied
    initial = max(job.deadline, timezone.localdate()) + timedelta(days=30)
    form = ExtensionForm(
        request.POST if request.method == "POST" else None,
        previous=job.deadline,
        initial={"deadline": initial},
    )
    if request.method == "POST" and form.is_valid():
        job.deadline = form.cleaned_data["deadline"]
        job.save(update_fields=["deadline"])
        messages.success(request, "Срок публикации продлён.")
        return redirect("jobs:manage")
    return render(request, "jobs/extend.html", {"job": job, "form": form})
