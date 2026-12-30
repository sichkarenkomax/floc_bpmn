#!/usr/bin/env bash
# 6.6: обновление FLOC до релиза GitHub с резервной копией кода.
# Запуск из каталога установки: ./scripts/update.sh latest
# Или одной командой: curl -fsSL .../scripts/update.sh | bash
set -euo pipefail

REPOSITORY="${FLOC_REPOSITORY:-sichkarenkomax/floc_bpmn}"
ACTION="${1:-latest}"

ROOT=""
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  CANDIDATE="$(cd "$(dirname "$SCRIPT_SOURCE")/.." && pwd)"
  if [ -f "$CANDIDATE/docker-compose.yml" ]; then
    ROOT="$CANDIDATE"
  fi
fi
if [ -z "$ROOT" ]; then
  for CANDIDATE in "${FLOC_DIR:-$HOME/floc}" "$PWD"; do
    if [ -f "$CANDIDATE/docker-compose.yml" ]; then
      ROOT="$CANDIDATE"
      break
    fi
  done
fi
if [ -z "$ROOT" ]; then
  echo "Каталог установки не найден. Укажите его: FLOC_DIR=~/floc bash -s -- latest" >&2
  exit 1
fi
cd "$ROOT"

random_secret() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import secrets; print(secrets.token_urlsafe(24))'
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d '[:space:]'
  fi
}

# Выбор compose делается после распаковки релиза: в старых версиях набор
# compose-файлов и сервисов отличался, а в новом релизе появляются minio/updater.
detect_compose() {
  COMPOSE=(docker compose)
  if [ -f .env.production ] && [ -f docker-compose.production.yml ]; then
    COMPOSE=(docker compose --env-file .env.production -f docker-compose.production.yml)
    if [ -f docker-compose.caddy.yml ] && grep -q '^CADDY_ENABLED=true' .env.production; then
      COMPOSE+=(-f docker-compose.caddy.yml)
    fi
  fi
}

append_env() {
  local key="$1"
  local value="$2"
  if ! grep -Eq "^${key}=.+" .env.production; then
    printf '%s=%s\n' "$key" "$value" >> .env.production
  fi
}

# После обновления с v0.1–v0.5 production-compose требует переменные, которых
# не было в старом .env.production (S3-хранилище, токен updater и др.).
prepare_modules_dir() {
  # Backend работает под uid 10001, а каталог установки может принадлежать root.
  mkdir -p "$ROOT/modules"
  if [ "$(id -u)" = "0" ]; then
    chown -R 10001:10001 "$ROOT/modules" 2>/dev/null || true
  else
    chmod 0777 "$ROOT/modules" 2>/dev/null || true
  fi
}

ensure_production_env() {
  [ -f .env.production ] || return 0
  [ -f docker-compose.production.yml ] || return 0
  local frontend_port
  frontend_port="$(grep -E '^FRONTEND_PORT=.+' .env.production | tail -n 1 | cut -d= -f2- || true)"
  frontend_port="${frontend_port:-8080}"
  append_env POSTGRES_DB bpmn
  append_env POSTGRES_USER bpmn
  if ! grep -Eq '^POSTGRES_PASSWORD=.+' .env.production; then
    append_env POSTGRES_PASSWORD "$(random_secret)"
  fi
  if ! grep -Eq '^REDIS_PASSWORD=.+' .env.production; then
    append_env REDIS_PASSWORD "$(random_secret)"
  fi
  if ! grep -Eq '^PUBLIC_ORIGIN=.+' .env.production; then
    append_env PUBLIC_ORIGIN "http://127.0.0.1:${frontend_port}"
  fi
  if ! grep -Eq '^S3_ACCESS_KEY=.+' .env.production; then
    append_env S3_ACCESS_KEY "$(random_secret)"
  fi
  if ! grep -Eq '^S3_SECRET_KEY=.+' .env.production; then
    append_env S3_SECRET_KEY "$(random_secret)"
  fi
  append_env S3_BUCKET bpmn-studio
  if ! grep -Eq '^UPDATE_TOKEN=.+' .env.production; then
    append_env UPDATE_TOKEN "$(random_secret)"
  fi
  append_env REGISTRATION_ENABLED false
  append_env BIND_ADDRESS 127.0.0.1
  append_env FRONTEND_PORT 8080
}

if [ "$ACTION" = "--rollback" ]; then
  if [ ! -f .floc-backup.tar.gz ]; then
    echo "Резервная копия .floc-backup.tar.gz не найдена." >&2
    exit 1
  fi
  echo "Откатываю код из .floc-backup.tar.gz…"
  tar -xzf .floc-backup.tar.gz -C "$ROOT" --exclude=.env --exclude=.env.production
  detect_compose
  "${COMPOSE[@]}" up -d --build
  echo "Откат выполнен. Данные в томах Docker не затронуты."
  exit 0
fi

if [ "$ACTION" = "--help" ] || [ "$ACTION" = "-h" ]; then
  echo "Использование: update.sh [latest | vX.Y | --rollback]"
  exit 0
fi

VERSION="$ACTION"
TARBALL_SHA256=""
if [ "$VERSION" = "latest" ]; then
  URL="https://api.github.com/repos/${REPOSITORY}/releases?per_page=30"
  RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$URL")" || {
    echo "Не удалось получить релизы GitHub (${REPOSITORY})." >&2
    exit 1
  }
  # В репозитории лежат и релизы модулей (`kb-v0.7.0`, `mcp-v0.4.0`). Берём
  # самый свежий релиз платформы, иначе за обновление платформы принимался
  # релиз модуля. Вместе с ссылкой на архив берём ссылку на файл контрольных
  # сумм, если он опубликован среди ресурсов релиза.
  RELEASE_FIELDS="$(printf '%s' "$RELEASE_JSON" | python3 -c 'import json,re,sys
