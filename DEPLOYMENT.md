# Настройка своего экземпляра

Архитектура: Cloudflare Worker принимает Telegram webhook и запускает минутные
задачи, D1 хранит состояние, GitHub Actions обрабатывает изменившиеся PDF.

## Конфигурация и секреты

1. Установите Node >=22.13.0 и выполните `npm ci`.
2. Храните локальные значения вне Git. Образец переменных в .env.example.
3. Для Cloudflare скопируйте `wrangler.example.jsonc` в `wrangler.jsonc`.
   Укажите своё имя Worker, ADMIN_USER_ID, источник Drive, GitHub repository/ref
   и ID собственной D1. Настоящий `wrangler.jsonc` игнорируется Git.
4. Cloudflare secrets: BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, PARSER_SHARED_SECRET,
   GITHUB_ACTIONS_TOKEN. Добавляйте через штатное хранилище secrets, не через
   `vars` и не в исходный код.
5. GitHub Actions repository secrets: WORKER_BASE_URL и PARSER_SHARED_SECRET.
   Токен Telegram не нужен GitHub Actions. GitHub token для Worker ограничьте
   своим репозиторием и правом Actions: write для запуска parser workflow.

Имена переменных и пустые шаблоны допустимы в Git; реальные токены, приватные
ключи, базы, state snapshots и локальные отчёты — нет. `npm run check:privacy`
проверяет отслеживаемые файлы; CI повторяет эту проверку. Это дополнительный
барьер, а не гарантия отсутствия любого секрета во всей истории Git.

## Проверки и первичный запуск

```powershell
npm run check:privacy
npm test
npx --no-install wrangler deploy --dry-run
```

Для нового экземпляра отдельно создайте свою D1, примените `migrations/`,
добавьте secrets и разверните Worker. Проверяйте `/healthz`, минутные задачи, доставку webhook и parser Actions.
Не выполняйте первичный state import или `/setup` повторно на работающем экземпляре
ради диагностики. Секрет webhook передавайте штатным secret header Telegram.

Пример команд для **нового** экземпляра после заполнения своего wrangler.jsonc:

```sh
npx wrangler login
npx wrangler d1 create your-schedule-bot
# Вставьте выданный database_id в свой wrangler.jsonc
npx wrangler d1 migrations apply your-schedule-bot --remote
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put PARSER_SHARED_SECRET
npx wrangler secret put GITHUB_ACTIONS_TOKEN
npx wrangler deploy
```

Команды `secret put` запрашивают значение интерактивно. Не вставляйте секреты
в командную строку или Git. Для регистрации нового webhook заполните локальный
`.env`, включая WORKER_BASE_URL и TELEGRAM_WEBHOOK_SECRET, затем выполните
`node --env-file=.env scripts/configure-telegram-webhook.js`.
После этого владелец подключает свою группу командой `/setup` в Telegram.
Не выполняйте этот порядок повторно для уже работающего чужого бота.

Личные расписания включаются отдельно по [PERSONAL.md](PERSONAL.md): отдельная
D1, второй Worker, общий PERSONAL_SHARED_SECRET и service bindings. При включении PERSONAL_ENABLED регистрация доступна всем. Для отключения приложения задайте PERSONAL_MINIAPP=off в обоих Worker.

Inline-режим (`@бот 22МД завтра` в любом чате) работает поверх личных расписаний
и выключен по умолчанию. Чтобы включить: `/setinline` в BotFather, `INLINE_ENABLED=true`
и `INLINE_BOT_USERNAME` в Main, затем
`INLINE_ENABLED=true node --env-file=.env scripts/configure-telegram-webhook.js`,
чтобы webhook получал `inline_query`. Запросы не пишут в D1; лимит на человека —
rate limiter `INLINE_USER`, а без него — `INTERACTIVE_BURST` с отдельным ключом.
В inline-сообщениях обычные эмодзи: сообщение отправляет пользователь, а премиум-иконки
Bot API разрешает только в сообщениях самого бота. Миниатюра
результатов — `miniapp/inline-thumb.jpg` (JPEG 256×256), без файла Telegram рисует букву.

Для подписи ссылок на вложения можно задать секрет `MINIAPP_FILE_SIGNING_SECRET`
в Main. Если он не задан, используется `PERSONAL_SHARED_SECRET`.
При смене ключа ранее выданные ссылки перестают работать. Новую ссылку
можно получить, заново открыв вложение.

## Что ещё привязано к исходному экземпляру

Это код действующего бота, а не полностью универсальный шаблон. Перед своим
деплоем проверьте `MAINTENANCE_ORIGIN` в `cloudflare/worker.js`: он должен указывать
на ваш Worker, иначе минутные запросы пойдут к исходному экземпляру.
Проверьте права куратора в `src/attention.js` и названия группы
в parser workflow. Не копируйте чужие права доступа в свой экземпляр.

