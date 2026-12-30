#!/usr/bin/env bash
# 6.6: установка FLOC одной командой на чистую машину с Docker.
# Пример: curl -fsSL https://raw.githubusercontent.com/sichkarenkomax/floc_bpmn/main/scripts/install.sh | bash
set -euo pipefail

REPOSITORY="${FLOC_REPOSITORY:-sichkarenkomax/floc_bpmn}"
VERSION="${1:-${FLOC_VERSION:-latest}}"
INSTALL_DIR="${FLOC_DIR:-$HOME/floc}"

ask() {
  # ask <вопрос> <значение по умолчанию>
  local prompt="$1" default="$2" answer=""
  if [ -r /dev/tty ] && [ -w /dev/tty ]; then
    read -r -p "$prompt" answer < /dev/tty || true
  fi
  printf '%s' "${answer:-$default}"
}

ask_secret() {
  local prompt="$1" answer=""
  if [ -r /dev/tty ] && [ -w /dev/tty ]; then
    read -rs -p "$prompt" answer < /dev/tty || true
    printf '\n' > /dev/tty
  fi
  printf '%s' "$answer"
}

random_secret() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import secrets; print(secrets.token_urlsafe(24))'
  elif command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32 | tr -d '/+=' | cut -c1-32
  else
    echo "Нужен python3 или openssl для генерации паролей." >&2
    exit 1
  fi
}

say_err() {
  printf '%s\n' "$*" >&2
}

interactive() {
  [ -r /dev/tty ] && [ -w /dev/tty ]
}

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    return 1
  fi
}

version_lt() {
  # version_lt <текущая> <последняя>: true, если первая старше второй.
  [ "$1" != "$2" ] || return 1
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V 2>/dev/null | head -1)" = "$1" ]
}

json_field() {
  local key="$1" json="$2"
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$json" | python3 -c 'import json,sys; print(json.load(sys.stdin)[sys.argv[1]])' "$key"
  else
    printf '%s' "$json" | tr -d '\n' |
      sed -n "s/.*\"$key\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -1
  fi
}

latest_github_version() {
  # latest_github_version <owner/repo> [префикс тега]: пусто, если сети нет.
  local repo="$1" prefix="${2:-v}" json tag
  json="$(curl -fsSL -m 8 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/${repo}/releases/latest" 2>/dev/null)" || return 0
  tag="$(json_field tag_name "$json" 2>/dev/null || true)"
  tag="${tag#${prefix}}"
  tag="${tag#v}"
  printf '%s' "$tag"
}

want_install() {
  # want_install <вопрос> <ответ по умолчанию>; FLOC_INSTALL_DEPS=yes|no отключает вопрос.
  local prompt="$1" default="$2" answer
  case "${FLOC_INSTALL_DEPS:-}" in
    1|yes|true|y|Y) return 0 ;;
    0|no|false|n|N) return 1 ;;
  esac
  if ! interactive; then
    return 1
  fi
  answer="$(ask "$prompt" "$default")"
  case "$answer" in
    y|Y|yes|YES|да|Да|д) return 0 ;;
    *) return 1 ;;
  esac
}

install_tool() {
  local tool="$1" pkg
  case "$tool" in
    curl) pkg=curl ;;
    python3) pkg=python3 ;;
    openssl) pkg=openssl ;;
    *) return 1 ;;
  esac
  if command -v brew >/dev/null 2>&1; then
    [ "$tool" = python3 ] && pkg=python
    brew install "$pkg"
    return $?
  fi
  if command -v apt-get >/dev/null 2>&1; then
    run_root env DEBIAN_FRONTEND=noninteractive apt-get update -qq &&
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$pkg" ca-certificates
  elif command -v dnf >/dev/null 2>&1; then
    run_root dnf install -y -q "$pkg"
  elif command -v yum >/dev/null 2>&1; then
    run_root yum install -y -q "$pkg"
  elif command -v apk >/dev/null 2>&1; then
    run_root apk add --no-cache "$pkg" ca-certificates
  elif command -v pacman >/dev/null 2>&1; then
    [ "$tool" = python3 ] && pkg=python
    run_root pacman -Sy --noconfirm "$pkg"
  else
    say_err "Не знаю, как установить $tool на этой системе; поставьте вручную."
    return 1
  fi
}

ensure_tool() {
  local tool="$1" why="$2"
  if command -v "$tool" >/dev/null 2>&1; then
    return 0
  fi
  if want_install "${tool} не найден (${why}). Установить его сейчас? [Y/n]: " "y"; then
    say_err "Устанавливаю ${tool}…"
    if install_tool "$tool" && command -v "$tool" >/dev/null 2>&1; then
      return 0
    fi
    say_err "Не удалось установить ${tool} автоматически."
  fi
  return 1
}

install_docker_engine() {
  if [ "$(uname -s)" != "Linux" ]; then
    say_err "Автоустановка Docker есть только в Linux: https://docs.docker.com/engine/install/"
    return 1
  fi
  if [ "$(id -u)" -ne 0 ] && ! command -v sudo >/dev/null 2>&1; then
    say_err "Для установки Docker нужны права root или sudo."
    return 1
  fi
  say_err "Ставлю Docker Engine и Compose (официальный скрипт get.docker.com)…"
  run_root sh -c 'curl -fsSL https://get.docker.com | sh'
  if command -v systemctl >/dev/null 2>&1; then
    run_root systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  if [ "$(id -u)" -ne 0 ] && ! docker info >/dev/null 2>&1; then
    say_err "Docker установлен. Если команда docker без sudo не работает, перелогиньтесь (группа docker) или запустите установку через sudo."
  fi
  command -v docker >/dev/null 2>&1
}

