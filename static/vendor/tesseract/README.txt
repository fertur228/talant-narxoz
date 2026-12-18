Локальное распознавание резюме TALANT NARXOZ

Worker из npm-пакета tesseract.js 6.0.1 (dist/worker.min.js):
https://github.com/naptha/tesseract.js/tree/v6.0.1
Протокол сообщений load, loadLanguage, initialize, setParameters и recognize соответствует
src/createWorker.js этой версии. Приложение управляет worker напрямую, чтобы отмена
останавливала загрузку моделей и инициализацию движка.

WASM и загрузчики из npm-пакета tesseract.js-core 6.1.2:
https://github.com/naptha/tesseract.js-core/tree/v6.1.2
Включены LSTM-варианты с SIMD и без него. Для раздельной загрузки двоичных данных
файлы tesseract-core[-simd]-lstm.js помещены под именами
tesseract-core[-simd]-lstm.wasm.js, ожидаемыми worker. Соответствующие .wasm
файлы сохраняют исходные имена. Все исполняемые файлы взяты из пакетов без изменения.

Модели eng, rus, kaz взяты из tessdata_fast:
https://github.com/tesseract-ocr/tessdata_fast/tree/87416418657359cb625c412a48b6e1d6d41c29bd
Каждый язык — исходный файл <код>.traineddata в формате gzip (mtime=0).
Worker, движок и модели распространяются по Apache License 2.0. Лицензии и
условия компонентов сборки находятся в каталоге 6.0.1.

Самопроверка на сгенерированном PDF со сканированной страницей:
uv run python checks/resume_ocr_browser.py
