# TALANT NARXOZ на Cloudflare Pages и Supabase

Cloudflare Pages обслуживает интерфейс и запросы к файлам. Supabase предоставляет Auth, PostgreSQL, закрытый бакет `tn-private` и функцию `talant-files`. Функция проверяет доступ при каждом открытии оригинала или превью. Развёртывание создаёт отдельные таблицы `public.tn_*`. Данные из старой установки Django переносятся отдельно.

## Локальный запуск

Установите Docker, Supabase CLI, Node.js 22 с npm и uv. Запустите Docker. Из корня репозитория выполните команды ниже. Файл с ключами локального стенда сохраняется в домашнем каталоге с правами владельца.

```sh
umask 077
mkdir -p "$HOME/.config/talant"
export TALANT_LOCAL_ENV="$HOME/.config/talant/local-cli.env"
supabase start
supabase status -o env > "$TALANT_LOCAL_ENV"
set -a
. "$TALANT_LOCAL_ENV"
set +a
export SUPABASE_URL="$API_URL"
export SUPABASE_PUBLISHABLE_KEY="$ANON_KEY"
export SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY"
export SUPABASE_DB_URL="$DB_URL"
export SUPABASE_TEST_DB_URL="$DB_URL"
export SUPABASE_MAILPIT_URL=http://127.0.0.1:57324
export TALANT_SITE_URL=http://127.0.0.1:8788
export TALANT_SIGNUP_OPEN=1 TALANT_MAIL_READY=1
uv run python deploy/native/import_skills.py
uv run python deploy/native/seed_demo.py
(cd edge-site && npm ci && npm run build)
```

Команда `seed_demo.py` создаёт три подтверждённых аккаунта только в локальном проекте `talant-pages-local`. У всех один учебный пароль `Talant-Demo-2026!` и можно сразу войти. Письма для этих аккаунтов не отправляются.

| Роль | Почта | Что открыть |
| --- | --- | --- |
| Студент | `student@narxoz.kz` | Профиль Алины Нурбековой с проектом, сертификатом и навыком |
| Компания | `company@example.test` | Профиль одобренной Qanat Digital и опубликованная стажировка |
| Университет | `staff@narxoz.kz` | Каталог студентов, компании и вакансии |

Повторный запуск сохраняет созданные аккаунты и записи, одобряет учебную компанию и возвращает её демонстрационную вакансию в актуальную выдачу. Если один из адресов уже принадлежит обычному пользователю, команда остановится перед созданием аккаунтов. Для работы с чистыми данными пропустите шаг `seed_demo.py`.

Для создания первого или следующего сотрудника со своим паролем выполните `uv run python deploy/native/create_staff.py curator@narxoz.kz`, подставив свободный адрес. Команда запросит пароль длиной от 10 символов со скрытым вводом. Завершите подтверждение через Mailpit. Если аккаунт создан, а запрос письма завершился ошибкой, повторите команду с `--resend`.

Запустите Pages в том же терминале. Если хотите сразу выполнить проверки из последнего раздела, оставьте привязки и команду теми же и запустите этот процесс в фоне.

```sh
(cd edge-site && npm run dev -- --ip 127.0.0.1 --port 8788 --binding "SUPABASE_URL=$SUPABASE_URL" --binding "SUPABASE_PUBLISHABLE_KEY=$SUPABASE_PUBLISHABLE_KEY")
```