configure_docker_mirrors() {
  # Зеркала Docker Registry для России: аккуратно дописываем registry-mirrors
  # в /etc/docker/daemon.json, сохраняя остальные настройки.
  if [ "$(uname -s)" != "Linux" ]; then
    say_err "Зеркала Docker настраиваются только в Linux."
    return 1
  fi
  local file=/etc/docker/daemon.json
  if command -v python3 >/dev/null 2>&1; then
    run_root python3 - "$file" <<'PY'
import json
import os
import shutil
import sys

path = sys.argv[1]
data = {}
if os.path.exists(path) and os.path.getsize(path) > 0:
    shutil.copy2(path, path + ".bak-floc")
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise SystemExit("daemon.json: ожидался JSON-объект")
mirrors = data.get("registry-mirrors") or []
for url in ("https://mirror.gcr.io", "https://docker.m.daocloud.io"):
    if url not in mirrors:
        mirrors.append(url)
data["registry-mirrors"] = mirrors
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path, "w", encoding="utf-8") as handle:
    json.dump(data, handle, ensure_ascii=False, indent=2)
    handle.write("\n")
PY
  elif [ ! -s "$file" ]; then
    run_root mkdir -p /etc/docker
    run_root sh -c 'printf "%s\n" "{\"registry-mirrors\": [\"https://mirror.gcr.io\", \"https://docker.m.daocloud.io\"]}" > /etc/docker/daemon.json'
  else
    say_err "Файл $file уже есть, а python3 нет: добавьте зеркала вручную."
    return 1
  fi
  if command -v systemctl >/dev/null 2>&1; then
    say_err "Перезапускаю Docker, чтобы применить зеркала…"
    run_root systemctl restart docker
  else
    say_err "Перезапустите Docker, чтобы применить зеркала."
  fi
}

install_compose_plugin() {
  local version="${1:-}" arch url tmp dest
  if [ "$(uname -s)" != "Linux" ]; then
    say_err "Автоустановка плагина Compose есть только в Linux: https://docs.docker.com/compose/install/"
    return 1
  fi
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch=x86_64 ;;
    aarch64|arm64) arch=aarch64 ;;
    armv7l|armv7) arch=armv7 ;;
    *)
      say_err "Архитектура ${arch} не поддерживается; поставьте Compose вручную."
      return 1
      ;;
  esac
  if [ -n "$version" ]; then
    url="https://github.com/docker/compose/releases/download/v${version}/docker-compose-linux-${arch}"
  else
    url="https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${arch}"
  fi
  tmp="$(mktemp)"
  say_err "Скачиваю Docker Compose ${version:-latest}…"
  if ! curl -fsSL "$url" -o "$tmp"; then
    rm -f "$tmp"
    say_err "Не удалось скачать Docker Compose."
    return 1
  fi
  if [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null 2>&1; then
    dest=/usr/local/lib/docker/cli-plugins
    run_root mkdir -p "$dest"
    run_root install -m 0755 "$tmp" "$dest/docker-compose" || {
      rm -f "$tmp"
      return 1
    }
  else
    dest="$HOME/.docker/cli-plugins"
    mkdir -p "$dest"
    install -m 0755 "$tmp" "$dest/docker-compose" || {
      rm -f "$tmp"
      return 1
    }
  fi
  rm -f "$tmp"
}

if ! ensure_tool curl "нужен для скачивания релиза"; then
  say_err "Нужен curl: https://curl.se/download.html"
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
  ensure_tool python3 "нужен для генерации паролей и разбора ответа GitHub" || true
fi
if ! command -v python3 >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
  say_err "Нужен python3 или openssl для генерации паролей."
  exit 1
fi

DOCKER_LATEST="$(latest_github_version moby/moby docker-v || true)"
if ! command -v docker >/dev/null 2>&1; then
  if want_install "Docker не найден. Установить последнюю версию Docker Engine${DOCKER_LATEST:+ (${DOCKER_LATEST})} и Compose? [Y/n]: " "y"; then
    install_docker_engine || true
  fi
fi
if ! command -v docker >/dev/null 2>&1; then
  say_err "Нужен Docker: https://docs.docker.com/engine/install/"
  exit 1
fi
DOCKER_CURRENT="$(docker --version 2>/dev/null | sed -E 's/.*[Vv]ersion[[:space:]]+([0-9][^ ,]*).*/\1/' | head -1)"
if [ -n "$DOCKER_LATEST" ] && [ -n "$DOCKER_CURRENT" ] && version_lt "$DOCKER_CURRENT" "$DOCKER_LATEST"; then
  say_err "Docker установлен: ${DOCKER_CURRENT}, доступна версия ${DOCKER_LATEST}."
  if want_install "Обновить Docker Engine до ${DOCKER_LATEST}? [y/N]: " "n"; then
    install_docker_engine || true
  fi
fi

