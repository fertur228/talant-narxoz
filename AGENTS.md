# Интерфейс TALANT NARXOZ

Эти правила действуют при создании и изменении пользовательского интерфейса TALANT NARXOZ.

- До изменения интерфейса прочитай [DESIGN.md](DESIGN.md). Для визуальной сверки открой [preview.html](preview.html).
- Для поиска, фильтров, загрузки фото и редактирования начни с [интерактивного образца](forms.html) и раздела «Формы поиска и редактирования» в DESIGN.md. Сверяй первый экран с уже раскрытой выдачей, проверяй выбранные фильтры, отмену правок, ошибки и сокращение движения.
- Подключи [design.css](static/design.css) к существующему фронтенду один раз. Базовые стили применяются внутри контейнера `.tn-ui`. В проектах с темизацией сопоставь значения с существующими семантическими токенами.
- Для основного действия используй `--tn-primary`. Размещай [бордовый знак выпускников с надписью](static/assets/talant-narxoz.png) на прозрачном фоне прямо на поверхности шапки.
- Используй существующие компоненты проекта. Карточки, формы и новые страницы должны следовать примерам из DESIGN.md. Содержимое и маршруты бери из реальных требований продукта.
- Перед сдачей проверь страницу при ширине 360, 768 и 1440 px, доступность действий с клавиатуры и перенос длинного заголовка.

## Какого качества ждёт владелец продукта

Ориентир — внимание Apple к человеку и к деталям. Сохраняй визуальный язык TALANT NARXOZ. Посетитель должен сразу понимать, где он, что здесь можно сделать и что изменилось после его действия.

- Перед вёрсткой сформулируй задачу посетителя одной фразой. Построй вокруг неё порядок чтения и главное действие. У каждого элемента должна быть понятная роль.
- Доводи каждый компонент до конца. Проверь выравнивание текста и иконок, переносы на телефоне, удобная область нажатия, отклик при взаимодействии. Разбери применимые состояния по разделу «Опыт посетителя» в DESIGN.md.
- Перед сдачей сам пройди основной сценарий в браузере от входа до результата и обратно. Исправь места, где приходится угадывать, ждать без объяснения или повторять ввод. В отчёте назови пройденный маршрут, устройства или ширины и всё, что осталось непроверенным.

При переносе комплекта в существующий репозиторий добавь эти правила в его AGENTS.md и скорректируй относительные ссылки с учётом выбранной директории.

<!-- octarin:start -->
# Octarin — your team's shared memory of AI coding work

This repo is connected to **Octarin** over MCP. Use it when an unfamiliar area, earlier decision or file history would affect the task. For a small self-contained change, skip it.

- Use `memory_recall(query)` to find durable decisions, and `memory_for_file(path)` followed by `file_history(path)` to check a file's history.
- Trace earlier work with `search_sessions`, `graph_search`, `graph_node` and `get_session(trace_id)`. Prefer compact summaries. Fetch transcripts only when exact steps matter.
- Record durable decisions and their reasoning using `memory_record_decision` or `memory_add` with the repository and files. Give `memory_feedback` on relevant, irrelevant or stale recall results.
- Use only tools listed for the connected key. Engineer keys expose team activity and teammates. Spend, pulse and analytics tools require Full access.
<!-- octarin:end -->
