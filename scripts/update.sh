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

COMPOSE=(docker compose)
if [ -f .env.production ] && [ -f docker-compose.production.yml ]; then
  # Старым установкам v0.4 не хватает токена обновления из интерфейса.
  if ! grep -q '^UPDATE_TOKEN=' .env.production; then
    if command -v python3 >/dev/null 2>&1; then
      UPDATE_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
    else
      UPDATE_TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
    fi
    printf 'UPDATE_TOKEN=%s\n' "$UPDATE_TOKEN" >> .env.production
  fi
  COMPOSE=(docker compose --env-file .env.production -f docker-compose.production.yml)
  if [ -f docker-compose.caddy.yml ] && grep -q '^CADDY_ENABLED=true' .env.production; then
    COMPOSE+=(-f docker-compose.caddy.yml)
  fi
fi

if [ "$ACTION" = "--rollback" ]; then
  if [ ! -f .floc-backup.tar.gz ]; then
    echo "Резервная копия .floc-backup.tar.gz не найдена." >&2
    exit 1
  fi
  echo "Откатываю код из .floc-backup.tar.gz…"
  tar -xzf .floc-backup.tar.gz -C "$ROOT" --exclude=.env --exclude=.env.production
  "${COMPOSE[@]}" up -d --build
  echo "Откат выполнен. Данные в томах Docker не затронуты."
  exit 0
fi

if [ "$ACTION" = "--help" ] || [ "$ACTION" = "-h" ]; then
  echo "Использование: update.sh [latest | vX.Y | --rollback]"
  exit 0
fi

VERSION="$ACTION"
if [ "$VERSION" = "latest" ]; then
  URL="https://api.github.com/repos/${REPOSITORY}/releases/latest"
  RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$URL")" || {
    echo "Не удалось получить последний релиз GitHub (${REPOSITORY})." >&2
    exit 1
  }
  TARBALL="$(printf '%s' "$RELEASE_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tarball_url"])')"
  LABEL="$(printf '%s' "$RELEASE_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])')"
else
  LABEL="$VERSION"
  case "$LABEL" in v*) ;; *) LABEL="v${LABEL}" ;; esac
  TARBALL="https://github.com/${REPOSITORY}/archive/refs/tags/${LABEL}.tar.gz"
fi

echo "Сохраняю текущий код в .floc-backup.tar.gz…"
tar --exclude=.env --exclude=.env.production --exclude=.git --exclude=node_modules \
  --exclude=.floc-backup.tar.gz -czf .floc-backup.tar.gz .

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Скачиваю FLOC ${LABEL}…"
curl -fsSL "$TARBALL" | tar -xz -C "$TMP" --strip-components=1
# .env и .env.production не перезаписываются; данные лежат в томах Docker.
tar -C "$TMP" --exclude=.env --exclude=.env.production -cf - . | tar -C "$ROOT" -xf -

echo "Пересобираю и перезапускаю контейнеры…"
"${COMPOSE[@]}" up -d --build
echo "Обновлено до ${LABEL}. Откат: ./scripts/update.sh --rollback"