COMPOSE_LATEST="$(latest_github_version docker/compose v || true)"
if ! docker compose version >/dev/null 2>&1; then
  if want_install "Docker Compose v2 не найден. Установить последнюю версию плагина${COMPOSE_LATEST:+ (${COMPOSE_LATEST})}? [Y/n]: " "y"; then
    install_compose_plugin "$COMPOSE_LATEST" || true
  fi
fi
if ! docker compose version >/dev/null 2>&1; then
  say_err "Нужен Docker Compose v2 (команда 'docker compose')."
  exit 1
fi
COMPOSE_CURRENT="$(docker compose version --short 2>/dev/null | tr -d 'v' | head -1)"
if [ -n "$COMPOSE_LATEST" ] && [ -n "$COMPOSE_CURRENT" ] && version_lt "$COMPOSE_CURRENT" "$COMPOSE_LATEST"; then
  say_err "Docker Compose установлен: ${COMPOSE_CURRENT}, доступна версия ${COMPOSE_LATEST}."
  if want_install "Обновить Docker Compose до ${COMPOSE_LATEST}? [y/N]: " "n"; then
    install_compose_plugin "$COMPOSE_LATEST" || true
  fi
fi

# --- Параметры установки (значения по умолчанию можно задать переменными FLOC_*) ---
INSTALL_DIR="${FLOC_DIR:-$HOME/floc}"
PORT="${FLOC_PORT:-8080}"
BIND_ADDRESS="${FLOC_BIND_ADDRESS:-127.0.0.1}"
PUBLIC_ORIGIN="${FLOC_ORIGIN:-}"
CADDY_MODE=""
case "${FLOC_CADDY:-}" in
  1|yes|true|y|Y|да|д) CADDY_MODE=new ;;
  0|no|false|n|N|нет) CADDY_MODE=none ;;
  host) CADDY_MODE=host ;;
  docker) CADDY_MODE=docker ;;
  '') CADDY_MODE="" ;;
  *)
    echo "FLOC_CADDY должен быть yes/no/host/docker." >&2
    exit 1
    ;;
esac
CADDY_PORT="${FLOC_CADDY_PORT:-80}"
CADDY_HOST_PATH="${FLOC_CADDYFILE:-}"
CADDY_CONTAINER="${FLOC_CADDY_CONTAINER:-}"
CADDY_CONTAINER_FILE=""
CADDY_UPSTREAM_HOST="127.0.0.1"

REGISTRATION="${FLOC_REGISTRATION:-}"
case "$REGISTRATION" in
  open|yes|y|true) REGISTRATION="true" ;;
  closed|no|n|false) REGISTRATION="false" ;;
  '') REGISTRATION="" ;;
  *)
    echo "FLOC_REGISTRATION должен быть true/false (или open/closed)." >&2
    exit 1
    ;;
esac
ADMIN_LOGIN="${FLOC_ADMIN_LOGIN:-${FLOC_ADMIN_USERNAME:-${FLOC_ADMIN_EMAIL:-}}}"
ADMIN_EMAIL="${FLOC_ADMIN_EMAIL:-}"
ADMIN_PASSWORD="${FLOC_ADMIN_PASSWORD:-}"

MIRRORS="${FLOC_DOCKER_MIRRORS:-}"
if [ -z "$MIRRORS" ]; then
  if interactive; then MIRRORS=yes; else MIRRORS=no; fi
fi
case "$MIRRORS" in
  1|yes|true|y|Y|да|д) MIRRORS=yes ;;
  *) MIRRORS=no ;;
esac

valid_port() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

docker_caddy_containers() {
  # Имена и образы запущенных контейнеров, похожих на Caddy / reverse proxy.
  docker ps --format '{{.Names}}	{{.Image}}' 2>/dev/null |
    awk -F'\t' 'tolower($1 " " $2) ~ /caddy|reverse[-_]?proxy/ {print $1 "\t" $2}'
}