Maintenance lanes должны оставаться отдельными HTTP invocations с собственными
leases; тяжёлый PDF parsing выполняется в Actions. Сохраняйте существующие IDs
публикаций и закрепа при обновлениях и не повторяйте отправки со статусом uncertain.

## Перед переводом существующего репозитория в public

Удаление файла из текущего дерева не удаляет старые версии из Git-истории.
Проверьте историю, ветки, теги, Actions logs/artifacts, fixtures и настройки доступа.
При обнаружении секрета сначала отзовите/замените его, затем отдельно согласуйте
очистку истории. В коде пока остаются привязки к исходным аккаунтам и реальные
публичные учебные PDF; до открытия оцените их публикацию и обезличивание.
Этот шаг сам по себе не разрешает изменение видимости репозитория.

## Security configuration and release

Public liveness is GET /healthz with only {"alive":true}, without D1. GET /internal/health requires a separate HEALTH_READ_SECRET and returns 503 on stale/error. Its local diagnostic throttle is six requests/minute/isolate, not a global quota.

Set WORKER_PUBLIC_ORIGIN to the exact HTTPS origin of this Worker. Set MAINTENANCE_SIGNING_SECRET (at least 32 random characters), distinct from parser/webhook/health secrets. Maintenance uses origin/path/time/body-bound HMAC and durable minute admission; raw credentials are not transmitted. Redirects are rejected; workerd uses manual mode and rejects non-success statuses.

Set CURATOR_USER_ID explicitly or leave empty.

HTTP state import is removed. The old import helper refuses before reading state or networking. Never repeat setup as a migration mechanism.

Ingress bindings enforce 10/10 seconds and 30/minute per user, 120/minute per instance, plus durable admission. Rate binding counters are approximate per location. User limits do not apply to membership-change notifications. Personal budget uses atomic concurrent reservations, with separate background, source-upload and interactive allowances. At the background threshold, automatic edits/sends/pins wait while manual timetable buttons and their durable retries continue; source uploads have their own higher threshold, so fresh PDFs can remain available manually. At the final interactive ceiling, manual work also stops. Queue and technical storage caps reject excess work without removing receipts.

`PERSONAL_DAILY_WRITES`, `PERSONAL_BACKGROUND_WRITES` and `PERSONAL_SOURCE_WRITES` allocate the personal subsystem's portion of the account allowance. Defaults are 28000/22000/26000 respectively; require background < source < daily and daily <= 73000. A deployment with a measured main-Worker budget can use 45000/30000/35000, leaving the remaining account allowance for the main database and headroom. These are internal caps, not extra Cloudflare quota or an account-wide limiter: include every database, dashboard SQL, indexes and triggers when planning the allocation. Counters are never reset by a deployment. Read/request ceilings still apply; diagnostics remain authenticated. Background work resumes on the next UTC budget day without discarding jobs or changing message IDs.

Personal button spinners are acknowledged directly in the authenticated Telegram webhook response (`answerCallbackQuery`), avoiding a durable callback job and a second API operation. This optional acknowledgement has no delivery receipt. New messages retain separate durable send intents and receipts, including uncertain-send protection. Edits of existing timetable cards and queued manual reply screens use the persisted job as their intent and job completion as their receipt, avoiding a second journal of the same edit. Card hashes commit atomically with completion; standalone screen hashes can commit first, safely allowing a retry to complete the pending job. An interrupted edit safely retries the same message ID; Telegram's already-unchanged response counts as success. Other operations keep their existing journal. Internal callers that do not use the webhook response retain the queued callback fallback.

Where observed main-database usage leaves sufficient headroom, a personal allocation of 50000/42000/48000 can keep automatic cards active longer and source ingestion close to the final ceiling. It still shares the account's free quota with the main database; it cannot guarantee unlimited updates. Job/inbox completion timestamps and cleared timestamps on reused jobs are written in the same statement as the status, with existing triggers retained as fallback for other callers. This preserves retention metadata without a second trigger-induced row update.

A newly activated personal source immediately starts a bounded delivery pump while Cron remains its recovery path. Publication fanout queues up to 24 subscribers across affected groups in one atomic transaction, fitting the existing 200-write admission reservation, reserving job revisions once and advancing only affected group cursors with the jobs. Delivery waves retain four separate HTTP/CPU lanes, staggered against the existing Telegram rate gate, and wait only for the earliest eligible recipient instead of always sleeping a full second. Each pump retains its 20-second and 48-router-call bounds. Manual priorities, user leases, daily thresholds and uncertain-send receipts remain enforced. This reduces queueing overhead; it does not guarantee a delivery deadline during provider failures, Telegram cooldowns or budget pauses. Local workerd measurements are scoped scenarios, not daily capacity estimates.

