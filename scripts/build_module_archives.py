"""Архивы модулей для каталога `modules/catalog.json`.

Собирает `modules/<id>/` в `modules/dist/<id>-<version>.tar.gz` с корнем
`<id>-<version>/`. Сборка повторяемая: одинаковые файлы дают одинаковый
sha256, поэтому контрольная сумма в каталоге не меняется от сборки к сборке.

    python scripts/build_module_archives.py
    python scripts/build_module_archives.py --check   # сверить с каталогом

`--check` завершается с кодом 1, если sha256 в каталоге не совпадает с
архивом: такой каталог сошлётся на неверный файл.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
_MODULES = _ROOT / "modules"
_CATALOG = _MODULES / "catalog.json"
#: Постоянное время файлов: одинаковый вход даёт одинаковый архив.
_MTIME = 1766966400


def _mode(path: Path) -> int:
    """Права по биту исполнения: umask машины не должен менять sha256."""
    return 0o755 if path.stat().st_mode & 0o111 else 0o644


def _module_dirs() -> list[Path]:
    return sorted(
        path.parent
        for path in _MODULES.glob("*/module.json")
        if path.parent.name not in {"installed", "dist"}
    )


def build_archive(module_dir: Path) -> tuple[Path, str, str]:
    """Собирает архив модуля. Возвращает путь, sha256 и номер версии."""
    manifest = json.loads((module_dir / "module.json").read_text(encoding="utf-8"))
    module_id = str(manifest["id"])
    version = str(manifest["version"])
    prefix = f"{module_id}-{version}"
    target = _MODULES / "dist" / f"{prefix}.tar.gz"
    target.parent.mkdir(parents=True, exist_ok=True)
    files = sorted(
        path
        for path in module_dir.rglob("*")
        if path.is_file() and "__pycache__" not in path.parts and path.suffix != ".pyc"
    )
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.GNU_FORMAT) as tar:
        for path in files:
            info = tar.gettarinfo(str(path), arcname=f"{prefix}/{path.relative_to(module_dir).as_posix()}")
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mtime = _MTIME
            info.mode = _mode(path)
            with path.open("rb") as handle:
                tar.addfile(info, handle)
    with target.open("wb") as out:
        with gzip.GzipFile(fileobj=out, mode="wb", mtime=_MTIME) as packed:
            packed.write(buffer.getvalue())
    data = target.read_bytes()
    return target, hashlib.sha256(data).hexdigest(), version


def _catalog_entries() -> dict[str, dict[str, object]]:
    try:
        payload = json.loads(_CATALOG.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    modules = payload.get("modules")
    if not isinstance(modules, list):
        return {}
    return {
        str(item["id"]): item
        for item in modules
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Архивы модулей для каталога")
    parser.add_argument("--check", action="store_true", help="сверить sha256 с каталогом")
    args = parser.parse_args()
    modules = _module_dirs()
    if not modules:
        print("нет модулей в modules/*/module.json", file=sys.stderr)
        return 1
    catalog = _catalog_entries()
    failed = False
    for module_dir in modules:
        path, digest, version = build_archive(module_dir)
        module_id = module_dir.name
        entry = catalog.get(module_id)
        print(f"{path.relative_to(_ROOT).as_posix()}  sha256={digest}")
        if args.check:
            if entry is None:
                print(f"  {module_id}: нет записи в modules/catalog.json", file=sys.stderr)
                failed = True
                continue
            expected = str(entry.get("sha256") or "")
            if expected != digest:
                print(
                    f"  {module_id}: sha256 в каталоге {expected or '—'}, "
                    f"в архиве {digest}; версия в каталоге {entry.get('version')}, "
                    f"в паспорте {version}",
                    file=sys.stderr,
                )
                failed = True
            else:
                print(f"  {module_id}: sha256 совпадает с каталогом")
    if args.check and failed:
        return 1
    if not args.check:
        print("\nОпубликуйте модуль отдельным тегом:")
        for module_dir in modules:
            manifest = json.loads((module_dir / "module.json").read_text(encoding="utf-8"))
            tag = f"{module_dir.name}-v{manifest['version']}"
            print(f"  git tag {tag} && git push origin {tag}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
