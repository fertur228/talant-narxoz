from django.contrib import messages
from django.core.exceptions import PermissionDenied, ValidationError
from django.core.paginator import Paginator
from django.db import IntegrityError, transaction
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.http import require_GET, require_http_methods, require_POST

from .forms import SkillEditForm
from .models import Skill, normalize
from .services import exact_alias, merge_skills, resolve_skill


def university_only(request: HttpRequest) -> None:
    if not request.user.is_authenticated or not request.user.is_active or request.user.role != "university":
        raise PermissionDenied


@require_GET
def search(request: HttpRequest) -> JsonResponse:
    term = request.GET.get("q", "")[:255]
    records = Skill.objects.search(term)[:15] if term.strip() else []
    key = normalize(term)
    exact = bool(
        key and (Skill.objects.filter(key=key).exists() or Skill.objects.filter(exact_alias(key)).exists())
    )
    return JsonResponse({"results": [{"id": s.pk, "name": str(s)} for s in records], "exact": exact})


@require_POST
def create(request: HttpRequest) -> JsonResponse:
    if not request.user.is_authenticated or not request.user.is_active:
        return JsonResponse({"error": "Для добавления навыка войдите в аккаунт."}, status=403)
    try:
        skill = resolve_skill(request.POST.get("name", ""))
    except ValidationError as error:
        return JsonResponse({"error": error.messages[0]}, status=400)
    return JsonResponse({"id": skill.pk, "name": str(skill)})


@require_GET
def manage(request: HttpRequest) -> HttpResponse:
    university_only(request)
    query = request.GET.get("q", "").strip()[:255]
    page = Paginator(Skill.objects.search(query).prefetch_related("aliases"), 25).get_page(
        request.GET.get("page")
    )
    return render(request, "skills/manage.html", {"page": page, "q": query})


@require_http_methods(["GET", "POST"])
@transaction.atomic
def edit(request: HttpRequest, pk: int) -> HttpResponse:
    university_only(request)
    skill = get_object_or_404(Skill.objects.select_for_update(), pk=pk)
    form = SkillEditForm(request.POST if request.method == "POST" else None, instance=skill)
    # Carry only local list state through saves. A row anchor also survives a merge.
    list_state = {}
    if query := request.GET.get("q", "").strip()[:255]:
        list_state["q"] = query
    for key in ("page", "row"):
        number = request.GET.get(key, "")
        if number.isascii() and number.isdigit() and len(number) < 10 and int(number) > 0:
            list_state[key] = number
    row = list_state.get("row")
    back_url = reverse(
        "skills:manage",
        query={k: v for k, v in list_state.items() if k != "row"},
        fragment=f"entry-{row}" if row else None,
    )
    merge_error = ""
    if request.method == "POST":
        if request.POST.get("action") == "merge":
            form = SkillEditForm(instance=skill)
            try:
                target_pk = int(request.POST.get("target", ""))
                if not 0 < target_pk < 2**63:
                    raise ValueError
                target = merge_skills(skill.pk, target_pk)
            except (TypeError, ValueError):
                merge_error = "Найдите и выберите навык, с которым нужно объединить запись."
            except ValidationError as error:
                merge_error = error.messages[0]
            else:
                messages.success(request, "Навыки объединены. Все связи перенесены.")
                return redirect(reverse("skills:edit", args=[target.pk], query=list_state))
        elif form.is_valid():
            try:
                with transaction.atomic():
                    form.save()
                    form.save_aliases()
            except IntegrityError:
                form.add_error("name", "Название уже занято.")
            else:
                messages.success(request, "Навык сохранён.")
                return redirect(reverse("skills:edit", args=[pk], query=list_state))
    return render(
        request,
        "skills/edit.html",
        {"skill": skill, "form": form, "merge_error": merge_error, "back_url": back_url},
    )