releases = json.load(sys.stdin)
pattern = re.compile(r"^[vV]?\d+(?:\.\d+)*$")
release = next((item for item in releases
                if not item.get("draft")
                and pattern.match(str(item.get("tag_name", "")))), None)
if release is None:
    sys.exit(1)
assets = {item["name"]: item["browser_download_url"] for item in release.get("assets", [])}
checksums = [name for name in assets if name == "checksums.txt" or name.endswith(".sha256")]
print(release["tarball_url"])
print(assets[checksums[0]] if checksums else "-")
print(release["tag_name"])')" || {
    echo "Не найден релиз платформы (${REPOSITORY})." >&2
    exit 1
  }
  TARBALL="$(printf '%s\n' "$RELEASE_FIELDS" | sed -n '1p')"
  SUM_URL="$(printf '%s\n' "$RELEASE_FIELDS" | sed -n '2p')"
  LABEL="$(printf '%s\n' "$RELEASE_FIELDS" | sed -n '3p')"
  if [ -n "$SUM_URL" ] && [ "$SUM_URL" != "-" ]; then
    SUM_TEXT="$(curl -fsSL "$SUM_URL")" || SUM_TEXT=""
    TARBALL_SHA256="$(printf '%s\n' "$SUM_TEXT" | grep -Eo '\b[0-9a-fA-F]{64}\b' | head -n 1 | tr 'A-F' 'a-f' || true)"
  fi
else
  LABEL="$VERSION"
  case "$LABEL" in v*) ;; *) LABEL="v${LABEL}" ;; esac
  TARBALL="https://github.com/${REPOSITORY}/archive/refs/tags/${LABEL}.tar.gz"
fi
# Явно заданная сумма (FLOC_TARBALL_SHA256) важнее опубликованной в релизе.
if [ -n "${FLOC_TARBALL_SHA256:-}" ]; then
  TARBALL_SHA256="$(printf '%s' "$FLOC_TARBALL_SHA256" | tr 'A-F' 'a-f')"
fi

echo "Сохраняю текущий код в .floc-backup.tar.gz…"
# Архив пишем вне каталога установки: иначе GNU tar видит меняющийся файл
# внутри обходимого дерева и завершается с ошибкой. Путь с PID вместо
# mktemp: busybox mktemp в образе updater не принимает шаблон с суффиксом
# («XXXXXX.tar.gz» → «Invalid argument», обновление из интерфейса падало).
BACKUP_TMP="${TMPDIR:-/tmp}/floc-backup.$$.tar.gz"
tar --exclude=.env --exclude=.env.production --exclude=.git --exclude=node_modules \
  --exclude=.floc-backup.tar.gz -czf "$BACKUP_TMP" .
mv "$BACKUP_TMP" .floc-backup.tar.gz

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Скачиваю FLOC ${LABEL}…"
# Архив GitHub задаёт своему корневому каталогу права 700 и владельца root.
# Запоминаем прежние значения и возвращаем их после распаковки: иначе
# пользователь хоста теряет доступ к каталогу установки.
ROOT_OWNER="$(stat -c '%u:%g' "$ROOT" 2>/dev/null || true)"
ROOT_MODE="$(stat -c '%a' "$ROOT" 2>/dev/null || true)"
ARCHIVE="$TMP/floc.tar.gz"
curl -fsSL "$TARBALL" -o "$ARCHIVE"
if [ -n "$TARBALL_SHA256" ]; then
  if command -v sha256sum >/dev/null 2>&1; then
    ACTUAL_SHA256="$(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
  else
    ACTUAL_SHA256="$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)"
  fi
  if [ "$ACTUAL_SHA256" != "$TARBALL_SHA256" ]; then
    echo "Контрольная сумма архива не совпала: ожидалась ${TARBALL_SHA256}, получена ${ACTUAL_SHA256}." >&2
    exit 1
  fi
  echo "Контрольная сумма архива совпала (${TARBALL_SHA256})."
else
  echo "Для ${LABEL} контрольная сумма не опубликована; архив проверяется только по структуре." >&2
fi
# Содержимое архива проверяем до распаковки: абсолютные пути, выход за каталог
# установки через «..», ссылки и жёсткие ссылки не допускаются.
ARCHIVE_LISTING="$(tar -tzf "$ARCHIVE")" || {
  echo "Архив релиза повреждён или имеет неверный формат." >&2
  exit 1
}
if printf '%s\n' "$ARCHIVE_LISTING" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  echo "Архив релиза содержит недопустимые пути." >&2
  exit 1
fi
if tar -tvzf "$ARCHIVE" | grep -Eq '^[lh]'; then
  echo "Архив релиза содержит ссылки; распаковка отменена." >&2
  exit 1
fi
tar --no-same-owner --no-same-permissions -xzf "$ARCHIVE" -C "$TMP" --strip-components=1
# .env и .env.production не перезаписываются; данные лежат в томах Docker.
tar -C "$TMP" --exclude=.env --exclude=.env.production -cf - . | tar -C "$ROOT" -xf -
if [ -n "$ROOT_OWNER" ]; then
  chown "$ROOT_OWNER" "$ROOT" 2>/dev/null || true
fi
if [ -n "$ROOT_MODE" ]; then
  chmod "$ROOT_MODE" "$ROOT" 2>/dev/null || true
fi

prepare_modules_dir
ensure_production_env
detect_compose

echo "Пересобираю и перезапускаю контейнеры…"
"${COMPOSE[@]}" up -d --build
echo "Обновлено до ${LABEL}. Откат: ./scripts/update.sh --rollback"
