from django.db import transaction
from django.db.models import Model
from django.db.models.fields.files import FieldFile
from django.db.models.signals import post_delete, pre_save
from django.dispatch import receiver

from .models import PortfolioEntry, StudentProfile


def file_field(instance: StudentProfile | PortfolioEntry) -> FieldFile:
    return instance.photo if isinstance(instance, StudentProfile) else instance.file


@receiver(post_delete, sender=StudentProfile)
@receiver(post_delete, sender=PortfolioEntry)
def remove_deleted_file(
    sender: type[Model], instance: StudentProfile | PortfolioEntry, **kwargs: object
) -> None:
    field = file_field(instance)
    if field:
        transaction.on_commit(lambda: field.storage.delete(field.name))


@receiver(pre_save, sender=StudentProfile)
@receiver(pre_save, sender=PortfolioEntry)
def remove_replaced_file(
    sender: type[Model], instance: StudentProfile | PortfolioEntry, **kwargs: object
) -> None:
    if not instance.pk:
        return
    previous = sender.objects.filter(pk=instance.pk).first()
    if previous:
        old = file_field(previous)
        if old and old.name != file_field(instance).name:
            transaction.on_commit(lambda: old.storage.delete(old.name))