host_caddy_detected() {
  command -v caddy >/dev/null 2>&1 ||
    [ -f /etc/caddy/Caddyfile ] ||
    { command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^caddy'; }
}

detect_docker_caddy() {
  # detect_docker_caddy <имя контейнера>: находит Caddyfile и режим сети.
  local ctr="$1" mounts src dst base
  CADDY_UPSTREAM_HOST="host.docker.internal"
  CADDY_CONTAINER_FILE="/etc/caddy/Caddyfile"
  CADDY_HOST_PATH=""
  CADDY_NETWORK_MODE="$(docker inspect --format '{{.HostConfig.NetworkMode}}' "$ctr" 2>/dev/null || true)"
  if [ "$CADDY_NETWORK_MODE" = "host" ]; then
    CADDY_UPSTREAM_HOST="127.0.0.1"
  fi
  mounts="$(docker inspect --format '{{range .Mounts}}{{.Source}}|{{.Destination}}{{"\n"}}{{end}}' "$ctr" 2>/dev/null || true)"
  while IFS='|' read -r src dst; do
    [ -n "$src" ] && [ -n "$dst" ] || continue
    base="$(basename "$dst")"
    if [ "$base" = "Caddyfile" ] || [ "${base##*.}" = "caddy" ]; then
      CADDY_CONTAINER_FILE="$dst"
      CADDY_HOST_PATH="$src"
      break
    fi
    if [ "${dst%/}" = "/etc/caddy" ]; then
      CADDY_CONTAINER_FILE="${dst%/}/Caddyfile"
      if [ -f "${src%/}/Caddyfile" ]; then
        CADDY_HOST_PATH="${src%/}/Caddyfile"
      fi
    fi
  done <<< "$mounts"
}

caddy_add_block() {
  # caddy_add_block <исходный Caddyfile> <результат> <адрес сайта> <upstream>
  # Добавляет блок FLOC в конец или заменяет ранее добавленный блок.
  python3 - "$1" "$2" "$3" "$4" <<'PY'
import re
import sys

src, dst, site, upstream = sys.argv[1:5]
start = "# >>> FLOC (managed by installer) >>>"
end = "# <<< FLOC (managed by installer) <<<"
block = "%s\n%s {\n\treverse_proxy %s\n}\n%s" % (start, site, upstream, end)
with open(src, encoding="utf-8") as handle:
    text = handle.read()
pattern = re.compile(r"# >>> FLOC \(managed by installer\) >>>.*?# <<< FLOC \(managed by installer\) <<<\n?", re.S)
if pattern.search(text):
    text = pattern.sub(block + "\n", text)
else:
    if text and not text.endswith("\n"):
        text += "\n"
    if text.strip():
        text += "\n"
    text += block + "\n"
with open(dst, "w", encoding="utf-8") as handle:
    handle.write(text)
PY
}

apply_host_caddy() {
  # Правка существующего Caddyfile на хосте и перезагрузка системного Caddy.
  local file="$CADDY_HOST_PATH" site="$1" upstream="$2" tmp
  ensure_tool python3 "нужен для правки Caddyfile" || {
    say_err "Без python3 не могу изменить ${file}."
    return 1
  }
  tmp="$(mktemp)"
  if [ -r "$file" ]; then
    cp "$file" "$tmp"
  else
    run_root cp "$file" "$tmp" || { rm -f "$tmp"; return 1; }
  fi
  caddy_add_block "$tmp" "$tmp.new" "$site" "$upstream" || { rm -f "$tmp" "$tmp.new"; return 1; }
  if command -v caddy >/dev/null 2>&1; then
    if ! caddy validate --config "$tmp.new" --adapter caddyfile >/dev/null 2>&1; then
      say_err "Caddy не принял новый Caddyfile. Проверьте его: caddy validate --config ${file} --adapter caddyfile"
      rm -f "$tmp" "$tmp.new"
      return 1
    fi
  fi
  run_root cp "$file" "$file.bak-floc" 2>/dev/null || true
  if ! run_root cp "$tmp.new" "$file"; then
    say_err "Не удалось записать ${file}. Нужны права root."
    rm -f "$tmp" "$tmp.new"
    return 1
  fi
  rm -f "$tmp" "$tmp.new"
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet caddy 2>/dev/null; then
    if run_root systemctl reload caddy; then
      return 0
    fi
  elif command -v caddy >/dev/null 2>&1; then
    if run_root caddy reload --config "$file" --adapter caddyfile; then
      return 0
    fi
  fi
  say_err "Не удалось перезагрузить Caddy. Перезагрузите его вручную после проверки ${file} (бэкап: ${file}.bak-floc)."
  return 1
}

apply_docker_caddy() {
  # Правка Caddyfile существующего контейнера Caddy и перезагрузка без рестарта.
  local ctr="$CADDY_CONTAINER" ctr_file="$CADDY_CONTAINER_FILE" site="$1" upstream="$2" tmp
  ensure_tool python3 "нужен для правки Caddyfile" || {
    say_err "Без python3 не могу изменить Caddyfile."
    return 1
  }
  tmp="$(mktemp)"
  if [ -n "$CADDY_HOST_PATH" ]; then
    if [ -r "$CADDY_HOST_PATH" ]; then
      cp "$CADDY_HOST_PATH" "$tmp"
    else
      run_root cp "$CADDY_HOST_PATH" "$tmp" || { rm -f "$tmp"; return 1; }
    fi
  else
    docker cp "${ctr}:${ctr_file}" "$tmp" || {
      say_err "Не удалось прочитать ${ctr}:${ctr_file}."
      rm -f "$tmp"
      return 1
    }
  fi
  caddy_add_block "$tmp" "$tmp.new" "$site" "$upstream" || { rm -f "$tmp" "$tmp.new"; return 1; }
  if [ -n "$CADDY_HOST_PATH" ]; then
    run_root cp "$CADDY_HOST_PATH" "$CADDY_HOST_PATH.bak-floc" 2>/dev/null || true
    if ! run_root cp "$tmp.new" "$CADDY_HOST_PATH"; then
      say_err "Не удалось записать ${CADDY_HOST_PATH}. Нужны права root."
      rm -f "$tmp" "$tmp.new"
      return 1
    fi
  else
    docker exec "$ctr" cp "$ctr_file" "${ctr_file}.bak-floc" >/dev/null 2>&1 || true
    if ! docker cp "$tmp.new" "${ctr}:${ctr_file}"; then
      say_err "Не удалось записать ${ctr}:${ctr_file}."
      rm -f "$tmp" "$tmp.new"
      return 1
    fi
  fi
  rm -f "$tmp" "$tmp.new"
  if docker exec "$ctr" caddy reload --config "$ctr_file" --adapter caddyfile; then
    return 0
  fi
  say_err "Caddy в контейнере ${ctr} не перезагрузился. Проверьте конфиг (бэкап рядом: ${ctr_file}.bak-floc)."
  return 1
}

configure_caddy_menu() {
  local choice ctrs ctr image i n detected answer path
  while true; do
    echo
    echo "Caddy / reverse proxy:"
    case "$CADDY_MODE" in
      none|'') echo "  сейчас: не использовать (FLOC слушает ${BIND_ADDRESS}:${PORT})" ;;
      new) echo "  сейчас: новый Caddy в Docker, домен ${PUBLIC_ORIGIN:-не задан}, порт ${CADDY_PORT}, FLOC на ${BIND_ADDRESS}:${PORT}" ;;
      host) echo "  сейчас: Caddy на хосте, файл ${CADDY_HOST_PATH:-не задан}, домен ${PUBLIC_ORIGIN:-не задан}, FLOC на ${BIND_ADDRESS}:${PORT}" ;;
      docker) echo "  сейчас: Caddy в Docker (${CADDY_CONTAINER}), домен ${PUBLIC_ORIGIN:-не задан}, FLOC на ${BIND_ADDRESS}:${PORT}" ;;
    esac
    if host_caddy_detected; then
      echo "  обнаружен Caddy на хосте: да"
    fi
    ctrs="$(docker_caddy_containers || true)"
    if [ -n "$ctrs" ]; then
      echo "  обнаружены контейнеры Caddy / reverse proxy:"
      printf '%s\n' "$ctrs" | sed 's/^/    /'
    fi
    echo " 1) Не использовать Caddy"
    echo " 2) Установить новый Caddy в Docker"
    echo " 3) Уже установлен на хосте (системная служба)"
    echo " 4) Уже установлен в Docker (существующий контейнер)"
    echo " 0) Назад"
    choice="$(ask "Выберите вариант [1]: " "1")"
    case "$choice" in
      0) return 0 ;;
      1)
        CADDY_MODE=none
        ;;
      2)
        CADDY_MODE=new
        answer="$(ask "Публичный адрес сайта, например http://floc.example.com или https://floc.example.com [${PUBLIC_ORIGIN:-http://localhost:${PORT}}]: " "${PUBLIC_ORIGIN:-http://localhost:${PORT}}")"
        PUBLIC_ORIGIN="$answer"
        answer="$(ask "Порт Caddy (HTTP) [${CADDY_PORT:-80}]: " "${CADDY_PORT:-80}")"
        if ! valid_port "$answer"; then
          say_err "Порт должен быть числом от 1 до 65535."
          continue
        fi
        CADDY_PORT="$answer"
        BIND_ADDRESS="127.0.0.1"
        ;;
      3)
        if ! host_caddy_detected; then
          answer="$(ask "Caddy на хосте не найден. Всё равно использовать его? [y/N]: " "n")"
          case "$answer" in y|Y|yes|да|д) ;; *) continue ;; esac
        fi
        detected="$CADDY_HOST_PATH"
        if [ -z "$detected" ]; then
          for path in /etc/caddy/Caddyfile /opt/caddy/Caddyfile; do
            if [ -f "$path" ]; then
              detected="$path"
              break
            fi
          done
        fi
        answer="$(ask "Путь к Caddyfile на хосте [${detected:-/etc/caddy/Caddyfile}]: " "${detected:-/etc/caddy/Caddyfile}")"
        if [ ! -f "$answer" ]; then
          say_err "Файл ${answer} не найден."
          continue
        fi
        CADDY_HOST_PATH="$answer"
        answer="$(ask "Публичный адрес сайта, например http://floc.example.com или https://floc.example.com [${PUBLIC_ORIGIN:-http://localhost:${PORT}}]: " "${PUBLIC_ORIGIN:-http://localhost:${PORT}}")"
        PUBLIC_ORIGIN="$answer"
        CADDY_MODE=host
        BIND_ADDRESS="127.0.0.1"
        ;;
      4)
        ctrs="$(docker_caddy_containers || true)"
        if [ -z "$ctrs" ]; then
          answer="$(ask "Контейнер Caddy не найден. Указать имя контейнера вручную? (пусто — назад): " "")"
          [ -n "$answer" ] || continue
          ctr="$answer"
        else
          n=0
          while IFS='	' read -r ctr image; do
            [ -n "$ctr" ] || continue
            n=$((n + 1))
            i="$n"
            echo " ${i}) ${ctr} (${image})"
          done <<< "$ctrs"
          i="$(ask "Номер контейнера [1]: " "1")"
          ctr=""
          n=0
          while IFS='	' read -r name; do
            [ -n "$name" ] || continue
            n=$((n + 1))
            if [ "$n" = "$i" ]; then
              ctr="$name"
              break
            fi
          done < <(printf '%s\n' "$ctrs" | cut -f1)
          if [ -z "$ctr" ]; then
            say_err "Нет контейнера с номером ${i}."
            continue
          fi
        fi
        if ! docker inspect "$ctr" >/dev/null 2>&1; then
          say_err "Контейнер ${ctr} не найден."
          continue
        fi
        CADDY_CONTAINER="$ctr"
        detect_docker_caddy "$ctr"
        echo "  Контейнер ${ctr}: Caddyfile ${CADDY_CONTAINER_FILE}${CADDY_HOST_PATH:+ (на хосте: ${CADDY_HOST_PATH})}"
        if [ "$CADDY_NETWORK_MODE" != "host" ]; then
          answer="$(ask "Адрес FLOC, доступный из контейнера Caddy [${CADDY_UPSTREAM_HOST}:${PORT}]: " "${CADDY_UPSTREAM_HOST}")"
          CADDY_UPSTREAM_HOST="${answer%:*}"
          answer="$(ask "Адрес хоста, на котором слушает FLOC (BIND_ADDRESS) [172.17.0.1]: " "172.17.0.1")"
          BIND_ADDRESS="$answer"
        else
          BIND_ADDRESS="127.0.0.1"
        fi
        answer="$(ask "Публичный адрес сайта, например http://floc.example.com или https://floc.example.com [${PUBLIC_ORIGIN:-http://localhost:${PORT}}]: " "${PUBLIC_ORIGIN:-http://localhost:${PORT}}")"
        PUBLIC_ORIGIN="$answer"
        CADDY_MODE=docker
        ;;
      *)
        say_err "Нет такого пункта."
        ;;
    esac
    return 0
  done
}

