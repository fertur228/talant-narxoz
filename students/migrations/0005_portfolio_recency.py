from django.db import migrations, models
from django.utils import timezone


class Migration(migrations.Migration):
    dependencies = [
        ("students", "0004_specialty_and_avatar_frame"),
    ]
    operations = [
        # Both M2M tables, keys and indexes already exist. Give Django explicit models
        # for the same tables before adding the timestamps. Do not copy or recreate links.
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.CreateModel(
                    name=model,
                    fields=[
                        ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                        (owner, models.ForeignKey(on_delete=models.CASCADE, to="students." + owner)),
                        ("skill", models.ForeignKey(on_delete=models.CASCADE, to="skills.skill")),
                    ],
                    options={"db_table": "students_" + owner + "_skills", "unique_together": {(owner, "skill")}},
                )
                for model, owner in [("ProfileSkill", "studentprofile"), ("EntrySkill", "portfolioentry")]
            ] + [
                migrations.AlterField(
                    model_name=owner, name="skills",
                    field=models.ManyToManyField(blank=True, related_name=related, through="students." + model, to="skills.skill"),
                )
                for owner, model, related in [
                    ("studentprofile", "ProfileSkill", "student_profiles"),
                    ("portfolioentry", "EntrySkill", "portfolio_entries"),
                ]
            ]
        ),
        # Historical dates are unknown. Set a Python default only after adding nullable columns.
        *[
            migrations.AddField(model_name=model, name="added_at", field=models.DateTimeField(null=True, editable=False))
            for model in ("portfolioentry", "profileskill", "entryskill")
        ],
        migrations.SeparateDatabaseAndState(
            state_operations=[
                migrations.AlterField(
                    model_name=model, name="added_at",
                    field=models.DateTimeField(null=True, editable=False, default=timezone.now)
                )
                for model in ("portfolioentry", "profileskill", "entryskill")
            ]
        ),
    ]
