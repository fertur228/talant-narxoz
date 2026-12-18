from typing import Any

from django import forms
from django.urls import reverse

from .models import Skill, SkillAlias, clean_label, normalize


class SkillPicker(forms.SelectMultiple):
    template_name = "skills/picker.html"

    def optgroups(self, name: str, value: list[str], attrs=None) -> list:
        selected = [
            int(str(pk)) for pk in value if str(pk).isascii() and str(pk).isdigit() and len(str(pk)) <= 18
        ]
        skills = Skill.objects.filter(pk__in=selected).order_by("key")
        return [(None, [self.create_option(name, s.pk, str(s), True, i) for i, s in enumerate(skills)], 0)]

    def get_context(self, name: str, value: Any, attrs: dict | None) -> dict:
        ctx = super().get_context(name, value, attrs)
        ctx["widget"]["attrs"].pop("multiple", None)
        ctx["search_url"] = reverse("skills:search")
        ctx["create_url"] = reverse("skills:create")
        return ctx


class SkillMultipleChoiceField(forms.ModelMultipleChoiceField):
    def __init__(self, **kwargs: Any) -> None:
        super().__init__(queryset=Skill.objects.all(), widget=SkillPicker, **kwargs)

    def clean(self, value: Any):
        if value and (not isinstance(value, (list, tuple)) or len(value) > 100):
            raise forms.ValidationError("Выберите не более 100 навыков.")
        return super().clean(value)


class SkillEditForm(forms.ModelForm):
    alias_list = forms.CharField(
        label="Альтернативные написания",
        required=False,
        widget=forms.Textarea(attrs={"rows": 4}),
        help_text="Каждый вариант с новой строки.",
        max_length=10000,
    )

    class Meta:
        model = Skill
        fields = ["name", "localized_name"]

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.initial.setdefault(
            "alias_list", "\n".join(self.instance.aliases.order_by("key").values_list("name", flat=True))
        )

    def clean_name(self) -> str:
        name = clean_label(self.cleaned_data["name"])
        if Skill.objects.filter(key=normalize(name)).exclude(pk=self.instance.pk).exists():
            raise forms.ValidationError("Такой навык уже есть. Используйте объединение.")
        return name

    def clean_alias_list(self) -> list[str]:
        labels = [
            clean_label(label) for label in self.cleaned_data["alias_list"].splitlines() if label.strip()
        ]
        if any(len(label) > 255 for label in labels):
            raise forms.ValidationError("Длина каждого варианта — до 255 символов.")
        return labels

    def save_aliases(self) -> None:
        self.instance.aliases.all().delete()
        SkillAlias.objects.bulk_create(
            [
                SkillAlias(skill=self.instance, name=name, key=normalize(name))
                for name in self.cleaned_data["alias_list"]
                if normalize(name) != self.instance.key
            ],
            ignore_conflicts=True,
        )