show_menu() {
  echo
  echo "=== Установка FLOC: параметры ==="
  echo " 1) Каталог установки: ${INSTALL_DIR}"
  echo " 2) Адрес и порт FLOC: ${BIND_ADDRESS}:${PORT}"
  echo " 3) Публичный адрес сайта: ${PUBLIC_ORIGIN:-не задан}"
  case "$CADDY_MODE" in
    none|'') echo " 4) Caddy: не использовать" ;;
    new) echo " 4) Caddy: новый в Docker, порт ${CADDY_PORT}" ;;
    host) echo " 4) Caddy: на хосте, ${CADDY_HOST_PATH}" ;;
    docker) echo " 4) Caddy: существующий контейнер ${CADDY_CONTAINER}" ;;
  esac
  if [ "$REGISTRATION" = "true" ]; then
    echo " 5) Регистрация: открыта"
  else
    echo " 5) Регистрация: закрыта"
  fi
  if [ "$REGISTRATION" = "true" ]; then
    echo " 6) Администратор: не нужен (первый зарегистрированный)"
  else
    echo " 6) Администратор: ${ADMIN_LOGIN:-не задан}${ADMIN_PASSWORD:+ (пароль задан)}${ADMIN_PASSWORD:- (пароль при первом входе)}"
  fi
  if [ "$MIRRORS" = "yes" ]; then
    echo " 7) Зеркала Docker Registry: да"
  else
    echo " 7) Зеркала Docker Registry: нет"
  fi
  echo " 8) Начать установку"
  echo " 0) Выход"
}

