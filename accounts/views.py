from datetime import timedelta
from hashlib import sha256
from ipaddress import ip_address
from smtplib import SMTPException

from django.conf import settings
from django.contrib import messages
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.decorators import login_required
from django.core.mail import send_mail
from django.db import IntegrityError, transaction
from django.http import HttpRequest, HttpResponse
from django.shortcuts import redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.debug import sensitive_post_parameters
from django.views.decorators.http import require_http_methods, require_POST

from .forms import EmailForm, HandleForm, LoginForm, PasswordForm, RegisterForm
from .models import MailToken, RequestLimit, User


def jobs_intent(request: HttpRequest) -> str:
    return "?next=jobs" if request.GET.get("next") == "jobs" else ""


def destination(user: User, intent: str = "") -> str:
    return {
        "student": "jobs:board" if intent == "?next=jobs" else "students:profile",
        "company": "jobs:company_profile",
        "university": "students:catalog",
    }[user.role]


def limit_key(request: HttpRequest, action: str) -> str:
    address = request.META.get("REMOTE_ADDR", "")
    if settings.TALANT_TRUST_CF_CLIENT_IP:
        try:
            address = str(ip_address(request.headers.get("X-Talant-Client-IP", "")))
        except ValueError:
            pass
    return sha256(f"{action}:{address}".encode()).hexdigest()


def limited(request: HttpRequest, action: str, maximum: int) -> bool:
    key = limit_key(request, action)
    now = timezone.now()
    with transaction.atomic():
        RequestLimit.objects.filter(started__lt=now - timedelta(hours=1)).delete()
        rate, _ = RequestLimit.objects.select_for_update().get_or_create(key=key, defaults={"started": now})
        if rate.hits >= maximum:
            return True
        rate.hits += 1
        rate.save(update_fields=["hits"])
    return False


def deliver(user: User, purpose: str, intent: str = "") -> None:
    raw = MailToken.issue(user, purpose)
    path = reverse("accounts:redeem", args=[purpose, raw]) + intent
    subject = "Подтверждение почты" if purpose == "verify" else "Восстановление пароля"
    duration = "24 часа" if purpose == "verify" else "1 час"
    send_mail(
        f"{subject} — Talant",
        f"{subject} в Talant. Откройте ссылку в течение {duration}:\n\n{settings.SITE_URL}{path}\n\n"
        "Если вы не запрашивали письмо, его можно проигнорировать.",
        settings.DEFAULT_FROM_EMAIL,
        [user.email],
    )


def form_page(request: HttpRequest, form, title: str, button: str, description: str = "") -> HttpResponse:
    return render(
        request,
        "accounts/form.html",
        {"form": form, "heading": title, "button": button, "description": description, "intent": jobs_intent(request)},
    )


def notice(request: HttpRequest, heading: str, body: str, status: int = 200) -> HttpResponse:
    return render(request, "accounts/notice.html", {"heading": heading, "body": body, "intent": jobs_intent(request)}, status=status)


def throttled(request: HttpRequest) -> HttpResponse:
    return notice(request, "Слишком много попыток", "Попробуйте ещё раз через час.", 429)


@sensitive_post_parameters("password")
@require_http_methods(["GET", "POST"])
def register(request: HttpRequest) -> HttpResponse:
    if request.user.is_authenticated:
        return redirect(destination(request.user, jobs_intent(request)))
    form = RegisterForm(
        request.POST if request.method == "POST" else None,
        initial={"role": "company" if request.GET.get("role") == "company" else "student"},
    )
    if request.method == "POST" and form.is_valid():
        if limited(request, "register", 30):
            return throttled(request)
        data = form.cleaned_data
        try:
            with transaction.atomic():
                if User.objects.filter(email=data["email"]).exists():
                    form.add_error(
                        "email", "Такой адрес уже зарегистрирован. Войдите или восстановите пароль."
                    )
                else:
                    user = User.objects.create_user(
                        data["email"],
                        data["password"],
                        role=data["role"],
                        is_active=False,
                        **({"handle": data["handle"]} if data["handle"] else {}),
                    )
                    deliver(user, "verify", jobs_intent(request))
                    return notice(
                        request,
                        "Проверьте почту",
                        "Перейдите по ссылке в письме, чтобы подтвердить адрес. Ссылка действует 24 часа.",
                    )
        except IntegrityError:
            if data["handle"] and User.objects.filter(handle__iexact=data["handle"]).exists():
                form.add_error("handle", "Этот никнейм уже занят. Выберите другой.")
            elif User.objects.filter(email=data["email"]).exists():
                form.add_error("email", "Такой адрес уже зарегистрирован.")
            else:
                raise
        except (SMTPException, OSError):
            form.add_error(None, "Не удалось отправить письмо. Попробуйте снова позже.")
    return form_page(
        request,
        form,
        "Создать аккаунт",
        "Зарегистрироваться",
    )


