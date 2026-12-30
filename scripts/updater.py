"""Сервис обновления FLOC для production-профиля.

Два режима:
  updater.py serve — HTTP-сервер на 8090 внутри контейнера `updater`;
  updater.py job   — одноразовый контейнер, который выполняет scripts/update.sh.

HTTP-сервер принимает только запросы с токеном UPDATE_TOKEN и доступен лишь
во внутренней сети Docker. Обновление идёт в отдельном контейнере, поэтому
пересоздание сервисов стека не прерывает саму установку.
"""

from __future__ import annotations

import contextlib
import hmac
import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

STATE_NAME = ".floc-update-state.json"
_TAG_RE = re.compile(r"^v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$")
_LOG_LIMIT = 6000
#: 4: не более 10 неудачных попыток с токеном в минуту на весь сервис.
_ATTEMPT_WINDOW = 60.0
_ATTEMPT_LIMIT = 10
_attempts_lock = threading.Lock()
_attempts: list[float] = []


def _allow_failed_attempt() -> bool:
    now = time.monotonic()
    with _attempts_lock:
        while _attempts and now - _attempts[0] > _ATTEMPT_WINDOW:
            _attempts.pop(0)
        if len(_attempts) >= _ATTEMPT_LIMIT:
            return False
        _attempts.append(now)
        return True


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _state_path(install_dir: Path) -> Path:
    return install_dir / STATE_NAME


def read_state(install_dir: Path) -> dict[str, Any]:
    path = _state_path(install_dir)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"state": "idle"}
    return data if isinstance(data, dict) else {"state": "idle"}


def write_state(install_dir: Path, payload: dict[str, Any]) -> None:
    path = _state_path(install_dir)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def _run(cmd: list[str], *, cwd: Path | None = None) -> str:
    result = subprocess.run(  # noqa: S603
        cmd, cwd=cwd, capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout).strip()[:500])
    return result.stdout.strip()


def _self_container_id() -> str:
    return os.environ.get("HOSTNAME") or _run(["hostname"])


def _host_install_dir() -> Path:
    container = _self_container_id()
    fmt = '{{index .Config.Labels "com.docker.compose.project.working_dir"}}'
    value = _run(["docker", "inspect", "--format", fmt, container])
    if not value:
        msg = "не удалось определить каталог установки из меток Docker"
        raise RuntimeError(msg)
    return Path(value)


def _self_image() -> str:
    container = _self_container_id()
    value = _run(["docker", "inspect", "--format", "{{.Config.Image}}", container])
    if not value:
        msg = "не удалось определить образ updater"
        raise RuntimeError(msg)
    return value


def _job_running() -> bool:
    result = subprocess.run(  # noqa: S603
        ["docker", "ps", "--filter", "name=floc-updater-job-", "--format", "{{.ID}}"],
        capture_output=True,
        text=True,
        check=False,
    )
    return bool(result.stdout.strip())


def restart_backend() -> None:
    """Перезапускает контейнер backend текущего compose-проекта."""
    container = _self_container_id()
    project = _run(
        [
            "docker",
            "inspect",
            "--format",
            '{{index .Config.Labels "com.docker.compose.project"}}',
            container,
        ]
    )
    if not project:
        msg = "не удалось определить проект Docker"
        raise RuntimeError(msg)
    ids = _run(
        [
            "docker",
            "ps",
            "-q",
            "--filter",
            f"label=com.docker.compose.project={project}",
            "--filter",
            "label=com.docker.compose.service=backend",
        ]
    ).split()
    if not ids:
        msg = "контейнер backend не найден"
        raise RuntimeError(msg)
    _run(["docker", "restart", *ids])


def start_job(
    version: str, install_dir: Path, host_install_dir: Path | None = None
) -> dict[str, Any]:
    if _job_running():
        msg = "обновление уже выполняется"
        raise RuntimeError(msg)
    image = _self_image()
    # Файл состояния лежит в каталоге установки: сервер читает его через
    # /install (тот же каталог хоста, смонтированный в контейнер updater),
    # а задание — через хостовый путь, смонтированный в контейнер задания.
    host_dir = str(host_install_dir or install_dir)
    name = f"floc-updater-job-{int(time.time())}"
    state: dict[str, Any] = {
        "state": "starting",
        "version": version,
        "started_at": _now(),
        "message": "запуск обновления",
        "progress": 0,
        "log": "",
    }
    write_state(install_dir, state)
    try:
        _run(
            [
                "docker",
                "run",
                "-d",
                "--rm",
                "--name",
                name,
                "-v",
                "/var/run/docker.sock:/var/run/docker.sock",
                "-v",
                f"{host_dir}:{host_dir}",
                "-w",
                host_dir,
                "-e",
                f"FLOC_JOB_ROOT={host_dir}",
                image,
                "python",
                "/app/updater.py",
                "job",
            ]
        )
    except RuntimeError as exc:
        write_state(
            install_dir,
            {
                **state,
                "state": "failed",
                "finished_at": _now(),
                "message": str(exc)[:500],
            },
        )
        raise
    return read_state(install_dir)


