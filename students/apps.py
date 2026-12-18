from django.apps import AppConfig


class StudentsConfig(AppConfig):
    name = "students"
    verbose_name = "Студенты"

    def ready(self) -> None:
        from . import signals  # noqa: F401
