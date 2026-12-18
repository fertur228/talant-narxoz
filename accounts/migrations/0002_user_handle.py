import secrets

from django.db import migrations, models
from django.db.models.functions import Lower

import accounts.handles


def backfill_handles(apps, schema_editor):
    users = apps.get_model("accounts", "User").objects.using(schema_editor.connection.alias)
    assigned = set()
    for user in users.only("pk").iterator():
        handle = "talant_" + secrets.token_hex(6)
        while handle in assigned:
            handle = "talant_" + secrets.token_hex(6)
        assigned.add(handle)
        users.filter(pk=user.pk).update(handle=handle)


class Migration(migrations.Migration):
    dependencies = [("accounts", "0001_initial")]
    operations = [
        migrations.AddField(
            model_name="user",
            name="handle",
            field=models.CharField(max_length=24, null=True),
        ),
        migrations.RunPython(backfill_handles, migrations.RunPython.noop),
        migrations.AlterField(
            model_name="user",
            name="handle",
            field=models.CharField(
                "Никнейм",
                max_length=24,
                default=accounts.handles.new_handle,
                validators=[accounts.handles.validate_handle],
            ),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.UniqueConstraint(Lower("handle"), name="accounts_unique_handle_ci"),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.CheckConstraint(
                condition=~models.Q(handle=""), name="accounts_handle_not_empty"
            ),
        ),
    ]
