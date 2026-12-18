from django import forms
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.db import transaction
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.http import require_http_methods, require_POST

from .models import Employer, EmployerInvitation, EmployerMembership
from .team import current_company, lock_account
from .views import roles


class InvitationForm(forms.Form):
    email = forms.EmailField(label="Рабочая почта представителя", max_length=254)


@roles("university")
@require_http_methods(["GET", "POST"])
@transaction.atomic
def representatives(request, pk):
    company = get_object_or_404(Employer, pk=pk)
    form = InvitationForm(request.POST if request.method == "POST" else None)
    if request.method == "POST" and form.is_valid():
        email = form.cleaned_data["email"].strip().lower()
        account = get_user_model().objects.filter(email=email).first()
        membership = (
            EmployerMembership.objects.filter(user=account, removed_at__isnull=True).first()
            if account
            else None
        )
        if account and account.role != "company":
            form.add_error(
                "email", "Эта почта принадлежит аккаунту другой роли. Укажите почту представителя компании."
            )
        elif membership:
            form.add_error("email", "У этого аккаунта уже есть компания.")
        else:
            _, created = EmployerInvitation.objects.get_or_create(
                employer=company,
                email=email,
                status=EmployerInvitation.Status.PENDING,
                defaults={"invited_by": request.user},
            )
            messages.success(
                request, "Приглашение создано." if created else "Приглашение уже ожидает принятия."
            )
            return redirect("jobs:representatives", pk=pk)
    return render(
        request,
        "jobs/representatives.html",
        {
            "company": company,
            "form": form,
            "members": company.memberships.filter(removed_at__isnull=True)
            .select_related("user")
            .order_by("joined_at"),
            "invitations": company.invitations.filter(status="pending").order_by("email"),
        },
    )


@roles("university")
@require_POST
@transaction.atomic
def revoke_invitation(request, pk, invitation_id):
    invite = get_object_or_404(
        EmployerInvitation.objects.select_for_update(), employer_id=pk, pk=invitation_id
    )
    if invite.status == EmployerInvitation.Status.PENDING:
        invite.status = EmployerInvitation.Status.REVOKED
        invite.resolved_at = timezone.now()
        invite.save(update_fields=["status", "resolved_at"])
        messages.success(request, "Приглашение отозвано.")
    else:
        messages.info(request, "Это приглашение уже закрыто.")
    return redirect("jobs:representatives", pk=pk)


@roles("university")
@require_POST
@transaction.atomic
def remove_member(request, pk, member_id):
    membership = get_object_or_404(EmployerMembership, employer_id=pk, pk=member_id)
    lock_account(membership.user_id)
    if EmployerMembership.objects.filter(pk=member_id, removed_at__isnull=True).update(
        removed_at=timezone.now()
    ):
        Employer.objects.filter(pk=pk, representative_id=membership.user_id).update(representative=None)
        messages.success(request, "Доступ представителя отозван.")
    return redirect("jobs:representatives", pk=pk)


@roles("company")
@require_POST
@transaction.atomic
def accept_invitation(request, invitation_id):
    existing = current_company(request.user, writing=True)
    invite = get_object_or_404(
        EmployerInvitation.objects.select_for_update(), pk=invitation_id, email=request.user.email.lower()
    )
    if invite.status != EmployerInvitation.Status.PENDING:
        messages.info(request, "Это приглашение уже закрыто.")
    elif existing and existing.pk != invite.employer_id:
        messages.error(
            request, "Аккаунт уже связан с другой компанией. Обратитесь в университет для смены компании."
        )
    else:
        if not existing:
            EmployerMembership.objects.create(user=request.user, employer_id=invite.employer_id)
        invite.status = EmployerInvitation.Status.ACCEPTED
        invite.resolved_at = timezone.now()
        invite.save(update_fields=["status", "resolved_at"])
        messages.success(request, "Вы приняли приглашение в компанию.")
    return redirect("jobs:company_profile")
