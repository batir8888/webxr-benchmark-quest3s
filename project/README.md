# WebXR Benchmark: Unity WebXR vs A-Frame (Meta Quest 3S)

Курсовой проект по теме **«Сравнение производительности Unity WebXR и AFrame в одинаковом сценарии»**.

## Структура проекта
- `ASSETS_SPEC.md` — ТЗ на 3D-модели (`lowpoly_unit.glb`, `highpoly_unit.glb`, опционально `arena_pavilion.glb`).
- `shared/benchmark-config.json` — единый манифест профилей `T0–T4` и параметров паритета для Quest 3S (72 Гц).
- `shared/telemetry.js` — единый сборщик метрик (`XRSession.requestAnimationFrame`, P95/P99, 1% Low FPS, CSV).
- `shared/assets/` — общие GLB-модели. Приборный контейнер содержит 380 треугольников, кольцевая турбина — 2 448. Исходники Blender, листы видов и отчёт проверки находятся в `modeling/`.
- `aframe-benchmark/` — готовая реализация на A-Frame 1.7.0.
- `unity-benchmark/` — проект Unity `6000.6.8f1` + De-Panther WebXR Export `0.25.0`.
- `server/serve_https.py` — локальный HTTPS-сервер для запуска на Meta Quest 3S по Wi-Fi 6.
- `analysis/analyze_results.py` — обработка CSV-логов и генерация графиков для пояснительной записки.

## Шаги до начала замеров на Meta Quest 3S

### 1. Модели испытания
Профили T0, T1, T2 и T4 загружают `lowpoly_unit.glb`. Профиль T3 использует `highpoly_unit.glb` с тремя встроенными PBR-картами 1024 × 1024. При редактировании моделей экспортируй новые версии в `project/shared/assets/` под теми же именами.

### 2. Собрать Unity WebXR билд
1. Открой `project/unity-benchmark/` в **Unity 6000.6.8f1** (подтянутся `com.de-panther.webxr 0.25.0` и `glTFast`).
2. В `Edit → Project Settings → XR Plug-in Management` (вкладка **WebGL**) включи **WebXR Export** и **Initialize XR on Startup**. Текущие проверочные WebGL-файлы позволяют запустить профиль без гарнитуры и проверить CSV, но WebXR Export в них не инициализируется. Для замеров в Quest нужен новый билд с этими настройками.
3. В верхнем меню Unity выбери `Benchmark → Build WebGL (Quest 3S)`. Команда собирает существующую сцену `Assets/Scenes/Benchmark.unity` с шаблоном `WebXRBenchmark` в `project/unity-build/`. Для запуска редактора в пакетном режиме: `-batchmode -quit -buildTarget WebGL -executeMethod WebXRBenchmark.Editor.BenchmarkProjectSetup.BuildWebGL` (с `-projectPath project/unity-benchmark`).
4. Проверь в HTML кнопки входа в VR и экспорта CSV, затем закоммить свежий билд. GitHub Pages публикует его после пуша в `main`. Для уже сохранённой gzip-сборки workflow распаковывает файлы в артефакте публикации, поскольку Pages не подставляет нужные заголовки для `.gz`. Локальный HTTPS-сервер продолжает обслуживать этот билд с заголовками gzip. Для T0 не смешивай замеры с Pages и локального сервера: доставка файлов различается.

### 3. Запустить локальный HTTPS-сервер
```powershell
pip install -r project/analysis/requirements.txt
python project/server/serve_https.py 8443
```
Сервер выведет ссылки вида:
- A-Frame: `https://<IP-ПК>:8443/aframe-benchmark/`
- Unity: `https://<IP-ПК>:8443/unity-build/`

### 4. Провести замеры на Meta Quest 3S
1. Установи на Quest 3S **OVR Metrics Tool** (включи запись CSV: FPS, GPU/CPU Util %, Stale Frames, GPU/CPU Level).
2. Открой в **Meta Quest Browser** обе ссылки (прими самоподписанный сертификат).
3. Закрепи гарнитуру неподвижно, заклей датчик приближения, заряд 40–90% без кабеля.
4. Перед полной серией запусти по одному пробному T1 в immersive VR на каждом движке с одинаковым Pair ID и частотой. В Unity нажми «Запустить профиль в VR», не «Запустить без VR». Скачай оба CSV и проверь, что скрипт анализа читает оба файла.
5. Прогони `T0` (5 холодных + 5 тёплых загрузок), затем `T1`, `T2`, `T3`, `T4` по 5 пар AB/BA с паузами 2–3 мин.
6. Сложи скачанные `bench_*.csv` и `startup_*.csv` в папку `project/results/`.

### 5. Построить сводные таблицы и графики
```powershell
python project/analysis/analyze_results.py
```
Готовые таблицы и PNG-графики появятся в `project/results/charts/`.
