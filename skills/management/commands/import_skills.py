import csv
import gzip
from pathlib import Path
from typing import Any

from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from skills.models import EscoConcept, Skill, normalize
from skills.services import validate_label

SNAPSHOT = Path(__file__).resolve().parents[2] / "data" / "esco_en_1.2.0.csv.gz"


class Command(BaseCommand):
    help = "Импортировать английские навыки из локального снимка ESCO."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--file", type=Path, default=SNAPSHOT, help="CSV или CSV.gz с conceptUri и preferredLabel."
        )

    @transaction.atomic
    def handle(self, *args, **options: Any) -> None:
        filename = options["file"]
        opener = gzip.open if filename.suffix == ".gz" else open
        known = set(EscoConcept.objects.values_list("uri", flat=True))
        rows = {}
        with opener(filename, "rt", encoding="utf-8-sig", newline="") as data:
            reader = csv.DictReader(data)
            if not {"conceptUri", "preferredLabel"} <= set(reader.fieldnames or []):
                raise CommandError("Нужны столбцы conceptUri и preferredLabel.")
            for row in reader:
                uri = row["conceptUri"].strip()
                if not uri.startswith("http://data.europa.eu/esco/skill/") or len(uri) > 200:
                    raise CommandError(f"Некорректный URI в строке {reader.line_num}.")
                if uri not in known:
                    rows[uri] = validate_label(row["preferredLabel"])
        if rows:
            unique_names = {normalize(name): name for name in rows.values()}
            Skill.objects.bulk_create(
                [Skill(key=key, name=name) for key, name in unique_names.items()],
                ignore_conflicts=True,
                batch_size=400,
            )
            skills = dict(Skill.objects.values_list("key", "pk"))
            EscoConcept.objects.bulk_create(
                [
                    EscoConcept(uri=uri, original_label=name, skill_id=skills[normalize(name)])
                    for uri, name in rows.items()
                ],
                ignore_conflicts=True,
                batch_size=400,
            )
        self.stdout.write(
            self.style.SUCCESS(
                f"Новых понятий ESCO — {len(rows)}. Всего понятий — {EscoConcept.objects.count()}."
            )
        )
