"""Refresh the vendored snapshot from the Commission's documented, versioned API."""

import csv
import gzip
import io
import json
import math
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode

VERSION = "v1.2.0"
PAGE_SIZE = 200
TARGET = Path(__file__).with_name("esco_en_1.2.0.csv.gz")


def page(number: int) -> dict:
    params = dict(type="skill", language="en", limit=PAGE_SIZE, offset=number, selectedVersion=VERSION)
    result = subprocess.run(
        [
            "curl",
            "--compressed",
            "-fsSL",
            "--max-time",
            "100",
            "--retry",
            "4",
            "https://ec.europa.eu/esco/api/search?" + urlencode(params),
        ],
        capture_output=True,
        check=True,
    )
    return json.loads(result.stdout)


def main() -> None:
    first = page(0)
    total = first["total"]
    rows: dict[str, str] = {}

    def collect(data: dict) -> None:
        for concept in data["_embedded"]["results"]:
            rows[concept["uri"]] = concept["preferredLabel"]["en"]

    collect(first)
    with ThreadPoolExecutor(max_workers=5) as pool:
        for batch in pool.map(page, range(1, math.ceil(total / PAGE_SIZE))):
            collect(batch)
    if len(rows) != total:
        raise ValueError(f"Expected {total} unique concepts, got {len(rows)}")
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(["conceptUri", "preferredLabel"])
    writer.writerows(sorted(rows.items()))
    TARGET.write_bytes(gzip.compress(buffer.getvalue().encode(), mtime=0))
    print(f"{len(rows)} concepts saved to {TARGET}")


if __name__ == "__main__":
    main()