if interactive; then
  if [ -z "$CADDY_MODE" ]; then
    if host_caddy_detected; then CADDY_MODE=host; else CADDY_MODE=none; fi
  fi
  if [ -z "$REGISTRATION" ]; then
    REGISTRATION="false"
  fi
  while true; do
    show_menu
    choice="$(ask "Пункт меню [8]: " "8")"
    case "$choice" in
      1)
        answer="$(ask "Каталог установки [${INSTALL_DIR}]: " "$INSTALL_DIR")"
        INSTALL_DIR="$answer"
        ;;
      2)
        answer="$(ask "Адрес привязки FLOC (BIND_ADDRESS) [${BIND_ADDRESS}]: " "$BIND_ADDRESS")"
        BIND_ADDRESS="$answer"
        answer="$(ask "Порт FLOC (FRONTEND_PORT) [${PORT}]: " "$PORT")"
        if valid_port "$answer"; then
          PORT="$answer"
        else
          say_err "Порт должен быть числом от 1 до 65535."
        fi
        ;;
      3)
        answer="$(ask "Публичный адрес сайта (например http://floc.example.com) [${PUBLIC_ORIGIN:-http://localhost:${PORT}}]: " "${PUBLIC_ORIGIN:-http://localhost:${PORT}}")"
        PUBLIC_ORIGIN="$answer"
        ;;
      4)
        configure_caddy_menu
        ;;
      5)
        answer="$(ask "Разрешить открытую регистрацию новых пользователей? [y/N]: " "n")"
        case "$answer" in y|Y|yes|YES|да|Да|д) REGISTRATION="true" ;; *) REGISTRATION="false" ;; esac
        ;;
      6)
        if [ "$REGISTRATION" = "true" ]; then
          echo "Регистрация открыта: администратор не нужен."
        else
          answer="$(ask "Логин администратора (латиница, цифры, . _ -; можно email) [${ADMIN_LOGIN}]: " "$ADMIN_LOGIN")"
          ADMIN_LOGIN="$answer"
          if [ -n "$ADMIN_LOGIN" ] && ! printf '%s' "$ADMIN_LOGIN" | grep -Eq '^[A-Za-z0-9._@-]+$'; then
            say_err "Логин может содержать только латиницу, цифры и символы . _ - @."
            ADMIN_LOGIN=""
          fi
          answer="$(ask_secret "Пароль администратора (минимум 8 символов; пусто — задать при первом входе): ")"
          if [ -n "$answer" ]; then
            if [ "${#answer}" -lt 8 ]; then
              say_err "Пароль должен быть не короче 8 символов."
            else
              ADMIN_PASSWORD="$answer"
            fi
          fi
        fi
        ;;
      7)
        if [ "$MIRRORS" = "yes" ]; then MIRRORS=no; else MIRRORS=yes; fi
        ;;
      8|'')
        break
        ;;
      0)
        echo "Установка отменена."
        exit 0
        ;;
      *)
        say_err "Нет такого пункта."
        ;;
    esac
  done
