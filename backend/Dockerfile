FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app

# Версия uv закреплена: uv.lock (revision 3) читают только достаточно свежие версии.
COPY --from=ghcr.io/astral-sh/uv:0.12.7 /uv /uvx /bin/

RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /app /app/modules /backups \
    && chown appuser:appuser /app /app/modules /backups

# pg_dump 16 нужен для резервных копий БД из интерфейса (сервер PostgreSQL 16).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
       -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" \
       > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-16 \
    && rm -rf /var/lib/apt/lists/*

COPY --chown=appuser:appuser pyproject.toml uv.lock ./

USER appuser
ENV UV_CACHE_DIR=/home/appuser/.cache/uv

RUN uv sync --frozen --no-dev

COPY --chown=appuser:appuser app ./app
# Миграции нужны в образе: контейнер сам приводит схему БД к актуальной версии.
COPY --chown=appuser:appuser alembic.ini ./
COPY --chown=appuser:appuser migrations ./migrations

EXPOSE 8000

CMD ["sh", "-c", "python -m app.migrate && exec uvicorn app.main:app --host 0.0.0.0 --port 8000"]
