import os
import secrets
from pathlib import Path
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

from .database import database_settings

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")
ENVIRONMENT = os.getenv("TALANT_ENV", "development")
if ENVIRONMENT not in {"development", "production"}:
    raise ImproperlyConfigured("TALANT_ENV должен быть development или production")
DEVELOPMENT = ENVIRONMENT == "development"
DEBUG = DEVELOPMENT and os.getenv("TALANT_DEBUG") == "1"
DATA_DIR = Path(os.getenv("TALANT_DATA_DIR", BASE_DIR / "var")).resolve()
DATA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "")
if DEVELOPMENT and not SECRET_KEY:
    key_path = DATA_DIR / ".development-key"
    if not key_path.exists():
        try:
            with key_path.open("x") as stream:
                key_path.chmod(0o600)
                stream.write(secrets.token_urlsafe(60))
        except FileExistsError:
            pass
    SECRET_KEY = key_path.read_text().strip()
if len(SECRET_KEY) < 50:
    raise ImproperlyConfigured("Задайте DJANGO_SECRET_KEY длиной не менее 50 символов")
SITE_URL = os.getenv("TALANT_SITE_URL", "http://127.0.0.1:8120" if DEVELOPMENT else "").rstrip("/")
origin = urlsplit(SITE_URL)
if not origin.hostname or origin.path or (not DEVELOPMENT and origin.scheme != "https"):
    raise ImproperlyConfigured("Проверьте TALANT_SITE_URL. В production требуется HTTPS.")
ALLOWED_HOSTS = [origin.hostname] + (["localhost", "127.0.0.1", "[::1]"] if DEVELOPMENT else [])
CSRF_TRUSTED_ORIGINS = [SITE_URL]
INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "accounts",
    "skills",
    "students",
    "jobs",
]
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "config.form_navigation.form_redirects",
]
ROOT_URLCONF = "config.urls"
CSRF_FAILURE_VIEW = "config.errors.csrf_failure"
WSGI_APPLICATION = "config.wsgi.application"
TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ]
        },
    }
]
DATABASES = {"default": database_settings(os.getenv("DATABASE_URL", ""), DATA_DIR)}
AUTH_USER_MODEL = "accounts.User"
LOGIN_URL = "accounts:login"
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation." + name}
    for name in ["MinimumLengthValidator", "CommonPasswordValidator", "NumericPasswordValidator"]
]
LANGUAGE_CODE = "ru"
TIME_ZONE = "Asia/Almaty"
USE_TZ = True
STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STATICFILES_DIRS = [BASE_DIR / "static"]
WHITENOISE_USE_FINDERS = DEVELOPMENT
WHITENOISE_AUTOREFRESH = DEVELOPMENT
MEDIA_ROOT = DATA_DIR / "private"
FILE_UPLOAD_PERMISSIONS = 0o600
DATA_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
EMAIL_BACKEND = (
    "django.core.mail.backends.filebased.EmailBackend"
    if DEVELOPMENT
    else "django.core.mail.backends.smtp.EmailBackend"
)
EMAIL_FILE_PATH = DATA_DIR / "mail"
EMAIL_HOST = os.getenv("SMTP_HOST", "")
EMAIL_PORT = int(os.getenv("SMTP_PORT", "587"))
EMAIL_HOST_USER = os.getenv("SMTP_USER", "")
EMAIL_HOST_PASSWORD = os.getenv("SMTP_PASSWORD", "")
EMAIL_USE_SSL = os.getenv("SMTP_TLS", "starttls") == "ssl"
EMAIL_USE_TLS = not EMAIL_USE_SSL
EMAIL_TIMEOUT = 10
DEFAULT_FROM_EMAIL = os.getenv("TALANT_FROM_EMAIL", "Talant <talant@localhost>" if DEVELOPMENT else "")
if not DEVELOPMENT and not (EMAIL_HOST and DEFAULT_FROM_EMAIL):
    raise ImproperlyConfigured("Задайте SMTP_HOST и TALANT_FROM_EMAIL")
SESSION_COOKIE_SECURE = CSRF_COOKIE_SECURE = SECURE_SSL_REDIRECT = not DEVELOPMENT
if os.getenv("TRUST_HTTPS_PROXY") == "1":
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
TALANT_TRUST_CF_CLIENT_IP = os.getenv("TALANT_TRUST_CF_CLIENT_IP") == "1"
SECURE_HSTS_SECONDS = 0 if DEVELOPMENT else 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = not DEVELOPMENT
SECURE_HSTS_PRELOAD = not DEVELOPMENT
SECURE_REFERRER_POLICY = "same-origin"

# Static assets are collected by the image builder and read by the unprivileged web process.
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {
        "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
        "OPTIONS": {"file_permissions_mode": 0o644, "directory_permissions_mode": 0o755},
    },
}

media_backend = os.getenv("TALANT_STORAGE_BACKEND", "filesystem")
if media_backend == "s3":
    storage_keys = {
        "endpoint_url": "TALANT_S3_ENDPOINT_URL",
        "region_name": "TALANT_S3_REGION",
        "access_key": "TALANT_S3_ACCESS_KEY_ID",
        "secret_key": "TALANT_S3_SECRET_ACCESS_KEY",
    }
    missing = [name for name in storage_keys.values() if not os.getenv(name)]
    if missing:
        raise ImproperlyConfigured("Укажите параметры приватного хранилища: " + ", ".join(missing))
    options = {key: os.environ[name] for key, name in storage_keys.items()}
    endpoint = urlsplit(options["endpoint_url"])
    local_http = (
        DEVELOPMENT
        and endpoint.scheme == "http"
        and endpoint.hostname
        in {
            "127.0.0.1",
            "localhost",
            "::1",
        }
    )
    if (
        not endpoint.hostname
        or endpoint.username is not None
        or endpoint.password is not None
        or endpoint.query
        or endpoint.fragment
        or (endpoint.scheme != "https" and not local_http)
    ):
        raise ImproperlyConfigured("Проверьте TALANT_S3_ENDPOINT_URL. В production требуется HTTPS.")
    options["bucket_name"] = os.getenv("TALANT_S3_BUCKET", "talant-private")
    STORAGES["default"] = {"BACKEND": "config.private_storage.PrivateS3Storage", "OPTIONS": options}
elif media_backend != "filesystem":
    raise ImproperlyConfigured("TALANT_STORAGE_BACKEND принимает filesystem или s3.")
