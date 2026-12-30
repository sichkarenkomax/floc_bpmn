"""Настройки приложения: читаются из окружения и .env, валидируются pydantic-settings."""

from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Единая точка конфигурации. Значения по умолчанию — для локального docker compose."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "bpmn-studio"
    app_version: str = "0.7.6"
    environment: Literal["local", "test", "staging", "production"] = "local"
    debug: bool = False
    api_prefix: str = "/api/v1"
    docs_enabled: bool = True
    #: Включённые прикладные модули через запятую (4.0.4); пусто — только ядро.
    modules_enabled: str = ""
    trust_proxy_headers: bool = False
    #: Доверенные сети прокси (3): заголовки X-Real-IP/X-Forwarded-For
    #: принимаются только от соседа из этих сетей. Публичные адреса сюда не
    #: входят, поэтому клиент не может подставить свой адрес и обойти лимит.
    trusted_proxy_cidrs: list[str] = Field(
        default_factory=lambda: [
            "127.0.0.0/8",
            "::1/128",
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
        ]
    )
    #: Только для тестов: разрешить локального анонимного администратора.
    #: В local/staging/production вход обязателен всегда.
    auth_allow_anonymous: bool = False
    #: Срок жизни серверной сессии (4.1).
    session_ttl_days: int = 30
    #: 4.7.1: контрольная точка после выхода участника.
    collab_checkpoint_delay_seconds: float = 5.0
    #: Не создавать авто-версии чаще, чем раз в N секунд (3 минуты).
    collab_checkpoint_min_interval_seconds: int = 180
    #: Если схему смотрят больше N уникальных участников, авто-версию не создаём.
    #: 0 — без ограничения.
    collab_checkpoint_max_participants: int = 2
    #: 4.7.2: глобальная политика хранения версий. Схема может переопределить
    #: срок и максимум через `PATCH /diagrams/{id}`.
    version_retention_days: int = 90
    version_retention_keep_all_hours: int = 24
    version_retention_hourly_days: int = 7
    version_retention_max_count: int = 500
    #: Фоновая чистка запускается дважды в сутки.
    version_cleanup_interval_hours: int = 12
    version_cleanup_startup_delay_seconds: int = 60
    #: Регистрация новых учётных записей (4.1). По умолчанию закрыта: первая
    #: учётная запись (администратор) создаётся всегда, остальные — только при
    #: REGISTRATION_ENABLED=true.
    registration_enabled: bool = False
    #: 6.6: проверка релизов GitHub и ссылка на обновление.
    update_check_enabled: bool = True
    update_repository: str = "sichkarenkomax/floc_bpmn"
    #: Обновление из интерфейса: внутренний адрес сервиса updater и его токен.
    #: Пусто — кнопка обновления недоступна (локальная разработка и тесты).
    update_updater_url: str | None = None
    update_updater_token: str = ""
    #: Резервные копии БД: каталог файлов (pg_dump).
    backup_dir: str = "/backups"
    #: Документация проекта для просмотра в интерфейсе (docs/*.md).
    docs_dir: str = "docs"
    #: Внешние модули: каталог на сервере (монтируется из ./modules) и каталог GitHub.
    modules_dir: str = "modules"
    modules_catalog_url: str = ""

    rate_limit_enabled: bool = True
    rate_limit_per_minute: int = 600
    rate_limit_write_per_minute: int = 120
    #: 3: общий счётчик лимитов в Redis; false — только память процесса.
    rate_limit_redis_enabled: bool = True
    request_timeout_seconds: float = 20.0
    max_request_body_bytes: int = 12 * 1024 * 1024
    #: JSON-файл настроек правил валидации (2.1.5); пусто — только встроенные.
    validation_rules_file: str | None = None

    database_url: str = "postgresql+asyncpg://bpmn:bpmn@localhost:5432/bpmn"
    database_pool_size: int = 5
    database_echo: bool = False

    redis_url: str = "redis://localhost:6379/0"
    redis_timeout_seconds: float = 1.0
    #: Поток событий ядра для модулей (4.0.3); consumer-группа общая.
    events_stream: str = "bpmn:studio:events"
    events_consumer_group: str = "modules"
    events_maxlen: int = 10_000

    s3_endpoint_url: str = "http://localhost:9000"
    s3_bucket: str = "bpmn-studio"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_region: str = "us-east-1"
    #: 4.8: вложения ограничены и по размеру, и по числу на схему.
    attachment_max_bytes: int = 10 * 1024 * 1024
    attachment_max_per_diagram: int = 100

    cors_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost", "http://localhost:5173"]
    )

    @field_validator("database_url")
    @classmethod
    def _require_async_driver(cls, value: str) -> str:
        if value.startswith("postgresql://"):
            msg = "нужен асинхронный драйвер: postgresql+asyncpg://..."
            raise ValueError(msg)
        return value


@lru_cache
def get_settings() -> Settings:
    """Настройки кешируются: читаем окружение один раз на процесс."""
    return Settings()