@sensitive_post_parameters("password")
@require_http_methods(["GET", "POST"])
def sign_in(request: HttpRequest) -> HttpResponse:
    if request.user.is_authenticated:
        return redirect(destination(request.user, jobs_intent(request)))
    form = LoginForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        action = "login:" + form.cleaned_data["email"]
        if limited(request, action, 15):
            return throttled(request)
        user = authenticate(
            request, username=form.cleaned_data["email"], password=form.cleaned_data["password"]
        )
        if user:
            RequestLimit.objects.filter(key=limit_key(request, action)).delete()
            login(request, user)
            return redirect(destination(user, jobs_intent(request)))
        form.add_error(None, "Не удалось войти. Проверьте почту, пароль и подтверждение адреса.")
    description = "Войдите, чтобы посмотреть вакансии и стажировки." if jobs_intent(request) else ""
    return form_page(request, form, "Вход в Talant", "Войти", description)


@never_cache
@login_required
@require_http_methods(["GET", "POST"])
def edit_handle(request: HttpRequest) -> HttpResponse:
    user = request.user
    form = HandleForm(
        request.POST if request.method == "POST" else None,
        owner=user,
        initial={"handle": "@" + user.handle},
    )
    if request.method == "POST" and form.is_valid():
        handle = form.cleaned_data["handle"]
        try:
            with transaction.atomic():
                user.handle = handle
                user.save(update_fields=["handle"])
        except IntegrityError:
            user.refresh_from_db(fields=["handle"])
            if not User.objects.filter(handle__iexact=handle).exclude(pk=user.pk).exists():
                raise
            form.add_error("handle", "Этот никнейм уже занят. Выберите другой.")
        else:
            messages.success(request, f"Никнейм сохранён. Теперь вы @{user.handle}.")
            return redirect(destination(user))
    return render(request, "accounts/handle.html", {"form": form, "back": destination(user)})


@require_POST
def sign_out(request: HttpRequest) -> HttpResponse:
    logout(request)
    return redirect("home")


@require_http_methods(["GET", "POST"])
def request_mail(request: HttpRequest, purpose: str) -> HttpResponse:
    form = EmailForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        if limited(request, "mail", 30):
            return throttled(request)
        user = User.objects.filter(email=form.cleaned_data["email"], is_active=purpose == "reset").first()
        try:
            if user:
                with transaction.atomic():
                    deliver(user, purpose, jobs_intent(request))
            return notice(
                request,
                "Проверьте почту",
                "Если для этого адреса доступна операция, письмо со ссылкой уже отправлено.",
            )
        except (SMTPException, OSError):
            form.add_error(None, "Не удалось отправить письмо. Попробуйте снова позже.")
    title = "Восстановить пароль" if purpose == "reset" else "Повторить письмо подтверждения"
    return form_page(request, form, title, "Отправить письмо")


@never_cache
@sensitive_post_parameters("password")
@require_http_methods(["GET", "POST"])
def redeem(request: HttpRequest, purpose: str, raw: str) -> HttpResponse:
    form = PasswordForm(request.POST if request.method == "POST" else None) if purpose == "reset" else None
    with transaction.atomic():
        token = (
            MailToken.objects.select_for_update(of=("self",)).select_related("user")
            .filter(purpose=purpose, digest=MailToken.hash(raw), expires__gt=timezone.now())
            .first()
        )
        if not token or purpose not in ("reset", "verify") or token.user.is_active != (purpose == "reset"):
            return notice(
                request,
                "Ссылка недействительна",
                "Срок действия истёк или ссылка уже использована. Запросите новое письмо.",
                400,
            )
        if request.method == "POST" and (form is None or form.is_valid()):
            user = token.user
            if purpose == "verify":
                user.is_active = True
            else:
                user.set_password(form.cleaned_data["password"])
            user.save(update_fields=["is_active" if purpose == "verify" else "password"])
            token.delete()
            messages.success(
                request,
                "Почта подтверждена. Теперь можно войти."
                if purpose == "verify"
                else "Пароль изменён. Войдите с новым паролем.",
            )
            return redirect(reverse("accounts:login") + jobs_intent(request))
    title = "Новый пароль" if form is not None else "Подтвердить почту"
    response = form_page(request, form, title, "Сохранить пароль" if form is not None else title)
    response["Referrer-Policy"] = "same-origin"
    return response