Apply only the NEW migrations 0009_security_limits.sql and 0010_security_accounting.sql to the existing main database. Apply only personal migrations 0002_security_limits.sql and 0003_security_accounting.sql to the existing personal database. Never replay the initial personal schema. They add guards/timestamps and preserve publication IDs. Retention is read-only by default: retentionCandidates reports counts, does not delete. Protect all sends/uncertain receipts; review any later cleanup separately.

PDF downloads are capped at 20 MiB, catalog HTML at 2 MiB. Extraction runs in a credential-free child process with 256 MiB V8 heap and 60-second deadline, plus page/item/text/coordinate bounds. Heap is not a hard OS RSS limit. Rejected sources retain last good schedules.

Release: verify tests/privacy/dependencies and both dry-run bundles; record current versions/recovery point; add new secrets; apply additive migrations; deploy personal then main from the PRIVATE checkout; verify authenticated readiness and natural minute lanes. Public source must retain synthetic fixtures and empty privilege bindings. Code rollback must retain databases, receipts and message IDs; restoring the old maintenance protocol also requires restoring its matching configuration. Never claim liveness alone proves delivery health.

The accounting migrations replace repeated table scans with durable counters and allocate job revisions monotonically. Queue caps include reopened rows. `maintainPersonalRecords` is opt-in and defaults to dry-run, with at most 100 eligible technical rows per apply; production cleanup is not enabled by this release. Send receipts, uncertain operations, users, schedules and message IDs are excluded. Detailed readiness also checks the personal service. Run `npm run check:deployment -- <explicit-config>` before release; it prints no private values.

Group live maintenance runs fresh read-only deadline probes before claiming a signed minute. Idle probes only coalesce health; commands, source revisions and due boundaries still acquire durable admission and execution leases before Telegram work. Idle ticks do not consume admission rows. CPU lanes remain separate. The student PDF source is checked every minute, including overnight. Between full polls, an unchanged file costs one state lookup and zero D1 writes. A change triggers a fresh check under the source lease. Daytime live cards, queues and attention still run every minute.

Dataset activation creates fanout cursors only for groups with active subscribers. Every group snapshot remains available. A new/resumed subscription obtains current snapshots through its own durable onboarding jobs; a group that becomes empty after activation is still skipped by fanout recovery.
Personal migration `0004_job_retention_index.sql` can be applied independently after 0003. It builds an index for eligible completed callbacks and commands and then removes the previous completion index. Existing Workers and the optimized Worker can run with either index. When upgrading an existing personal D1, check its schema and apply only the outstanding migration to that database.

### Статика Mini App

При обновлении существующей конфигурации Main перенесите поля `build` и `assets`
из `wrangler.example.jsonc`. Wrangler запускает `node scripts/prepare-assets.js`
перед сборкой. Меняйте исходники в `miniapp/`. Путь к статике включает хеш
всего набора файлов, а HTML перепроверяется при каждом открытии.

## Доступ к новому интерфейсу Mini App

### Обслуживание Personal

Для наблюдения используйте закрытый `/internal/health`, поля `personal.storage` и `personal.maintenance`.
Владелец также видит предупреждения в личном `/status`. Проверяйте время последнего прохода,
причину паузы, остатки в просмотренных страницах, прогноз до конца суток UTC и рост по дням.
Размер страницы не равен размеру всей очереди. Отдельно сверяйте фактические показатели обеих баз в Cloudflare.

Фоновая обработка проверяет сроки каждые 15 минут. До 32 записей за такт и до 5000 расчетных
записей D1 за сутки на обработку очередей. При ожидающей доставке и низком запасе бюджета она откладывается.
После простоя дождитесь обычных проходов. Если предупреждение сохраняется, проверьте состояние Cron,
бюджеты и индексные планы. Не запускайте массовое удаление и повторную отправку.

### Режимы доступа

В обоих Workers задайте одинаковый MINIAPP_PREVIEW. Значение off оставляет прежний интерфейс. Для ограниченного доступа укажите owner и числовые ID или имена Telegram через запятую. Значение all открывает интерфейс всем пользователям Mini App. Кабинет преподавателя требует отдельного подтверждения владельцем. При all уведомления о новых заданиях получают активные ученики соответствующей группы.

Для отката верните прежнее значение в обеих конфигурациях. При смене режима сначала разверните Personal, затем Main. Данные заявок и заданий сохраняются.

Для автокарточек преподавателей задайте в Main `TEACHER_AUTOCARDS=true` после обновления Personal. Нужны включенные Personal и Mini App, доступ к кабинету и подтвержденная заявка. Профили с ученической группой исключены. Флаг управляет постановкой новых карточек. Существующие сообщения, их живые обновления и уже поставленные задания сохраняются.
