from django.db import migrations, models


def align_enabled_frames(apps, schema_editor):
    profiles = apps.get_model("students", "StudentProfile").objects.using(schema_editor.connection.alias)
    for status, frame in [("job", "job"), ("internship", "internship"), ("none", "working")]:
        profiles.filter(search_status=status).exclude(avatar_frame__in=["none", frame]).update(avatar_frame=frame)


class Migration(migrations.Migration):
    dependencies = [("students", "0005_portfolio_recency")]

    operations = [
        migrations.RunPython(align_enabled_frames, reverse_code=migrations.RunPython.noop),
        migrations.AddConstraint(
            model_name="studentprofile",
            constraint=models.CheckConstraint(
                condition=models.Q(avatar_frame="none")
                | models.Q(avatar_frame="job", search_status="job")
                | models.Q(avatar_frame="internship", search_status="internship")
                | models.Q(avatar_frame="working", search_status="none"),
                name="student_frame_matches_search_status",
            ),
        ),
    ]