else
  # Без терминала: установка без вопросов, значения из переменных или по умолчанию.
  CADDY_MODE="${CADDY_MODE:-none}"
  REGISTRATION="${REGISTRATION:-false}"
fi

if [ -z "$PUBLIC_ORIGIN" ]; then
  PUBLIC_ORIGIN="http://localhost:${PORT}"
fi
case "$PUBLIC_ORIGIN" in
  http://*|https://*) ;;
  *)
    say_err "Публичный адрес сайта должен начинаться с http:// или https://"
    exit 1
    ;;
esac
if [ "$REGISTRATION" = "false" ] && [ -z "$ADMIN_LOGIN" ]; then
  say_err "Нужен логин администратора."
  exit 1
fi
if [ -n "$ADMIN_PASSWORD" ] && [ "${#ADMIN_PASSWORD}" -lt 8 ]; then
  say_err "Пароль администратора должен быть не короче 8 символов (или пустым)."
  exit 1
fi
if ! valid_port "$PORT"; then
  say_err "Порт FLOC должен быть числом от 1 до 65535."
  exit 1
fi

SITE_ADDRESS=""
if [ "$CADDY_MODE" != "none" ]; then
  case "$PUBLIC_ORIGIN" in
    https://*)
      SITE_ADDRESS="$(printf '%s' "$PUBLIC_ORIGIN" | sed -E 's#^https://##; s#/.*$##')"
      ;;
    http://*)
      SITE_ADDRESS="$(printf '%s' "$PUBLIC_ORIGIN" | sed -E 's#/$##')"
      ;;
  esac
  if [ -z "$SITE_ADDRESS" ]; then
    say_err "Не удалось получить адрес сайта из PUBLIC_ORIGIN."
    exit 1
  fi
  if [ "$CADDY_MODE" = "new" ] && [ "$PUBLIC_ORIGIN" = "http://localhost:${PORT}" ]; then
    say_err "Для Caddy укажите домен в публичном адресе сайта (пункт меню 3), а не localhost."
    exit 1
  fi
  if [ "$CADDY_MODE" = "new" ] && [ "$CADDY_PORT" != "80" ]; then
    case "$PUBLIC_ORIGIN" in
      http://*)
        REST="${PUBLIC_ORIGIN#http://}"
        case "${REST%%/*}" in
          *:*) ;;
          *) PUBLIC_ORIGIN="http://${REST%%/*}:${CADDY_PORT}"; SITE_ADDRESS="$PUBLIC_ORIGIN" ;;
        esac
        ;;
    esac
  fi
fi

if [ "$MIRRORS" = "yes" ]; then
  say_err "Настраиваю зеркала Docker Registry в /etc/docker/daemon.json…"
  configure_docker_mirrors || say_err "Зеркала не настроены — продолжим с текущими настройками Docker."
fi

if [ "$VERSION" = "latest" ]; then
  # В репозитории лежат и релизы модулей (`kb-v0.7.0`, `mcp-v0.4.0`): берём
  # самый свежий релиз платформы, а не последний релиз репозитория.
  URL="https://api.github.com/repos/${REPOSITORY}/releases?per_page=30"
  RELEASE_JSON="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$URL")" || {
    echo "Не удалось получить релизы GitHub (${REPOSITORY})." >&2
    exit 1
  }
  RELEASE_FIELDS="$(printf '%s' "$RELEASE_JSON" | python3 -c 'import json,re,sys
releases = json.load(sys.stdin)
pattern = re.compile(r"^[vV]?\d+(?:\.\d+)*$")
release = next((item for item in releases
                if not item.get("draft")
                and pattern.match(str(item.get("tag_name", "")))), None)
if release is None:
    sys.exit(1)
print(release["tarball_url"])
print(release["tag_name"])')" || {
    echo "Не найден релиз платформы (${REPOSITORY})." >&2
    exit 1
  }
  TARBALL="$(printf '%s\n' "$RELEASE_FIELDS" | sed -n '1p')"
  LABEL="$(printf '%s\n' "$RELEASE_FIELDS" | sed -n '2p')"
else
  LABEL="$VERSION"
  case "$LABEL" in v*) ;; *) LABEL="v${LABEL}" ;; esac
  TARBALL="https://github.com/${REPOSITORY}/archive/refs/tags/${LABEL}.tar.gz"
fi

