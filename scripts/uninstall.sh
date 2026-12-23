#!/usr/bin/env bash
# Полное удаление FLOC: контейнеры, тома с данными, образы и каталог установки.
# Запуск из каталога установки: ./scripts/uninstall.sh
# Или одной командой: curl -fsSL .../scripts/uninstall.sh | bash
set -euo pipefail

YES=0
KEEP_DATA=0
KEEP_FILES=0
KEEP_IMAGES=0

for ARG in "$@"; do
  case "$ARG" in
    -y | --yes) YES=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --keep-files) KEEP_FILES=1 ;;
    --keep-images) KEEP_IMAGES=1 ;;
    -h | --help)
      cat <<'EOF'
Использование: uninstall.sh [--yes] [--keep-data] [--keep-files] [--keep-images]

  --yes, -y      не задавать вопросов (для автоматизации)
  --keep-data    сохранить тома Docker (базу данных и файлы)
  --keep-files   сохранить каталог установки и .env/.env.production
  --keep-images  не удалять образы Docker, только контейнеры и тома

Каталог установки: FLOC_DIR, иначе определяется по расположению скрипта или ~/floc.
Полное удаление по умолчанию: контейнеры, тома, образы compose и каталог установки.
EOF
      exit 0
      ;;
    *)
      echo "Неизвестный параметр: $ARG (см. --help)" >&2
      exit 2
      ;;
  esac
done

ROOT=""
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
if [ -n "$SCRIPT_SOURCE" ] && [ -f "$SCRIPT_SOURCE" ]; then
  CANDIDATE="$(cd "$(dirname "$SCRIPT_SOURCE")/.." && pwd)"
  if [ -f "$CANDIDATE/docker-compose.yml" ] || [ -f "$CANDIDATE/.env.production" ]; then
    ROOT="$CANDIDATE"
  fi
fi
if [ -z "$ROOT" ]; then
  for CANDIDATE in "${FLOC_DIR:-$HOME/floc}" "$PWD"; do
    if [ -f "$CANDIDATE/docker-compose.yml" ] || [ -f "$CANDIDATE/.env.production" ]; then
      ROOT="$(cd "$CANDIDATE" && pwd)"
      break
    fi
  done
fi
if [ -z "$ROOT" ]; then
  echo "Каталог установки не найден. Укажите его: FLOC_DIR=~/floc bash uninstall.sh" >&2
  exit 1
fi

if [ "$ROOT" = "/" ] || [ "$ROOT" = "$HOME" ]; then
  echo "Отказ: подозрительный каталог установки ${ROOT}." >&2
  exit 1
fi

CONTAINERS="контейнеры"
if [ "$KEEP_DATA" -eq 0 ]; then
  CONTAINERS="${CONTAINERS}, тома с данными"
fi
if [ "$KEEP_IMAGES" -eq 0 ]; then
  CONTAINERS="${CONTAINERS}, образы"
fi
if [ "$KEEP_FILES" -eq 0 ]; then
  CONTAINERS="${CONTAINERS} и каталог ${ROOT}"
fi

echo "Будут удалены: ${CONTAINERS}."
if [ "$YES" -eq 0 ]; then
  ANSWER=""
  if [ -r /dev/tty ] && [ -w /dev/tty ]; then
    read -r -p "Продолжить полное удаление FLOC? [y/N] " ANSWER < /dev/tty || true
  elif [ -t 0 ]; then
    read -r -p "Продолжить полное удаление FLOC? [y/N] " ANSWER || true
  fi
  case "$ANSWER" in
    y | Y | yes | YES) ;;
    *)
      echo "Отменено."
      exit 0
      ;;
  esac
fi

cd "$ROOT"
if command -v docker >/dev/null 2>&1; then
  COMPOSE=(docker compose)
  if [ -f .env.production ] && [ -f docker-compose.production.yml ]; then
    COMPOSE=(docker compose --env-file .env.production -f docker-compose.production.yml)
    if [ -f docker-compose.caddy.yml ] && grep -q '^CADDY_ENABLED=true' .env.production; then
      COMPOSE+=(-f docker-compose.caddy.yml)
    fi
  fi
  RMI=()
  if [ "$KEEP_IMAGES" -eq 0 ]; then
    RMI=(--rmi all)
  fi
  VOLUMES=(-v)
  if [ "$KEEP_DATA" -eq 1 ]; then
    VOLUMES=()
  fi
  echo "Останавливаю контейнеры…"
  "${COMPOSE[@]}" down "${VOLUMES[@]}" --remove-orphans "${RMI[@]}" || {
    echo "Не удалось удалить контейнеры через docker compose. Удалите их вручную." >&2
    exit 1
  }
else
  echo "Docker не найден — пропускаю удаление контейнеров." >&2
fi

if [ "$KEEP_FILES" -eq 0 ]; then
  if [ -f "$ROOT/.env.production" ] || [ "${FLOC_FORCE:-0}" = "1" ]; then
    echo "Удаляю каталог ${ROOT}…"
    cd /
    rm -rf -- "$ROOT"
    echo "FLOC полностью удалён."
  else
    echo "Каталог ${ROOT} не похож на установку (нет .env.production)." >&2
    echo "Файлы оставлены; для удаления задайте FLOC_FORCE=1." >&2
  fi
else
  echo "Каталог ${ROOT} сохранён."
fi
