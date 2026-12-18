# Talant на Cloudflare Containers

Один Worker на `workers.dev` передаёт HTTPS-запросы одному именованному контейнеру Django с портом 8000. Данные приложения переживают остановку контейнера в PostgreSQL и закрытом S3-совместимом хранилище. У Durable Object собственное внутреннее хранилище для управления контейнером. Диск контейнера при следующем старте создаётся из образа. [Жизненный цикл](https://developers.cloudflare.com/containers/concepts/architecture/) · [Хранение данных](https://developers.cloudflare.com/containers/faq/)

## Подготовка

Нужны Node.js от 22.12, npm, Docker с Buildx и поддержкой `linux/amd64`, учётная запись Workers Paid с Containers и активный поддомен `workers.dev`. Проверьте актуальный тариф перед публикацией. План начинается от 5 USD в месяц и включает часть ресурсов. При превышении квот отдельно учитываются время работы, ресурсы и исходящий трафик. В конфигурации выбран `basic` с ¼ vCPU, 1 GiB памяти и 4 GB диска. `max_instances=1` ограничивает число экземпляров. После пяти минут бездействия контейнер засыпает. Первый запрос после сна ожидает запуска Gunicorn. [Тариф](https://developers.cloudflare.com/containers/platform/pricing/) · [Лимиты и типы](https://developers.cloudflare.com/containers/platform/limits/)

Настройте отдельную схему PostgreSQL для Talant, закрытый бакет и почтовый транспорт по инструкции проекта. [Настройка Supabase](../hosting.md)

Подготовьте защищённый файл переменных вне репозитория с правами `0600`. Его используют операторские команды Docker и первая публикация Worker. Формат каждой строки — `ИМЯ=значение`. Для совместимости с `docker run --env-file` укажите значения без оборачивающих кавычек. Если значение содержит `$`, `#` или кавычки, для Wrangler используйте отдельный защищённый JSON-объект с точными значениями тех же ключей и передайте его путь в `--secrets-file`.

| Переменные | Значение |
| --- | --- |
| `TALANT_SITE_URL` | Полный внешний HTTPS origin, например `https://talant-narxoz.example-account.workers.dev`, без пути. Замените example-account на поддомен аккаунта. Имя Worker задано в wrangler.jsonc. |
| `DJANGO_SECRET_KEY`, `DATABASE_URL` | Стабильный секрет Django и защищённое подключение PostgreSQL под ролью приложения. |
| `TALANT_S3_ENDPOINT_URL`, `TALANT_S3_REGION`, `TALANT_S3_BUCKET` | HTTPS endpoint, регион и имя закрытого бакета. |
| `TALANT_S3_ACCESS_KEY_ID`, `TALANT_S3_SECRET_ACCESS_KEY` | Учётные данные S3 для доступа к материалам приложения. |
| `SMTP_HOST`, `TALANT_FROM_EMAIL` | Сервер отправки почты и подтверждённый отправитель. |
| `SMTP_PORT`, `SMTP_TLS`, `SMTP_USER`, `SMTP_PASSWORD` | Параметры почтового провайдера. Django по умолчанию использует STARTTLS на 587. |

Worker сам задаёт production, S3 и доверие своему HTTPS-прокси. Конфигурацию и секреты он передаёт контейнеру по списку в `src/proxy.ts`. Адреса для ответа и писем берутся из заданного origin. Worker принимает запросы к этому хосту, заново устанавливает прокси-заголовки и передаёт Django адрес клиента из данных Cloudflare. Для PostgreSQL, SMTP, S3 и GitHub контейнеру разрешены исходящие соединения. [Переменные контейнера](https://developers.cloudflare.com/containers/configuration/environment-variables/) · [Исходящие соединения](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) · [Секреты Worker](https://developers.cloudflare.com/workers/configuration/secrets/)

## Проверка и первая публикация

Из корня проекта выполните локальные проверки. `dry-run` проверяет сборку Worker. Команда Docker отдельно проверяет образ Django для целевой архитектуры. [Сборка и публикация образов](https://developers.cloudflare.com/containers/guides/image-management/)

```sh
cd deploy/cloudflare
npm ci
npm run typecheck
npm test
npm run dry-run
cd ../..
docker buildx build --load --platform linux/amd64 -t talant-cloudflare .
```

Укажите абсолютный путь к файлу конфигурации. Перед первой публикацией выполните миграции и импорт ESCO в постоянный PostgreSQL. Команда `init` допускает повторный запуск. Создайте первого сотрудника через команду Django с интерактивным вводом пароля. Обычный запуск контейнера использует штатный CMD образа и сразу поднимает Gunicorn.

```sh
export TALANT_CLOUD_ENV=/абсолютный/путь/worker.env
docker run --rm --platform linux/amd64 --env-file "$TALANT_CLOUD_ENV" \
  talant-cloudflare sh /app/deploy/cloudflare/start.sh init
docker run --rm -it --platform linux/amd64 --env-file "$TALANT_CLOUD_ENV" \
  -e TALANT_ENV=production -e TALANT_STORAGE_BACKEND=s3 \
  talant-cloudflare python manage.py create_staff staff@narxoz.kz
```

Для первой публикации с готовыми секретами выполните команды ниже. `--secrets-file` добавляет значения в тот же upload Worker. При следующем обновлении выполните `init` для новых миграций и изменений ESCO и опубликуйте совместимый образ. После замены секретов запущенный процесс Django подхватит изменения при следующем старте контейнера. [Развёртывание Containers](https://developers.cloudflare.com/containers/guides/deploy/) · [Секреты при публикации](https://developers.cloudflare.com/workers/configuration/secrets/#secrets-on-deployed-workers)

```sh
cd deploy/cloudflare
npx wrangler whoami
npm run deploy -- --secrets-file "$TALANT_CLOUD_ENV"
```

Откройте выданный HTTPS-адрес, проверьте выдачу вакансий, вход, отправку письма и чтение закрытого вложения под разрешённой ролью. При первом развёртывании создание экземпляра может занять несколько минут. Незавершённый rollout виден в разделе Containers панели Cloudflare. [Проверка развёртывания](https://developers.cloudflare.com/containers/guides/deploy/)

Для локальной проверки Worker с контейнером запустите Wrangler с работающим Docker и отдельным локальным файлом переменных. Задайте в нём `TALANT_SITE_URL=https://localhost:8787` и подключения к тестовым службам, доступным из контейнера. Самоподписанный сертификат допустим в локальном браузере. [Локальная разработка](https://developers.cloudflare.com/containers/guides/local-dev/)

```sh
npm run dev -- --local --local-protocol https --port 8787 --env-file /абсолютный/путь/local.env
```