if [ -e "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
  echo "Каталог $INSTALL_DIR уже не пуст. Для обновления используйте:" >&2
  echo "  curl -fsSL https://raw.githubusercontent.com/${REPOSITORY}/main/scripts/update.sh | bash" >&2
  exit 1
fi

echo "Установка FLOC ${LABEL} в ${INSTALL_DIR}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Скачиваю FLOC ${LABEL}…"
curl -fsSL "$TARBALL" | tar -xz -C "$TMP" --strip-components=1
mkdir -p "$INSTALL_DIR"
cp -a "$TMP/." "$INSTALL_DIR/"
cd "$INSTALL_DIR"
mkdir -p modules
if [ "$(id -u)" = "0" ]; then
  chown -R 10001:10001 modules 2>/dev/null || true
else
  chmod 0777 modules 2>/dev/null || true
fi

POSTGRES_PASSWORD="${FLOC_POSTGRES_PASSWORD:-$(random_secret)}"
REDIS_PASSWORD="${FLOC_REDIS_PASSWORD:-$(random_secret)}"
S3_ACCESS_KEY="${FLOC_S3_ACCESS_KEY:-$(random_secret)}"
S3_SECRET_KEY="${FLOC_S3_SECRET_KEY:-$(random_secret)}"
UPDATE_TOKEN="${FLOC_UPDATE_TOKEN:-$(random_secret)}"

CADDY_ENABLED="false"
if [ "$CADDY_MODE" = "new" ]; then
  CADDY_ENABLED="true"
fi

umask 077
cat > .env.production <<EOF
POSTGRES_DB=bpmn
POSTGRES_USER=bpmn
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
REDIS_PASSWORD=${REDIS_PASSWORD}
S3_ACCESS_KEY=${S3_ACCESS_KEY}
S3_SECRET_KEY=${S3_SECRET_KEY}
S3_BUCKET=bpmn-studio
UPDATE_TOKEN=${UPDATE_TOKEN}
PUBLIC_ORIGIN=${PUBLIC_ORIGIN}
REGISTRATION_ENABLED=${REGISTRATION}
BIND_ADDRESS=${BIND_ADDRESS}
FRONTEND_PORT=${PORT}
CADDY_ENABLED=${CADDY_ENABLED}
CADDY_HTTP_PORT=${CADDY_PORT}
CADDY_MODE=${CADDY_MODE}
EOF
umask 022

if [ "$CADDY_MODE" = "new" ]; then
  cat > Caddyfile <<EOF
{
	http_port ${CADDY_PORT}
	https_port 443
}

${SITE_ADDRESS} {
	reverse_proxy 127.0.0.1:${PORT}
}
EOF
fi

COMPOSE=(docker compose --env-file .env.production -f docker-compose.production.yml)
if [ "$CADDY_ENABLED" = "true" ]; then
  COMPOSE+=(-f docker-compose.caddy.yml)
fi

echo "Собираю и запускаю production-контейнеры…"
"${COMPOSE[@]}" up -d --build

if [ "$REGISTRATION" = "false" ]; then
  echo "Создаю администратора…"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if "${COMPOSE[@]}" \
      exec -T -e FLOC_ADMIN_LOGIN="$ADMIN_LOGIN" \
      -e FLOC_ADMIN_EMAIL="$ADMIN_EMAIL" \
      -e FLOC_ADMIN_PASSWORD="$ADMIN_PASSWORD" backend \
      python -m app.bootstrap_admin; then
      break
    fi
    sleep 3
  done
fi

CADDY_RESULT="ok"
case "$CADDY_MODE" in
  host)
    echo "Добавляю FLOC в существующий Caddy на хосте (${CADDY_HOST_PATH})…"
    if ! apply_host_caddy "$SITE_ADDRESS" "127.0.0.1:${PORT}"; then
      CADDY_RESULT="failed"
    fi
    ;;
  docker)
    echo "Добавляю FLOC в существующий контейнер Caddy (${CADDY_CONTAINER})…"
    if ! apply_docker_caddy "$SITE_ADDRESS" "${CADDY_UPSTREAM_HOST}:${PORT}"; then
      CADDY_RESULT="failed"
    fi
    ;;
esac

echo
echo "Готово. Сайт: ${PUBLIC_ORIGIN}"
case "$CADDY_MODE" in
  new)
    echo "Caddy опубликует сайт на порту ${CADDY_PORT}; FLOC слушает ${BIND_ADDRESS}:${PORT}."
    ;;
  host)
    if [ "$CADDY_RESULT" = "ok" ]; then
      echo "FLOC добавлен в ${CADDY_HOST_PATH}, Caddy перезагружен. FLOC слушает ${BIND_ADDRESS}:${PORT}."
    else
      echo "FLOC слушает ${BIND_ADDRESS}:${PORT}. Не удалось обновить Caddy — проверьте ${CADDY_HOST_PATH}."
    fi
    ;;
  docker)
    if [ "$CADDY_RESULT" = "ok" ]; then
      echo "FLOC добавлен в Caddyfile контейнера ${CADDY_CONTAINER}, Caddy перезагружен. FLOC слушает ${BIND_ADDRESS}:${PORT}."
    else
      echo "FLOC слушает ${BIND_ADDRESS}:${PORT}. Не удалось обновить Caddy в контейнере ${CADDY_CONTAINER} — проверьте ${CADDY_CONTAINER_FILE}."
    fi
    ;;
  *)
    echo "Сервис слушает ${BIND_ADDRESS}:${PORT}; наружу публикуйте через reverse proxy с TLS."
    ;;
esac
echo "Каталог установки: ${INSTALL_DIR}"
if [ "$REGISTRATION" = "true" ]; then
  echo "Регистрация открыта: первый зарегистрированный пользователь станет администратором."
else
  echo "Регистрация закрыта. Вход: ${ADMIN_LOGIN}"
  if [ -z "$ADMIN_PASSWORD" ]; then
    echo "Пароль не задан: при первом входе с пустым паролем система попросит его установить."
  fi
fi
echo "Обновление: curl -fsSL https://raw.githubusercontent.com/${REPOSITORY}/main/scripts/update.sh | bash"
