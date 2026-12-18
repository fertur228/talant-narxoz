# Источник справочника навыков

This service uses the [ESCO classification](https://ec.europa.eu/esco) of the European Commission.

Официальный справочник содержит навыки и области знаний. В Talant используется адаптированная выборка из 13 939 английских понятий версии 1.2.0. Сохранены постоянные URI и предпочтительные английские названия. В сервисе доступны добавления пользователей, локальные синонимы, русские названия и редакторские объединения. Русские варианты, введённые в Talant, являются локальными. [Языки и варианты выгрузки](https://esco.ec.europa.eu/en/use-esco)

Версия снимка закреплена параметром selectedVersion=v1.2.0 официального веб-API. Сайт ESCO также распространяет выпуск классификации 1.2.1. [Версии веб-API](https://esco.ec.europa.eu/en/use-esco/use-esco-services-api/esco-web-service-api) · [Портал загрузки](https://esco.ec.europa.eu/en/use-esco/download)

Права на повторное использование данных ESCO определяет решение Европейской комиссии 2011/833/EU. Разрешено бесплатное повторное использование с указанием источника и обозначением модификаций. Официальная атрибуция доступна посетителям Talant по адресу /skills/source/. [Условия ESCO](https://esco.ec.europa.eu/en/about-esco/faq) · [Текст решения](https://eur-lex.europa.eu/eli/dec/2011/833/oj)

## Импорт

```sh
python manage.py migrate
python manage.py import_skills
```

Импорт читает только локальный esco_en_1.2.0.csv.gz. Столбцы CSV — conceptUri и preferredLabel, кодировка UTF-8. URI сохраняется при переименовании и объединении. Повторный запуск пропускает известные URI, сохраняя правки сотрудников.

Для повторного получения снимка из официального API нужны Python 3, curl и интернет. Скрипт проверяет число уникальных URI по общему числу результатов API.

```sh
python skills/data/fetch_esco.py
python manage.py import_skills
```

Доступен импорт совместимого CSV, включая официальный skills_en.csv из архива ESCO.

```sh
python manage.py import_skills --file /path/to/skills_en.csv
```
