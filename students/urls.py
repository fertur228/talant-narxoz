from django.urls import path

from . import resume, views

app_name = "students"
urlpatterns = [
    path("me/", views.profile, name="profile"),
    path("me/collections/<slug:section>/", views.profile, name="profile_collection"),
    path("me/sections/<slug:section>/edit/", views.inline_section, name="inline_section"),
    path("me/resume/import/", resume.import_selection, name="resume_import"),
    path("me/resume/entries/", resume.import_entry, name="resume_entry"),
    path("me/resume/about/", resume.import_about, name="resume_about"),
    path("me/resume/dictionary/", resume.dictionary, name="resume_dictionary"),
    path("me/edit/", views.edit_profile, name="edit"),
    path("me/sharing/", views.sharing, name="sharing"),
    path("me/<str:kind>/new/", views.entry_form, name="entry_new"),
    path("me/<str:kind>/<int:pk>/edit/", views.entry_form, name="entry_edit"),
    path("me/entry/<int:pk>/delete/", views.delete_entry, name="entry_delete"),
    path("", views.catalog, name="catalog"),
    path("catalog/<int:pk>/", views.detail, name="detail"),
    path("catalog/<int:pk>/collections/<slug:section>/", views.detail, name="detail_collection"),
    path("s/<str:token>/", views.shared, name="shared"),
    path("s/<str:token>/collections/<slug:section>/", views.shared, name="shared_collection"),
    path("catalog/<int:pk>/github/", views.github_activity, name="github_activity"),
    path("s/<str:token>/github/", views.github_activity, name="shared_github_activity"),
    path("files/<int:pk>/<str:kind>/<int:resource_id>/", views.asset, name="asset"),
    path("s/<str:token>/files/<int:pk>/<str:kind>/<int:resource_id>/", views.asset, name="shared_asset"),
]
