from django.urls import path

from . import team_views, views

app_name = "jobs"
urlpatterns = [
    path("", views.board, name="board"),
    path("manage/", views.manage, name="manage"),
    path("company/", views.company_profile, name="company_profile"),
    path("companies/", views.companies, name="companies"),
    path("companies/search/", views.employer_search, name="employer_search"),
    path("companies/partners/new/", views.partner_create, name="partner_create"),
    path("companies/<int:pk>/logo/", views.logo, name="logo"),
    path("companies/<int:pk>/representatives/", team_views.representatives, name="representatives"),
    path(
        "companies/<int:pk>/representatives/invitations/<int:invitation_id>/revoke/",
        team_views.revoke_invitation,
        name="revoke_invitation",
    ),
    path(
        "companies/<int:pk>/representatives/<int:member_id>/remove/",
        team_views.remove_member,
        name="remove_member",
    ),
    path(
        "company/invitations/<int:invitation_id>/accept/",
        team_views.accept_invitation,
        name="accept_invitation",
    ),
    path("companies/<int:pk>/edit/", views.employer_edit, name="employer_edit"),
    path("companies/<int:pk>/<str:decision>/", views.review, name="review"),
    path("create/", views.edit, name="create"),
    path("<int:pk>/", views.detail, name="detail"),
    path("<int:pk>/edit/", views.edit, name="edit"),
    path("<int:pk>/extend/", views.extend, name="extend"),
    path("<int:pk>/<str:action>/", views.action, name="action"),
]
