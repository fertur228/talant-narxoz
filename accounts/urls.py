from django.urls import path

from . import views

app_name = "accounts"
urlpatterns = [
    path("register/", views.register, name="register"),
    path("login/", views.sign_in, name="login"),
    path("nickname/", views.edit_handle, name="handle"),
    path("logout/", views.sign_out, name="logout"),
    path("resend/", views.request_mail, {"purpose": "verify"}, name="resend"),
    path("password/", views.request_mail, {"purpose": "reset"}, name="reset"),
    path("link/<slug:purpose>/<slug:raw>/", views.redeem, name="redeem"),
]