def run_job() -> int:
    root = Path(os.environ.get("FLOC_JOB_ROOT") or os.getcwd())
    # Версия записана сервером в файл состояния: команда docker run её не передаёт.
    version = str(read_state(root).get("version") or "")
    if not _TAG_RE.match(version):
        print("Некорректная версия в файле состояния", file=sys.stderr)
        return 1
    started = _now()
    state: dict[str, Any] = {
        "state": "running",
        "version": version,
        "started_at": started,
        "message": f"установка {version}",
        "progress": 5,
        "log": "",
    }
    write_state(root, state)
    script = root / "scripts" / "update.sh"
    try:
        script_text = script.read_text(encoding="utf-8")
    except OSError as exc:
        state.update(
            state="failed",
            finished_at=_now(),
            message=f"не найден scripts/update.sh: {exc}",
        )
        write_state(root, state)
        return 1
    env = os.environ.copy()
    env["FLOC_DIR"] = str(root)
    process = subprocess.Popen(  # noqa: S603
        ["bash", "-s", "--", version],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        cwd=root,
        env=env,
        text=True,
        bufsize=1,
    )
    assert process.stdin is not None and process.stdout is not None
    process.stdin.write(script_text)
    process.stdin.close()
    output_lines: list[str] = []
    for raw_line in process.stdout:
        line = raw_line.rstrip("\n")
        output_lines.append(line)
        lowered = line.lower()
        if "сохраняю текущий код" in lowered:
            state["progress"] = 15
            state["message"] = "резервная копия кода"
        elif "скачиваю floc" in lowered:
            state["progress"] = 30
            state["message"] = "скачивание релиза"
        elif "пересобираю" in lowered or "перезапускаю" in lowered:
            state["progress"] = 55
            state["message"] = "сборка и перезапуск контейнеров"
        elif "обновлено до" in lowered:
            state["progress"] = 95
            state["message"] = "завершение"
        state["log"] = "\n".join(output_lines)[-_LOG_LIMIT:]
        write_state(root, state)
    returncode = process.wait()
    output = "\n".join(output_lines).strip()
    ok = returncode == 0
    state.update(
        state="done" if ok else "failed",
        finished_at=_now(),
        message=f"обновлено до {version}" if ok else f"ошибка обновления (код {returncode})",
        log=output[-_LOG_LIMIT:],
    )
    if ok:
        state["progress"] = 100
    write_state(root, state)
    return 0 if ok else 1


class Handler(BaseHTTPRequestHandler):
    server_version = "floc-updater/1"

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def _send(self, code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        token = os.environ.get("UPDATE_TOKEN", "")
        provided = self.headers.get("X-Update-Token", "")
        # 4: сравнение за постоянное время; пустой токен не пускает никого.
        return bool(token) and hmac.compare_digest(token, provided)

    def _authorize(self) -> bool:
        """Проверяет токен и ограничивает частоту неудачных попыток подбора."""
        if self._authorized():
            return True
        if not _allow_failed_attempt():
            self._send(429, {"error": "too many attempts"})
            return False
        self._send(401, {"error": "unauthorized"})
        return False

    def _install_dir(self) -> Path:
        return Path(os.environ.get("INSTALL_DIR") or "/install")

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send(200, {"status": "ok"})
            return
        if self.path == "/status":
            if not self._authorize():
                return
            state = read_state(self._install_dir())
            if state.get("state") == "starting" and not _job_running():
                # Контейнер задания уже завершился, но не успел записать итог.
                state = {
                    **state,
                    "state": "failed",
                    "finished_at": _now(),
                    "message": "задание обновления не запустилось",
                }
            self._send(200, {"available": True, **state})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path not in {"/run", "/restart", "/clear"}:
            self._send(404, {"error": "not found"})
            return
        if not self._authorize():
            return
        if self.path == "/clear":
            # Итог failed/done показывается один раз; затем статус снова idle,
            # чтобы старый сбой не висел в разделе обновления.
            state = read_state(self._install_dir())
            if state.get("state") in {"starting", "running"} or _job_running():
                self._send(409, {"error": "обновление ещё выполняется"})
                return
            write_state(self._install_dir(), {"state": "idle"})
            self._send(200, {"ok": True})
            return
        if self.path == "/restart":
            if _job_running():
                self._send(409, {"error": "обновление уже выполняется"})
                return

            def _delayed_restart() -> None:
                time.sleep(1.0)
                with contextlib.suppress(RuntimeError):
                    restart_backend()

            threading.Thread(target=_delayed_restart, daemon=True).start()
            self._send(200, {"ok": True, "restarting": True})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        raw = self.rfile.read(min(length, 4096))
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            self._send(400, {"error": "bad json"})
            return
        version = str(payload.get("version") or "").strip()
        if not _TAG_RE.match(version):
            self._send(400, {"error": "bad version"})
            return
        if not version.startswith("v"):
            version = f"v{version}"
        try:
            state = start_job(version, self._install_dir(), _host_install_dir())
        except RuntimeError as exc:
            message = str(exc)
            code = 409 if "уже выполняется" in message else 500
            self._send(code, {"error": message})
            return
        except OSError as exc:
            self._send(500, {"error": f"не удалось записать состояние обновления: {exc}"})
            return
        self._send(200, {"available": True, **state})


def serve() -> int:
    port = int(os.environ.get("UPDATER_PORT", "8090"))
    # Слушаем только внутреннюю сеть Docker: порт не публикуется наружу, а
    # UPDATER_BIND позволяет сузить адрес ещё сильнее.
    bind = os.environ.get("UPDATER_BIND", "0.0.0.0")
    server = ThreadingHTTPServer((bind, port), Handler)
    server.serve_forever()
    return 0


def main() -> int:
    command = sys.argv[1] if len(sys.argv) > 1 else "serve"
    if command == "job":
        return run_job()
    if command == "serve":
        return serve()
    print(f"Неизвестная команда: {command}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
