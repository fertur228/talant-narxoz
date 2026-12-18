from django.db import migrations


def populate(apps, schema_editor) -> None:
    courses = apps.get_model("students", "Course").objects.using(schema_editor.connection.alias)
    for number in range(1, 5):
        courses.get_or_create(number=number)
    apps.get_model("students", "Faculty").objects.using(schema_editor.connection.alias).get_or_create(name="ШЦТ")


class Migration(migrations.Migration):
    dependencies = [("students", "0001_initial")]
    operations = [migrations.RunPython(populate, migrations.RunPython.noop)]
