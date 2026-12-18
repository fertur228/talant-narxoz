#!/bin/sh
set -eu

if [ "${1:-}" != init ] || [ "$#" -ne 1 ]; then
    echo 'Использование: sh /app/deploy/cloudflare/start.sh init' >&2
    exit 2
fi

: "${DATABASE_URL:?Укажите внешний PostgreSQL}"
: "${TALANT_S3_BUCKET:?Укажите закрытый бакет}"
export TALANT_ENV=production TALANT_STORAGE_BACKEND=s3
cd /app
python manage.py migrate --noinput
exec python manage.py import_skills
