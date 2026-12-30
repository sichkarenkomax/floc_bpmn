<p align="center">
  <img src="docs/assets/logo.svg" alt="FLOC — Flow Composer" width="300" />
</p>

# FLOC — Flow Composer

[Русская версия](#русская-версия) · English

A BPMN diagram editor: colorful modeling like Bizagi, model checks, token simulation
and real-time collaboration like StormBPM. FLOC stands for **Flow Composer**.
The project was built with Freebuff and OpenCode. Plan and statuses are in
[docs/ROADMAP.md](docs/ROADMAP.md).

Current state: **v0.4** — collaboration and platform. On top of the editor,
validation and token simulation (`v0.2`–`v0.3`), FLOC has accounts and roles, ACL,
access groups, real-time co-editing (CRDT), presence and cursors, comments with
mentions and notifications, version diff and restore, public read-only links,
attachments via S3/MinIO, folders and trash in the diagram library, a module
foundation, a bilingual ru/en UI, and one-command install, update and uninstall.
Details are in [docs/releases/v0.4.md](docs/releases/v0.4.md).

![FLOC demo: library, editor and export dialog](docs/assets/demo.gif)

## Quick start

```bash
cp .env.example .env
make up          # docker compose up -d --build
```

- editor — http://localhost
- API and Swagger — http://localhost:8000/docs
- MinIO console — http://localhost:9001 (`minioadmin` / `minioadmin`), only with `make up-full`

Stop: `make down`. Postgres/Redis/MinIO data lives in named volumes.
Demo data: `make seed`.

The production profile builds a static frontend behind nginx, runs the backend without
`--reload`, starts MinIO for attachments, disables Swagger and listens on loopback only:

```bash
cp .env.production.example .env.production
# set Postgres, Redis and S3/MinIO passwords, PUBLIC_ORIGIN, optionally BIND_ADDRESS/FRONTEND_PORT
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build
```

The UI is served at `http://127.0.0.1:8080`; publish it externally through your reverse
proxy with TLS. In production, CSP/security headers, rate limiting, timeouts and
disabled `/docs`/`/openapi.json` are enabled. Attachments live in MinIO (`miniodata`
volume); the MinIO console is not published.

## Install and update

Anonymous access is closed. You need a clean machine with Docker, Docker Compose v2,
curl and python3 (or openssl). The install script checks for these dependencies and
compares Docker Engine and Docker Compose versions with the latest GitHub releases:
missing packages are offered through the system package manager (`apt`, `dnf`, `apk`,
`pacman`, `brew`), Docker is installed with the official `get.docker.com` script and
Compose as a plugin from GitHub. In non-interactive mode it installs nothing; set
`FLOC_INSTALL_DEPS=yes|no` to control this explicitly.

One-command installation of the latest GitHub release:

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/install.sh | bash
```

The script shows a menu: choose a number to change a parameter, then **8** to start. You can also preset defaults with environment variables:

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/install.sh \
  | FLOC_DIR="$HOME/floc" FLOC_ORIGIN="https://bpmn.example.com" \
    FLOC_REGISTRATION=closed FLOC_ADMIN_LOGIN="admin" \
    FLOC_ADMIN_PASSWORD="long-password" bash -s -- latest
```

What the script does:

- downloads the release (default `latest`, or a tag such as `v0.5`);
- offers Docker Registry mirrors for Russia (`mirror.gcr.io`, `docker.m.daocloud.io`) and merges them into `/etc/docker/daemon.json` on request;
- shows a menu with install directory, FLOC bind address and port, public site URL, Caddy, registration, administrator and Docker mirrors;
- Caddy options: do not use; install a new Caddy container (asks for the HTTP port and writes `Caddyfile`); add FLOC to an existing Caddy on the host (finds or asks for the `Caddyfile`, validates it and reloads `caddy`); add FLOC to an existing Caddy container (finds the Caddyfile via Docker mounts, adds the block and runs `caddy reload`); existing Caddy files get a backup `*.bak-floc` and a marked block `# >>> FLOC (managed by installer) >>>`; for a Caddy container in bridge mode the script asks for the FLOC bind address and the address that Caddy uses to reach FLOC;
- generates long Postgres, Redis and S3/MinIO passwords in `.env.production`;
- builds the production profile and starts containers on `127.0.0.1:8080`;
- creates an administrator when registration is closed; an empty password is allowed — the administrator sets it on first sign-in;
- with open registration, the first registered user becomes the administrator.

Variables: `FLOC_DIR` (install directory, default `~/floc`), `FLOC_ORIGIN` (public CORS
origin), `FLOC_PORT` (default 8080), `FLOC_BIND_ADDRESS` (default 127.0.0.1),
`FLOC_REGISTRATION` (`true`/`false`), `FLOC_ADMIN_LOGIN` (username or email; `FLOC_ADMIN_EMAIL` is also accepted), `FLOC_ADMIN_PASSWORD` (may be empty),
`FLOC_POSTGRES_PASSWORD`, `FLOC_REDIS_PASSWORD`, `FLOC_S3_ACCESS_KEY`,
`FLOC_S3_SECRET_KEY`, `FLOC_INSTALL_DEPS` (`yes` — install and update dependencies
without questions, `no` — do not touch them), `FLOC_CADDY` (`yes`/`new`, `no`,
`host` — existing Caddy on the host, `docker` — existing Caddy container),
`FLOC_CADDY_PORT` (new Caddy HTTP port), `FLOC_CADDYFILE` (existing Caddyfile on
the host), `FLOC_CADDY_CONTAINER` (existing Caddy container name),
`FLOC_DOCKER_MIRRORS` (`yes`/`no`). Without a terminal the script skips the menu.

The admin page `/admin` has **Backups** (create and download compressed PostgreSQL
SQL dumps from the `backupdata` volume) and **Updates** (check the GitHub release
and run the update from the UI through the internal `updater` service; the update
notice also checks GitHub automatically every 10 minutes).

Users can sign in with either email or username; a username is optional at
registration and required at install time for the closed-registration admin.
In the profile page every user can change their full name, position, avatar,
username, email and password. Administrators can edit all profile fields,
reset passwords and delete users from the user menu in `/admin`.

Publish the service externally through your reverse proxy with TLS.

One-command update (works from any directory):

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/update.sh | bash
# or from the install directory:
./scripts/update.sh latest      # specific tag: ./scripts/update.sh v0.4
./scripts/update.sh --rollback  # restore previous code from .floc-backup.tar.gz
```

Before updating, the script saves the current code to `.floc-backup.tar.gz`.
`.env` and `.env.production` are not overwritten; Docker volume data is kept.
The install directory is taken from `FLOC_DIR` or `~/floc`.

The UI shows an “Update available” banner with release notes; it can be hidden until
the next tag.

The About page (`/about`) is available without signing in and lists open-source
dependencies, licenses and compatibility with Bizagi and StormBPMN.

The Documentation page (`/docs`) shows two collapsible sections — the guide and
the releases — in read-only mode. The page shows documents in the interface
language: Russian text has no suffix, English text is a separate file with the
`.en.md` suffix. Signed-in users can open it from the left menu.

## Full uninstall

The uninstall script removes containers, data volumes, compose images and the install
directory (after a confirmation):

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/uninstall.sh | bash
# or from the install directory:
./scripts/uninstall.sh
./scripts/uninstall.sh --yes             # no questions
./scripts/uninstall.sh --keep-data       # keep Docker volumes with the database
./scripts/uninstall.sh --keep-files      # keep the install directory and .env files
./scripts/uninstall.sh --keep-images     # keep Docker images
```

The install directory comes from `FLOC_DIR`, the script location, or `~/floc`.
Without `--yes`, deletion asks for confirmation. As a safeguard, the directory is
deleted only if it looks like an installation (has `.env.production`) or `FLOC_FORCE=1`
is set.

## Interface language

The UI is available in Russian and English. Switch the language on the sign-in page or in
**Settings → Interface language**; the choice is saved in the browser and in the account
profile, so it follows the user across devices. The selected language is applied
immediately.

## License

Project code is distributed under the MIT license ([LICENSE](LICENSE)).
Dependencies use their own licenses: MIT, BSD, Apache-2.0, ISC, MPL-2.0 (build) and
LGPL-3.0-or-later (`svglib`). The `bpmn-js` license requires keeping the bpmn.io link
visible on the editor canvas.

## Without Docker

Requires Python 3.12+, Node 22.12+ (CI and Docker use Node 24), and running Postgres and
Redis.

```bash
cd backend && uv sync
DATABASE_URL=postgresql+asyncpg://bpmn:bpmn@localhost:5432/bpmn \
REDIS_URL=redis://localhost:6379/0 \
uv run uvicorn app.main:app --reload --port 8000

cd frontend && npm ci && npm run dev
```

The frontend opens at http://localhost:5173. In Docker it is still available at
http://localhost: port 80 is set explicitly in the container command, so no host root
rights are needed for local development.

Hosts in `.env` target compose (`postgres`, `redis`), so override them for local runs as
shown above.

## Structure

```
backend/app/bpmn/   BPMN model, parser, XML generator, XSD validation
backend/app/db/     diagrams, versions, permissions, comments, attachments
backend/app/api/    routes: health, diagrams, comments, export
backend/app/validation/ BPMN rules, rule config, DOCX report
backend/app/export/ JSON, CSV, XLSX, DOCX and PDF
backend/migrations/ Alembic migrations
frontend/           React + TypeScript + bpmn-js: editor, export, themes, i18n
docs/ROADMAP.md     roadmap and the single source of task statuses
docs/SIMULATION.md  token simulation: events, branches, cycles and limits
docs/module-ideas/  postponed module ideas: users, wiki, tasks, chats, import/export, API, SSO, audit, plugins, CLI
docs/adr/           accepted architecture decisions
infra/              Postgres initialization, then nginx/Helm
scripts/tasks.py    roadmap progress summary
scripts/validate.py diagram validation through API for CI
scripts/benchmark_validation.py benchmark for 200/500/1000 elements
scripts/benchmark_large.py p95 open/save for a 1000+ element diagram
```

## Diagrams API

| Method             | Path                                                        | What it does                                                                                                       |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `POST`             | `/api/v1/diagrams`                                          | create (without `bpmn_xml`, an empty diagram is generated)                                                         |
| `GET`              | `/api/v1/diagrams`                                          | list, `?limit=&offset=`                                                                                            |
| `GET/PATCH/DELETE` | `/api/v1/diagrams/{id}`                                     | metadata, rename, delete                                                                                           |
| `GET`              | `/api/v1/diagrams/{id}/bpmn`                                | BPMN XML as `application/xml`, with `ETag`                                                                         |
| `PUT`              | `/api/v1/diagrams/{id}/bpmn`                                | save XML: XSD validation, required `If-Match` (428 when missing, 409 when stale), streamed body up to 5 MiB        |
| `POST`             | `/api/v1/diagrams/{id}/validate`                            | validate saved XML; `?include=xsd,structure,gateway,event,lane`, diagram errors return `valid=false` with HTTP 200 |
| `GET`              | `/api/v1/diagrams/{id}/validation`                          | same for the UI, marked `deprecated` — use `POST /validate` for CI                                                 |
| `GET`              | `/api/v1/diagrams/{id}/validation/report.docx`              | DOCX report: summary and findings table                                                                            |
| `GET`              | `/api/v1/diagrams/{id}/versions`                            | version history with author and size                                                                               |
| `POST`             | `/api/v1/diagrams/{id}/versions`                            | create a checkpoint from the working copy                                                                          |
| `GET`              | `/api/v1/diagrams/{id}/versions/{version_id}/xml`           | version XML for preview                                                                                            |
| `PATCH`            | `/api/v1/diagrams/{id}/versions/{version_id}`               | pin/unpin a version                                                                                                |
| `DELETE`           | `/api/v1/diagrams/{id}/versions/{version_id}`               | delete a version (except the current and referenced ones)                                                          |
| `GET`              | `/api/v1/diagrams/{id}/versions/diff?base=&target=`         | changes between versions                                                                                           |
| `POST`             | `/api/v1/diagrams/{id}/versions/{version_id}/restore`       | restore a snapshot                                                                                                 |
| `WS`               | `/api/v1/diagrams/{id}/live`                                | live comment events                                                                                                |
| `WS`               | `/api/v1/notifications/live`                                | live user notifications                                                                                            |
| `GET`              | `/api/v1/diagrams/{id}/attachments?element_id=`             | diagram or element attachments                                                                                     |
| `POST`             | `/api/v1/diagrams/{id}/attachments`                         | upload a file (multipart: `file`, `element_id`)                                                                    |
| `GET`              | `/api/v1/diagrams/{id}/attachments/{attachment_id}/content` | download/show a file (`?download=true`)                                                                            |
| `DELETE`           | `/api/v1/diagrams/{id}/attachments/{attachment_id}`         | delete an attachment                                                                                               |
| `POST`             | `/api/v1/diagrams/{id}/exports/{fmt}`                       | `json`, `csv`, `xlsx`, `docx`, `pdf` from current XML                                                              |
| `POST`             | `/api/v1/diagrams/{id}/exports/{fmt}/jobs`                  | queue an export (202)                                                                                              |
| `GET`              | `/api/v1/diagrams/{id}/exports/jobs`                        | export history with progress                                                                                       |
| `GET`              | `/api/v1/diagrams/{id}/exports/jobs/{job_id}/download`      | download the finished file                                                                                         |

Rules are simple: XML is checked against the official BPMN 2.0 XSD in one pass and an
error returns a line and column; `PUT /bpmn` also returns `X-Validation-Errors` /
`X-Validation-Warnings`, but saves a draft with errors; every edit creates a new version;
identical XML does not create a version. A new diagram gets a type — process or
choreography; exporting the current canvas does not require saving first. SVG/PNG/BPMN
are produced by bpmn-js, other formats by the server.

Element comments are a separate resource:
`GET/POST /api/v1/diagrams/{id}/comments`, `PATCH/DELETE .../comments/{comment_id}`
(resolve/reopen via `{"resolved": true|false}`). The list returns a page
`{items,total,limit,offset}` and accepts `element_id`, `status=all|open|resolved`,
`author_id`, `limit` (1–200) and `offset`. An `@email` mention creates a notification,
the author is subscribed to the thread automatically; the subscription is toggled via
`GET/PUT /api/v1/diagrams/{id}/comment-subscription`, notifications via
`GET /api/v1/notifications` and `PATCH /api/v1/notifications/{id}`.

Migrations: `make migrate` (or `cd backend && uv run alembic upgrade head`).

## Diagram validation

In the editor, the Validate button and the Problems panel show errors with navigation to
the element; canvas markers are colored by the worst severity. Checks cover structure
(start/end, reachability, dangling flows, ids, lanes), gateways (branches without a
condition and default, mixed gateways) and events (boundary, start/end, event gateway).
Conditions are not executed.

For CI:

```bash
BPMN_API_URL=http://localhost:8000/api/v1 BPMN_DIAGRAM_ID=<id> \
  python3 scripts/validate.py            # exit 1 when valid=false; make returns 2
# or
make validate DIAGRAM_ID=<id>
```

Custom rules are a JSON file in `VALIDATION_RULES_FILE` (data only, no code):

```json
{
  "rules": { "BPMN-STRUCT-009": { "enabled": false } },
  "custom_rules": [
    { "id": "BPMN-CUSTOM-001", "kind": "max_elements", "max": 50 },
    {
      "id": "BPMN-CUSTOM-002",
      "kind": "required_attribute",
      "attribute": "documentation",
      "node_types": ["userTask"]
    }
  ]
}
```

Config errors do not break validation: they arrive in `config_errors` and are shown
separately in the panel. Benchmark: `make bench` (p95 6/13/27 ms for 200/500/1000 tasks).

## Checks

| Command                           | What it does                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------- |
| `make check`                      | everything a PR must pass: lint, types, tests, format                                       |
| `make test`                       | pytest + vitest                                                                             |
| `make lint`                       | ruff + eslint                                                                               |
| `make typecheck`                  | mypy strict + tsc                                                                           |
| `make tasks`                      | how many tasks are done, in progress or not started                                         |
| `make seed`                       | create demo diagrams on the running stack                                                   |
| `make gif`                        | rebuild `docs/assets/demo.gif` on the running stack                                         |
| `make migrate`                    | apply database migrations                                                                   |
| `make validate DIAGRAM_ID=…`      | validate a diagram through API, non-zero exit on errors                                     |
| `make bench`                      | validation benchmark for 200/500/1000 elements                                              |
| `make bench-large`                | p95 open/save for 1000+ elements (`FLOC_EMAIL`, `FLOC_PASSWORD`)                            |
| `cd frontend && npm run test:e2e` | Playwright editor scenario; needs a live stack (`E2E_BASE_URL`, default `http://127.0.0.1`) |

## Roadmap progress

Statuses are tracked with checkboxes right in `docs/ROADMAP.md`: `[ ]` — not started,
`[~]` — in progress, `[x]` — done, `[!]` — blocked. There is no external tracker.

```bash
make tasks                  # summary by stage
python3 scripts/tasks.py --stage 1 --status todo
```

---

## Русская версия

[English](#floc--flow-composer) · Русский

Редактор BPMN-схем: цветное моделирование как в Bizagi, проверки, прогон токена и
совместная работа как в StormBPM. FLOC расшифровывается как **Flow Composer** —
компоновщик потоков. Программа собрана с помощью Freebuff и OpenCode.
План и статусы — в [docs/ROADMAP.md](docs/ROADMAP.md).

Текущее состояние: **v0.4** — командный режим и платформа. Помимо редактора,
проверки схемы и симуляции токена (`v0.2`–`v0.3`), в FLOC есть учётные записи и
роли, ACL, группы доступа, совместное редактирование (CRDT), присутствие и курсоры,
комментарии с упоминаниями и уведомлениями, дифф и восстановление версий,
публичные read-only ссылки, вложения через S3/MinIO, папки и корзина в библиотеке
схем, модульный фундамент, интерфейс ru/en и установка, обновление и удаление
одной командой. Подробности — в [docs/releases/v0.4.md](docs/releases/v0.4.md).

![Демо FLOC: библиотека, редактор и диалог экспорта](docs/assets/demo.gif)

### Быстрый старт

```bash
cp .env.example .env
make up          # docker compose up -d --build
```

- редактор — http://localhost
- API и Swagger — http://localhost:8000/docs
- консоль MinIO — http://localhost:9001 (`minioadmin` / `minioadmin`), только `make up-full`

Остановить: `make down`. Данные Postgres/Redis/MinIO живут в именованных томах.
Демо-данные: `make seed`.

Production-профиль собирает статический frontend за nginx, запускает backend без
`--reload`, поднимает MinIO для вложений, закрывает Swagger и слушает только loopback:

```bash
cp .env.production.example .env.production
# задайте пароли Postgres, Redis и S3/MinIO, PUBLIC_ORIGIN и при необходимости BIND_ADDRESS/FRONTEND_PORT
docker compose --env-file .env.production -f docker-compose.production.yml up -d --build
```

UI на `http://127.0.0.1:8080`; наружу его публикует ваш reverse proxy с TLS.
В production включаются CSP/security headers, rate limiting, таймауты и отключённые
`/docs`/`/openapi.json`. Вложения хранятся в MinIO (том `miniodata`); консоль MinIO
наружу не публикуется.

### Установка и обновление

Анонимный доступ закрыт. Нужна чистая машина с Docker, Docker Compose v2, curl
и python3 (или openssl). Скрипт установки проверяет наличие зависимостей и
сверяет версии Docker Engine и Docker Compose с последними релизами GitHub:
недостающие пакеты предлагает поставить через штатный пакетный менеджер
(`apt`, `dnf`, `apk`, `pacman`, `brew`), Docker — официальным скриптом
`get.docker.com`, Compose — плагином из GitHub. В неинтерактивном режиме
ничего не ставит; поведение задаёт `FLOC_INSTALL_DEPS=yes|no`.

Установка последнего релиза GitHub одной командой:

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/install.sh | bash
```

Скрипт показывает меню: выберите номер пункта, чтобы изменить параметр, затем **8**, чтобы начать установку. Значения по умолчанию можно задать переменными окружения:

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/install.sh \
  | FLOC_DIR="$HOME/floc" FLOC_ORIGIN="https://bpmn.example.com" \
    FLOC_REGISTRATION=closed FLOC_ADMIN_LOGIN="admin" \
    FLOC_ADMIN_PASSWORD="длинный-пароль" bash -s -- latest
```

Что делает скрипт:

- скачивает релиз (по умолчанию `latest`, можно указать тег `v0.5`);
- предлагает настроить зеркала Docker Registry для России (`mirror.gcr.io`, `docker.m.daocloud.io`) и по согласию дописывает их в `/etc/docker/daemon.json`;
- показывает меню: каталог установки, адрес и порт FLOC, публичный адрес сайта, Caddy, регистрация, администратор, зеркала Docker Registry;
- варианты Caddy: не использовать; установить новый контейнер Caddy (спрашивает HTTP-порт и создаёт `Caddyfile`); добавить FLOC в уже установленный Caddy на хосте (находит или спрашивает `Caddyfile`, проверяет его и перезагружает службу `caddy`); добавить FLOC в существующий контейнер Caddy (находит Caddyfile через тома Docker, дописывает блок и выполняет `caddy reload`); перед правкой существующего Caddyfile делается бэкап `*.bak-floc`, блок помечается `# >>> FLOC (managed by installer) >>>`; для контейнера Caddy в bridge-сети скрипт спрашивает адрес привязки FLOC и адрес, по которому Caddy обращается к FLOC;
- генерирует длинные пароли Postgres, Redis и S3/MinIO в `.env.production`;
- собирает production-профиль и запускает контейнеры на `127.0.0.1:8080`;
- при закрытой регистрации создаёт администратора; пароль можно не задавать — администратор задаст его при первом входе;
- при открытой регистрации первый зарегистрированный пользователь становится администратором.

Переменные: `FLOC_DIR` (каталог установки, по умолчанию `~/floc`),
`FLOC_ORIGIN` (публичный адрес для CORS), `FLOC_PORT` (по умолчанию 8080),
`FLOC_BIND_ADDRESS` (по умолчанию 127.0.0.1), `FLOC_REGISTRATION` (`true`/`false`),
`FLOC_ADMIN_LOGIN` (логин или email; `FLOC_ADMIN_EMAIL` тоже принимается), `FLOC_ADMIN_PASSWORD` (может быть пустым), `FLOC_POSTGRES_PASSWORD`, `FLOC_REDIS_PASSWORD`,
`FLOC_S3_ACCESS_KEY`, `FLOC_S3_SECRET_KEY`,
`FLOC_INSTALL_DEPS` (`yes` — ставить/обновлять зависимости без вопросов, `no` — не трогать),
`FLOC_CADDY` (`yes`/`new`, `no`, `host` — Caddy на хосте, `docker` — существующий контейнер Caddy), `FLOC_CADDY_PORT` (HTTP-порт нового Caddy), `FLOC_CADDYFILE` (Caddyfile на хосте), `FLOC_CADDY_CONTAINER` (имя существующего контейнера Caddy), `FLOC_DOCKER_MIRRORS` (`yes`/`no`). Без терминала меню пропускается.

В админке `/admin` есть разделы **«Бэкапы»** (создание и скачивание сжатых
SQL-дампов PostgreSQL из тома `backupdata`) и **«Обновления»** (проверка релиза
GitHub и запуск обновления из интерфейса через внутренний сервис `updater`;
уведомление об обновлении проверяет GitHub автоматически каждые 10 минут).

Вход возможен по email или логину; логин необязателен при регистрации и
спрашивается при установке с закрытой регистрацией. В профиле пользователь
меняет ФИО, должность, аватар, логин, email и пароль. Администратор может
создавать учётные записи кнопкой «Добавить пользователя» (это работает и при
закрытой регистрации), менять все поля профиля, сбрасывать пароль и удалять
пользователей через меню пользователя в `/admin`.

Наружу сервис публикует ваш reverse proxy с TLS.

Обновление одной командой (работает из любого каталога):

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/update.sh | bash
# или из каталога установки:
./scripts/update.sh latest      # конкретный тег: ./scripts/update.sh v0.4
./scripts/update.sh --rollback  # вернуть предыдущий код из .floc-backup.tar.gz
```

Перед обновлением скрипт сохраняет текущий код в `.floc-backup.tar.gz`. Файлы
`.env` и `.env.production` не перезаписываются, данные в томах Docker сохраняются.
Каталог установки берётся из `FLOC_DIR` или `~/floc`.

В интерфейсе появляется баннер «Доступна версия» со сводкой изменений релиза;
его можно скрыть до следующего тега.

Страница «О программе» (`/about`) доступна без входа и перечисляет открытые
зависимости, лицензии и совместимость с Bizagi и StormBPMN.

Страница «Документация» (`/docs`) показывает два сворачиваемых раздела —
руководство и релизы — только для чтения. Страница показывает документы на
языке интерфейса: русский текст лежит без суффикса, английский — отдельным
файлом с суффиксом `.en.md`. Вошедший пользователь открывает её из левого меню.

### Полное удаление

Скрипт удаления убирает контейнеры, тома с данными, образы compose и каталог
установки (после подтверждения):

```bash
curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/uninstall.sh | bash
# или из каталога установки:
./scripts/uninstall.sh
./scripts/uninstall.sh --yes             # без вопросов
./scripts/uninstall.sh --keep-data       # сохранить тома Docker с базой
./scripts/uninstall.sh --keep-files      # сохранить каталог установки и .env
./scripts/uninstall.sh --keep-images     # не удалять образы Docker
```

Каталог установки берётся из `FLOC_DIR`, расположения скрипта или `~/floc`.
Без `--yes` удаление спрашивает подтверждение. Для защиты каталог удаляется только
если он похож на установку (есть `.env.production`) или задан `FLOC_FORCE=1`.

### Язык интерфейса

Интерфейс доступен на русском и английском. Язык переключается на странице входа или
в **Настройки → Язык интерфейса**; выбор сохраняется в браузере и в профиле аккаунта,
поэтому следует за пользователем на разных устройствах. Выбранный язык применяется
сразу.

### Лицензия

Код проекта распространяется по лицензии MIT (файл [LICENSE](LICENSE)).
Зависимости распространяются по своим лицензиям: MIT, BSD, Apache-2.0, ISC,
MPL-2.0 (сборка) и LGPL-3.0-or-later (`svglib`). Условия лицензии `bpmn-js`
требуют оставлять видимой ссылку bpmn.io на полотне редактора.

### Без Docker

Нужны Python 3.12+, Node 22.12+ (CI и Docker используют Node 24), запущенные Postgres и Redis.

```bash
cd backend && uv sync
DATABASE_URL=postgresql+asyncpg://bpmn:bpmn@localhost:5432/bpmn \
REDIS_URL=redis://localhost:6379/0 \
uv run uvicorn app.main:app --reload --port 8000

cd frontend && npm ci && npm run dev
```

Фронтенд откроется на http://localhost:5173. В Docker он по-прежнему доступен
на http://localhost: порт 80 задаётся явно в команде контейнера, поэтому root-права
на хосте для локальной разработки не нужны.

Хосты в `.env` рассчитаны на compose (`postgres`, `redis`), поэтому при локальном
запуске переменные нужно переопределить, как показано выше.

### Структура

```
backend/app/bpmn/   модель BPMN, парсер, генератор XML, XSD-валидация
backend/app/db/     таблицы диаграмм, версий, прав, комментариев, вложений
backend/app/api/    роуты: health, диаграммы, комментарии, экспорт
backend/app/validation/ правила BPMN, конфиг правил, DOCX-отчёт
backend/app/export/ JSON, CSV, XLSX, DOCX и PDF
backend/migrations/ миграции Alembic
frontend/           React + TypeScript + bpmn-js: редактор, экспорт, темы, i18n
docs/ROADMAP.md     дорожная карта и единственный источник статусов задач
docs/SIMULATION.md  симуляция токенов: события, ветки, циклы и ограничения
docs/module-ideas/  отложенные идеи модулей: пользователи, wiki, задачи, чаты, импорт/экспорт, API, SSO, аудит, плагины, CLI
docs/adr/           принятые архитектурные решения
infra/              инициализация Postgres, далее — nginx/Helm
scripts/tasks.py    сводка прогресса по дорожной карте
scripts/validate.py CI-проверка диаграммы через API
scripts/benchmark_validation.py бенчмарк 200/500/1000 элементов
scripts/benchmark_large.py p95 открытия/сохранения схемы на 1000+ элементов
```

### API диаграмм

| Метод              | Путь                                                        | Что делает                                                                                                        |
| ------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `POST`             | `/api/v1/diagrams`                                          | создать (без `bpmn_xml` — сгенерируется пустая диаграмма)                                                         |
| `GET`              | `/api/v1/diagrams`                                          | список, `?limit=&offset=`                                                                                         |
| `GET/PATCH/DELETE` | `/api/v1/diagrams/{id}`                                     | метаданные, переименование, удаление                                                                              |
| `GET`              | `/api/v1/diagrams/{id}/bpmn`                                | BPMN XML как `application/xml`, с `ETag`                                                                          |
| `PUT`              | `/api/v1/diagrams/{id}/bpmn`                                | сохранить XML: XSD-валидация, обязательный `If-Match` (нет — 428, устарел — 409), тело до 5 МиБ читается потоково |
| `POST`             | `/api/v1/diagrams/{id}/validate`                            | проверить сохранённый XML; `?include=xsd,structure,gateway,event,lane`, ошибки схемы — `valid=false` при 200      |
| `GET`              | `/api/v1/diagrams/{id}/validation`                          | то же самое для UI, помечен `deprecated` — для CI используйте `POST /validate`                                    |
| `GET`              | `/api/v1/diagrams/{id}/validation/report.docx`              | DOCX-отчёт: сводка и таблица находок                                                                              |
| `GET`              | `/api/v1/diagrams/{id}/versions`                            | история версий с автором и размером                                                                               |
| `POST`             | `/api/v1/diagrams/{id}/versions`                            | создать контрольную точку из рабочей копии                                                                        |
| `GET`              | `/api/v1/diagrams/{id}/versions/{version_id}/xml`           | XML версии для предпросмотра                                                                                      |
| `PATCH`            | `/api/v1/diagrams/{id}/versions/{version_id}`               | закрепить/открепить версию                                                                                        |
| `DELETE`           | `/api/v1/diagrams/{id}/versions/{version_id}`               | удалить версию (кроме текущей и используемых)                                                                     |
| `GET`              | `/api/v1/diagrams/{id}/versions/diff?base=&target=`         | изменения между версиями                                                                                          |
| `POST`             | `/api/v1/diagrams/{id}/versions/{version_id}/restore`       | откат к снимку                                                                                                    |
| `WS`               | `/api/v1/diagrams/{id}/live`                                | live-события комментариев                                                                                         |
| `WS`               | `/api/v1/notifications/live`                                | live-уведомления пользователя                                                                                     |
| `GET`              | `/api/v1/diagrams/{id}/attachments?element_id=`             | вложения схемы или элемента                                                                                       |
| `POST`             | `/api/v1/diagrams/{id}/attachments`                         | загрузить файл (multipart: `file`, `element_id`)                                                                  |
| `GET`              | `/api/v1/diagrams/{id}/attachments/{attachment_id}/content` | скачать/показать файл (`?download=true`)                                                                          |
| `DELETE`           | `/api/v1/diagrams/{id}/attachments/{attachment_id}`         | удалить вложение                                                                                                  |
| `POST`             | `/api/v1/diagrams/{id}/exports/{fmt}`                       | `json`, `csv`, `xlsx`, `docx`, `pdf` из текущего XML                                                              |
| `POST`             | `/api/v1/diagrams/{id}/exports/{fmt}/jobs`                  | поставить выгрузку в очередь (202)                                                                                |
| `GET`              | `/api/v1/diagrams/{id}/exports/jobs`                        | история выгрузок с прогрессом                                                                                     |
| `GET`              | `/api/v1/diagrams/{id}/exports/jobs/{job_id}/download`      | скачать готовый файл                                                                                              |

Правила простые: XML проверяется по официальной XSD BPMN 2.0 одним разбором,
ошибка возвращается с номером строки и колонки; `PUT /bpmn` дополнительно отдаёт
`X-Validation-Errors`/`X-Validation-Warnings`, но сохраняет черновик с ошибками;
каждая правка — новая версия; одинаковый XML версию не создаёт. При создании
схемы выбирается тип — процесс или хореография; экспорт текущего холста доступен
без предварительного сохранения. SVG/PNG/BPMN собирает bpmn-js, остальные
форматы — сервер.

Комментарии к элементам схемы — отдельный ресурс:
`GET/POST /api/v1/diagrams/{id}/comments`, `PATCH/DELETE .../comments/{comment_id}`
(resolve/reopen через `{"resolved": true|false}`). Список отдаёт страницу
`{items,total,limit,offset}` и принимает `element_id`, `status=all|open|resolved`,
`author_id`, `limit` (1–200) и `offset`. Упоминание `@email` создаёт уведомление,
автор автоматически подписан на ветку; подписка переключается через
`GET/PUT /api/v1/diagrams/{id}/comment-subscription`, уведомления — через
`GET /api/v1/notifications` и `PATCH /api/v1/notifications/{id}`.

Миграции: `make migrate` (или `cd backend && uv run alembic upgrade head`).

### Проверка схемы

В редакторе кнопка «Проверить» и панель «Проблемы» показывают ошибки с переходом
к элементу; маркеры на холсте окрашены по худшей severity. Проверяются структура
(старт/финиш, достижимость, висячие потоки, id, дорожки), шлюзы (ветки без
условия и default, смешанные шлюзы) и события (граничные, старт/финиш,
событийный шлюз). Условия не исполняются.

Для CI:

```bash
BPMN_API_URL=http://localhost:8000/api/v1 BPMN_DIAGRAM_ID=<id> \
  python3 scripts/validate.py            # код 1 при valid=false; make вернёт 2
# или
make validate DIAGRAM_ID=<id>
```

Свой набор правил — JSON-файл в `VALIDATION_RULES_FILE` (только данные, без кода):

```json
{
  "rules": { "BPMN-STRUCT-009": { "enabled": false } },
  "custom_rules": [
    { "id": "BPMN-CUSTOM-001", "kind": "max_elements", "max": 50 },
    {
      "id": "BPMN-CUSTOM-002",
      "kind": "required_attribute",
      "attribute": "documentation",
      "node_types": ["userTask"]
    }
  ]
}
```

Ошибки конфига не ломают проверку: они приходят в `config_errors` и показываются
в панели отдельно. Бенчмарк: `make bench` (p95 6/13/27 мс на 200/500/1000 задач).

### Проверки

| Команда                           | Что делает                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `make check`                      | всё, что должен проходить PR: линт, типы, тесты, формат                                           |
| `make test`                       | pytest + vitest                                                                                   |
| `make lint`                       | ruff + eslint                                                                                     |
| `make typecheck`                  | mypy strict + tsc                                                                                 |
| `make tasks`                      | сколько задач сделано, в работе и не начато                                                       |
| `make seed`                       | создать демонстрационные диаграммы на запущенном стенде                                           |
| `make gif`                        | пересобрать `docs/assets/demo.gif` на запущенном стеке                                            |
| `make migrate`                    | применить миграции БД                                                                             |
| `make validate DIAGRAM_ID=…`      | проверить диаграмму через API, ненулевой код при ошибках                                          |
| `make bench`                      | бенчмарк валидации 200/500/1000 элементов                                                         |
| `make bench-large`                | p95 открытия/сохранения 1000+ элементов (`FLOC_EMAIL`, `FLOC_PASSWORD`)                           |
| `cd frontend && npm run test:e2e` | Playwright-сценарий редактора; нужен живой стек (`E2E_BASE_URL`, по умолчанию `http://127.0.0.1`) |

### Прогресс по дорожной карте

Статусы ведутся чекбоксами прямо в `docs/ROADMAP.md`: `[ ]` — не начато,
`[~]` — в работе, `[x]` — готово, `[!]` — блокер. Внешнего трекера нет.

```bash
make tasks                  # сводка по этапам
python3 scripts/tasks.py --stage 1 --status todo
```