Откройте [локальный Talant](http://127.0.0.1:8788/) и [локальные письма в Mailpit](http://127.0.0.1:57324/). Ссылки в письмах подтверждают реальные токены локального Auth. Используйте в браузере адрес `127.0.0.1`, указанный в разрешённых переходах проекта.

- **Студент** регистрируется с адресом точного домена `narxoz.kz`, подтверждает адрес, входит и заполняет профиль.
- **Компания** регистрируется с рабочей почтой, подтверждает адрес и заполняет профиль компании. Одобрение сотрудником открывает публикацию вакансий.
- **Сотрудник** подтверждает адрес из команды создания, входит и открывает раздел «Компании» для рассмотрения заявок.

Сотрудник открывает «Компании» → «Создать компанию». Из её карточки можно редактировать описание и логотип, создать вакансию или открыть «Представители». Вакансия использует актуальное описание компании, пока автор вакансии не введёт собственный текст.

В разделе «Представители» укажите рабочую почту. Приглашение на 30 дней появится в «Профиле компании» после входа с подтверждённой почтой и ролью «Компания». Приглашения действуют внутри Talant. Сотрудник может отозвать приглашение или отключить подключённого представителя.

В «Мой профиль» студент перетаскивает раздел прямо на странице. На сенсорном экране для этого служит ручка на карточке. С клавиатуры можно сфокусировать ручку, нажать пробел, выбрать место стрелками и нажать Enter. Расстановка сохраняется автоматически. Посетители видят доступные им разделы в выбранной последовательности. Карандаш рядом с аватаром открывает редактирование профиля, а само фото — редактор аватара.

Локальный Supabase обслуживает `/functions/v1/talant-files`. При отдельно запущенном runtime используйте из корня `supabase functions serve talant-files --no-verify-jwt`. Функция сама проверяет сеанс или право гостевого просмотра.

## Что браузер использует повторно

Pages отдаёт стили, шрифт, основные скрипты и изображения интерфейса по адресам с хешем содержимого. Браузер может использовать их год. У рабочих маршрутов своя HTML-оболочка. Фотографии лендинга загружаются на главной.

После входа браузер сохраняет на 24 часа номера курсов и названия специальностей. Если хранилище браузера недоступно, редактор использует справочники с сервера. Роль, портфолио, контакты, календарь и файлы проверяются при обращении. При возврате через историю защищённая страница повторно проверяет доступ.

## Подготовка Cloudflare и окружения оператора

Выберите имя проекта Pages и основной HTTPS-адрес сайта. Для нового Pages-проекта войдите в Cloudflare и один раз создайте проект. Значение переменной с именем замените на выбранное свободное имя. При существующем проекте используйте его действующее имя и пропустите команду создания.

```sh
export TALANT_PAGES_PROJECT=talant-narxoz
export TALANT_SITE_URL="https://${TALANT_PAGES_PROJECT}.pages.dev"
(cd edge-site && npm ci && npx wrangler login)
(cd edge-site && npx wrangler pages project create "$TALANT_PAGES_PROJECT" --production-branch main)
```

Для своего домена подключите его к Pages и укажите его HTTPS-адрес в `TALANT_SITE_URL`. В защищённом окружении оператора задайте настройки выбранного Supabase-проекта. Используйте менеджер секретов или файл вне репозитория с правами `0600`. Ключи и пароли вводятся локально.

| Переменная | Где взять и для чего нужна |
| --- | --- |
| `SUPABASE_PROJECT_REF` | Project ID в Supabase, нужен для миграций и загрузки Edge Function |
| `SUPABASE_ACCESS_TOKEN` | Персональный токен оператора Supabase, нужен для Management API и CLI |
| `SUPABASE_URL` | Project URL из диалога Connect, нужен при сборке и в Pages Functions |
| `SUPABASE_PUBLISHABLE_KEY` | Публичный publishable key проекта или legacy anon key, нужен в тех же двух местах |
| `SUPABASE_SERVICE_ROLE_KEY` | Серверный ключ проекта, нужен оператору для команды создания сотрудника при полной установке |
| `RESEND_API_KEY`, `TALANT_FROM_EMAIL` | Ключ отправки Resend и адрес отправителя на подтверждённом домене, нужны при настройке SMTP |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | Данные веб-клиента Google для команды `google-oauth`. Их также можно передать через скачанный файл `--client-json` |

Команда `npm run deploy` передаёт Cloudflare Pages Functions два публичных значения из окружения сборки: `SUPABASE_URL` и `SUPABASE_PUBLISHABLE_KEY`. Management token, service role и ключ Resend остаются в операторском окружении. [Переменные Pages Functions](https://developers.cloudflare.com/pages/functions/bindings/#environment-variables)

### Рабочий проект

Адрес сайта — [talant-narxoz.pages.dev](https://talant-narxoz.pages.dev/). База, авторизация и файлы размещены в Supabase-проекте `narxoz-talent`. Обработчик `tn_register_account` уже назначает роли Talant, а разрешённые переходы из писем ведут на рабочий сайт.

На рабочем сайте открыта регистрация через Google или по почте с паролем. В Supabase Auth включено создание пользователей (`disable_signup=false`). При регистрации по паролю Talant подтверждает почту ссылкой через Resend SMTP (`mailer_autoconfirm=false`, отправитель `talant@catch-words.com`). Для публикации используйте

```sh
export TALANT_SIGNUP_OPEN=1 TALANT_MAIL_READY=1
```

После первого входа через Google пользователь выбирает роль. Для роли студента нужен подтверждённый адрес университетского Google Workspace `@narxoz.kz`. Компания может заполнить профиль и сохранить черновик вакансии. Одобрение университета открывает ей публикацию. При следующем входе Talant открывает кабинет по сохранённой роли. Журнал миграций хранится в `talant_pages_deploy.migrations`.

### Вход через Google

Включайте Google в выделенном Supabase-проекте Talant после команды `python3 deploy/native/hosted.py migrate`. Операторская команда проверяет, что на `auth.users` действует обработчик регистрации Talant, а на `auth.identities` — проверка корпоративного домена Google. Для закрытого пилота с общим сервисом авторизации эта установка недоступна.

1. Откройте Google Auth Platform своего проекта и заполните **Branding**. Выберите аудиторию **External**, чтобы вход был доступен также представителям компаний. Запросите базовые разрешения `openid`, `email` и `profile`. [Настройка Google для Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
2. В разделе **Clients** создайте клиент типа **Web application**. Для рабочего проекта в **Authorized JavaScript origins** укажите `https://talant-narxoz.pages.dev`, а в **Authorized redirect URIs** — `https://fspdyvgsdqpodrkloksk.supabase.co/auth/v1/callback`. Для другой установки подставьте её адрес сайта и Project ID. [Клиенты Google Auth Platform](https://console.cloud.google.com/auth/clients)
3. Скачайте JSON клиента и сохраните его в `~/.config/talant/google-web.json` с правами `0600`. В терминале оператора с `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` и `TALANT_SITE_URL` запустите команду из корня проекта.

```sh
python3 deploy/native/hosted.py google-oauth --client-json "$HOME/.config/talant/google-web.json"
```

Если у вас уже есть Client ID и Client secret, сохраните их под именами `GOOGLE_OAUTH_CLIENT_ID` и `GOOGLE_OAUTH_CLIENT_SECRET` в приватном `~/.config/talant/oauth.env` с правами `0600`. Загрузите переменные в отдельной оболочке, чтобы они были доступны только на время команды.

```sh
(
  set -a
  . "$HOME/.config/talant/oauth.env"
  python3 deploy/native/hosted.py google-oauth
)
```

Команда включает провайдер и добавляет в Supabase точный адрес возврата на сайт `/accounts/oauth/callback/`. При повторном запуске для того же клиента уже сохранённые настройки пропускаются. При ротации секрета запустите ту же команду с `--rotate-secret`, проверьте вход и только затем удалите прежний секрет в Google. [Management API Supabase](https://supabase.com/docs/reference/api/v1-update-auth-service-config)

Опубликованный интерфейс проверяет доступность Google через `/auth/v1/settings`. После включения провайдера обновите страницу входа, выберите Google и пройдите сценарий с подходящей учётной записью. Для проверки можно использовать действующего пользователя Talant. Создание нового аккаунта требует открытой регистрации Supabase. [Режим тестирования и публикация настройки Google](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)

### Полная установка в новом Supabase-проекте с Resend

1. Создайте отдельный проект Supabase. В **Authentication** включите провайдер Email, регистрацию и обязательное подтверждение почты. Установите минимальную длину пароля 10 и проверьте срок действия email OTP. В **URL Configuration → Site URL** укажите HTTPS-адрес из `TALANT_SITE_URL`.
2. В Resend добавьте домен отправителя и подтвердите его указанными Resend DNS-записями. Создайте ограниченный этим доменом API-ключ **Sending access**. Экспортируйте `RESEND_API_KEY` и `TALANT_FROM_EMAIL` в окружении оператора. [Настройка Resend для Supabase](https://resend.com/docs/send-with-supabase-smtp)
3. Выполните из корня команды начальной настройки.

```sh
python3 deploy/native/hosted.py migrate
python3 deploy/native/hosted.py import-skills
python3 deploy/native/hosted.py redirects --site-url "$TALANT_SITE_URL"
python3 deploy/native/hosted.py resend
supabase functions deploy talant-files --project-ref "$SUPABASE_PROJECT_REF" --no-verify-jwt --use-api
export TALANT_SIGNUP_OPEN=1 TALANT_MAIL_READY=1
```

Полная миграция устанавливает триггер ролей. Импорт загружает из репозитория 13 939 понятий ESCO и допускает повторный запуск. Команда `redirects` добавляет точные пути `/accounts/callback/`, `/accounts/recovery/` и `/accounts/oauth/callback/` в разрешённые адреса. В стандартных шаблонах Supabase оставьте ссылку `{{ .ConfirmationURL }}`, чтобы письмо вело через проверку токена к выбранному адресу. [Разрешённые переходы Supabase Auth](https://supabase.com/docs/guides/auth/redirect-urls)

Команда `resend` задаёт `smtp.resend.com`, порт `465`, пользователя `resend`, пароль из API-ключа и отправителя из `TALANT_FROM_EMAIL`. Она проверяет сохранение настроек. Доставку и переход из письма проверьте после публикации на своём реальном адресе.

## Публикация Pages и проверка установки

Выполните публикацию в том же терминале, где были заданы переменные сборки.

```sh
(cd edge-site && npm run deploy)
```

При изменении `TALANT_SIGNUP_OPEN`, `TALANT_MAIL_READY`, адреса Supabase или публичного ключа повторите сборку и публикацию. Откройте основной адрес, перейдите в «Вакансии», затем на страницу входа.

При полной установке создайте первого сотрудника командой ниже. Переменная `TALANT_STAFF_EMAIL` должна содержать новый реальный адрес сотрудника. Для следующих сотрудников повторите команду с их адресами.

```sh
uv run python deploy/native/create_staff.py "$TALANT_STAFF_EMAIL"
```

Откройте письмо в реальном ящике, подтвердите адрес и войдите в кабинет университета. Проверьте регистрацию с разрешённой студенческой почтой, восстановление пароля с переходом на основной домен и вход с новым паролем. После подтверждения компании и одобрения сотрудником проверьте публикацию вакансии. Если письмо не приходит, сверяйте соответствующий запрос в Auth Logs Supabase и отправку в Resend.

## Автоматические проверки на локальном стенде

Используйте локальное окружение из первого раздела и работающий Pages на порту 8788. Для выполнения нужны также Deno и клиент PostgreSQL `psql`. Браузерные сценарии создают тестовых пользователей и читают Mailpit.

```sh
(cd edge-site && npm test)
deno test --no-config --allow-env supabase/functions/talant-files/validate_test.ts
uv run ruff check .
uv run python -m unittest discover -s deploy/native -p 'test_*.py'
psql "$SUPABASE_TEST_DB_URL" -v ON_ERROR_STOP=1 -f checks/edge_jobs.sql
psql "$SUPABASE_TEST_DB_URL" -v ON_ERROR_STOP=1 -f checks/edge_students.sql
docker exec -i supabase_db_talant-pages-local psql -X -U supabase_admin -d postgres -v ON_ERROR_STOP=1 < checks/edge_google_identity.sql
uv run playwright install chromium
TALANT_BROWSER=chromium uv run python checks/edge_auth_browser.py --env "$TALANT_LOCAL_ENV"
TALANT_BROWSER=chromium uv run python checks/edge_oauth_browser.py --env "$TALANT_LOCAL_ENV"
TALANT_BROWSER=chromium uv run python checks/edge_students_browser.py --env "$TALANT_LOCAL_ENV"
```

В проверке OAuth экран выбора аккаунта Google моделируется локально. Код выдаёт GoTrue, браузер обменивает его на сессию через PKCE и открывает кабинет с правами из базы. Для проверки самого Google нужен настроенный веб-клиент и вход под разрешённой учётной записью.
