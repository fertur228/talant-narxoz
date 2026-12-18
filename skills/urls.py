from django.urls import path
from django.views.generic import TemplateView

from . import views

app_name = "skills"
urlpatterns = [
    path("source/", TemplateView.as_view(template_name="skills/source.html"), name="source"),
    path("", views.manage, name="manage"),
    path("search/", views.search, name="search"),
    path("create/", views.create, name="create"),
    path("<int:pk>/", views.edit, name="edit"),
]
