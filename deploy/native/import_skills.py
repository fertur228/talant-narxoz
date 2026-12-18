"""Import the pinned, licensed ESCO snapshot into a migrated Talant Supabase project."""

import argparse
import csv
import gzip
import os
from pathlib import Path

import psycopg

SNAPSHOT = Path(__file__).resolve().parents[2] / "skills/data/esco_en_1.2.0.csv.gz"


def import_skills(connection: psycopg.Connection, source: Path) -> tuple[int, int]:
    opener = gzip.open if source.suffix == ".gz" else open
    with connection.transaction(), connection.cursor() as cur:
        cur.execute("select pg_advisory_xact_lock(28535,1)")
        cur.execute(
            "create temporary table tn_esco_stage(uri text primary key, label text not null) on commit drop"
        )
        with opener(source, "rt", encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            if not {"conceptUri", "preferredLabel"} <= set(reader.fieldnames or []):
                raise ValueError("В CSV нужны столбцы conceptUri и preferredLabel.")
            with cur.copy("copy tn_esco_stage(uri,label) from stdin") as batch:
                for row in reader:
                    uri = row["conceptUri"].strip()
                    label = " ".join(row["preferredLabel"].split())
                    if not uri.startswith("http://data.europa.eu/esco/skill/") or len(uri) > 200:
                        raise ValueError(f"Неверный URI в строке {reader.line_num}.")
                    if not 1 <= len(label) <= 255:
                        raise ValueError(f"Неверное название в строке {reader.line_num}.")
                    batch.write_row((uri, label))
        # A curated skill can have a new spelling or share its UUID with other
        # concepts. Never reimport a known URI, including after a merge.
        cur.execute("delete from tn_esco_stage s using public.tn_esco_concepts c where c.uri=s.uri")
        cur.execute("""
            insert into public.tn_skills(name)
            select distinct on(lower(label)) label from tn_esco_stage order by lower(label),uri
            on conflict(search_name) do nothing
        """)
        cur.execute("""
            insert into public.tn_esco_concepts(uri,original_label,skill_id)
            select n.uri,n.label,s.id from tn_esco_stage n join public.tn_skills s on s.search_name=lower(n.label)
        """)
        count = cur.rowcount
        cur.execute("select count(*) from public.tn_esco_concepts")
        total = cur.fetchone()[0]
        cur.execute("drop table pg_temp.tn_esco_stage")
        return count, total


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, default=SNAPSHOT)
    args = parser.parse_args()
    url = os.environ.get("SUPABASE_DB_URL")
    if not url:
        parser.exit(2, "Задайте SUPABASE_DB_URL с операторским доступом к базе.\n")
    with psycopg.connect(url) as connection:
        added, total = import_skills(connection, args.file)
    print(f"Новых понятий ESCO — {added}. Всего — {total}.")


if __name__ == "__main__":
    main()
