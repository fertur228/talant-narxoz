from django.contrib.auth import get_user_model

from .models import Employer


def lock_account(user_id: int) -> None:
    get_user_model().objects.select_for_update().values_list("pk", flat=True).get(pk=user_id)


def current_company(user, *, writing=False) -> Employer | None:
    if not user.is_authenticated or not user.is_active or user.role != "company":
        return None
    companies = Employer.objects.filter(memberships__user=user, memberships__removed_at__isnull=True)
    if writing:
        # Acceptance, removal, self-registration and team writes serialize on the account.
        lock_account(user.pk)
        companies = companies.select_for_update(of=("self",))
    return companies.first()
