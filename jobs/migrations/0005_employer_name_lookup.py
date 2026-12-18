from django.db import migrations, models


def populate_name_keys(apps, schema_editor):
    employers = apps.get_model("jobs", "Employer").objects.using(schema_editor.connection.alias)
    for employer in employers.only("name").iterator(chunk_size=1000):
        employers.filter(pk=employer.pk).update(name_key=" ".join(employer.name.split()).casefold())


class Migration(migrations.Migration):
    dependencies = [("jobs", "0004_vacancy_sections")]
    operations = [
        migrations.AddField(
            model_name="employer",
            name="name_key",
            field=models.CharField(max_length=450, editable=False, db_index=True, default=""),
            preserve_default=False,
        ),
        migrations.AddField(
            model_name="employer",
            name="created_from_vacancy",
            field=models.BooleanField(default=False, editable=False),
        ),
        migrations.RunPython(populate_name_keys, migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="employer",
            constraint=models.UniqueConstraint(
                fields=("name_key",),
                condition=models.Q(created_from_vacancy=True),
                name="unique_vacancy_partner_name",
            ),
        ),
    ]
