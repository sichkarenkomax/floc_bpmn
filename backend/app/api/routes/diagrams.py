"""Диаграммы: метаданные, BPMN XML, версии."""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, cast
from urllib.parse import quote

from app.api.deps import (
    editor_access,
    get_current_user,
    get_session,
    owner_access,
    viewer_access,
)
from app.bpmn import (
    BpmnDocument,
    BpmnError,
    create_empty_document,
    parse_and_validate_bpmn,
    serialize_bpmn,
)
from app.core.acl import (
    Principal,
    ensure_diagram_access,
    group_folder_roles,
    role_allows,
)
from app.core.audit import record_audit
from app.core.collab import collab_hub
from app.core.config import get_settings
from app.core.events import DIAGRAM_SAVED
from app.core.events import publish as publish_event
from app.core.notations import detect_notation, notation_by_name
from app.core.storage import attachment_storage
from app.core.version_diff import diff_versions
from app.db.models import (
    Attachment,
    Diagram,
    DiagramAcl,
    DiagramVersion,
    Folder,
    User,
)
from app.schemas.diagram import (
    BpmnSaved,
    DiagramBulkRequest,
    DiagramBulkResult,
    DiagramCreate,
    DiagramList,
    DiagramRead,
    DiagramUpdate,
    TransferOwnership,
    VersionCreate,
    VersionDiffRead,
    VersionElementChange,
    VersionRead,
    VersionUpdate,
)
from app.schemas.validation import Finding, RuleInfo, ValidationReport
from app.validation import (
    RuleCategory,
    ValidationEngine,
    build_engine,
    default_registry,
    load_rule_config,
)
from app.validation.report import build_validation_docx
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement
from starlette.concurrency import run_in_threadpool

router = APIRouter(prefix="/diagrams", tags=["diagrams"])

MAX_XML_BYTES = 5 * 1024 * 1024

#: Сколько дней схема лежит в корзине до окончательного удаления (1.8.4).
TRASH_RETENTION_DAYS = 30


def _etag(xml: str) -> str:
    return hashlib.sha256(xml.encode("utf-8")).hexdigest()[:32]


def _diagram_type(document: BpmnDocument) -> str:
    """Тип схемы для библиотеки: хореография или обычный процесс (1.8.1)."""
    return "choreography" if document.choreographies else "process"


_RULE_CATEGORIES = {"structure", "gateway", "event", "lane", "style"}
_REPORT_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _validated(xml: str) -> BpmnDocument:
    """XML должен быть валиден по XSD и разбираться в модель.

    Оба шага используют одно дерево `lxml`: большой документ не разбирается дважды.
    Модель возвращается, чтобы сохранение не разбирало XML ещё раз для валидации.
    """
    try:
        document, _ = parse_and_validate_bpmn(xml)
        return document
    except BpmnError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": type(exc).__name__, **exc.as_detail()},
        ) from exc


def _check_size(xml: str) -> None:
    if len(xml.encode("utf-8")) > MAX_XML_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="XML больше 5 МиБ"
        )


async def _read_limited_body(request: Request, limit: int) -> bytes:
    """Читает тело порциями и обрывает запрос при превышении лимита.

    `request.body()` сначала буферизует всё тело, поэтому для недоверенного XML
    нельзя проверять размер уже после него: запрос на гигабайты успел бы занять
    память. Content-Length проверяем сразу, а для chunked-запросов считаем
    фактически прочитанные байты.
    """
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > limit:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="XML больше 5 МиБ"
                )
        except ValueError:
            pass

    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="XML больше 5 МиБ"
            )
        body.extend(chunk)
    return bytes(body)


def _check_if_match(diagram: Diagram, if_match: str | None) -> None:
    """Сохранение существующей диаграммы требует актуальный ETag.

    Без `If-Match` два редактора молча затирают правки друг друга. 428 говорит
    клиенту, что precondition обязателен, 409 — что версия уже устарела.
    """
    if not if_match or not if_match.strip():
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail={
                "code": "IfMatchRequired",
                "message": "передайте If-Match с текущим ETag диаграммы",
                "etag": diagram.etag,
            },
        )
    if diagram.etag is None or if_match.strip().strip('"') != diagram.etag:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "EtagMismatch",
                "message": "диаграмма изменилась: обновите и повторите сохранение",
                "etag": diagram.etag,
            },
        )


async def _load(
    session: AsyncSession, diagram_id: str, *, include_deleted: bool = False
) -> Diagram:
    diagram = await session.get(Diagram, diagram_id)
    if diagram is None or (diagram.deleted_at is not None and not include_deleted):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="диаграмма не найдена")
    return diagram


async def _read_with_owner(session: AsyncSession, diagram: Diagram) -> DiagramRead:
    """4.16: имя владельца — из учётной записи, иначе снимок схемы.

    Если пользователя удалили, карточка показывает сохранённое имя и метку
    «удалён», а не пустое место.
    """
    return (await _read_many_with_owner(session, [diagram]))[0]


async def _read_many_with_owner(
    session: AsyncSession, diagrams: list[Diagram]
) -> list[DiagramRead]:
    owner_ids = {diagram.owner_id for diagram in diagrams if diagram.owner_id}
    names: dict[str, str] = {}
    avatars: dict[str, str | None] = {}
    if owner_ids:
        rows = await session.execute(
            select(User.id, User.display_name, User.avatar).where(User.id.in_(owner_ids))
        )
        for user_id, display_name, avatar in rows.all():
            names[user_id] = display_name
            avatars[user_id] = avatar
    result: list[DiagramRead] = []
    for diagram in diagrams:
        read = DiagramRead.model_validate(diagram)
        if diagram.owner_id is None:
            result.append(read)
            continue
        if diagram.owner_id in names:
            read.owner_name = names[diagram.owner_id]
            read.owner_avatar = avatars.get(diagram.owner_id)
        elif diagram.owner_id == "local":
            read.owner_name = "Локальный пользователь"
        else:
            read.owner_name = diagram.owner_label
            read.owner_deleted = True
        result.append(read)
    return result


async def _purge_expired_trash(session: AsyncSession) -> None:
    """Корзина хранит схему 30 дней; просроченные удаляем окончательно."""
    cutoff = datetime.now(UTC) - timedelta(days=TRASH_RETENTION_DAYS)
    expired = (
        (await session.execute(select(Diagram.id).where(Diagram.deleted_at < cutoff)))
        .scalars()
        .all()
    )
    keys: list[str] = []
    if expired:
        keys = list(
            (
                await session.execute(
                    select(Attachment.s3_key).where(Attachment.diagram_id.in_(expired))
                )
            ).scalars()
        )
    await session.execute(delete(Diagram).where(Diagram.deleted_at < cutoff))
    await session.commit()
    if keys:
        # Объекты S3 не удаляются каскадом БД: чистим после успешного commit.
        await attachment_storage.delete_many(list(keys))


async def _current_xml(session: AsyncSession, diagram: Diagram) -> str:
    """Рабочая копия важнее последней контрольной точки."""
    if diagram.working_xml is not None:
        return diagram.working_xml
    if diagram.current_version_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="у диаграммы нет сохранённой версии"
        )
    version = await session.get(DiagramVersion, diagram.current_version_id)
    if version is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="текущая версия не найдена"
        )
    return version.xml


@router.post("", response_model=DiagramRead, status_code=status.HTTP_201_CREATED)
async def create_diagram(
    payload: DiagramCreate,
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> DiagramRead:
    modules = getattr(request.app.state, "modules", ())
    notation = None
    if payload.notation:
        notation = notation_by_name(payload.notation, modules)
        if notation is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "UnknownNotation", "message": "нотация не найдена"},
            )
    xml = payload.bpmn_xml
    if xml is None:
        document = (
            notation.create_document(payload.title)
            if notation is not None
            else create_empty_document(payload.title)
        )
        xml = serialize_bpmn(document)
    else:
        _check_size(xml)
        document = _validated(xml)

    etag = _etag(xml)
    diagram = Diagram(
        title=payload.title,
        description=payload.description,
        status=payload.status,
        diagram_type=(
            notation.diagram_type
            if notation is not None
            else detect_notation(document, modules).diagram_type
        ),
        etag=etag,
        owner_id=principal.id,
        owner_label=principal.display_name,
        working_xml=xml,
    )
    session.add(diagram)
    await session.flush()
    if not principal.is_admin:
        session.add(DiagramAcl(diagram_id=diagram.id, user_id=principal.id, role="owner"))

    version = DiagramVersion(
        diagram_id=diagram.id,
        xml=xml,
        message="Создание",
        reason="initial",
        author_id=principal.id,
    )
    session.add(version)
    await session.flush()

    diagram.current_version_id = version.id
    await session.commit()
    await session.refresh(diagram)
    await publish_event(
        DIAGRAM_SAVED,
        {"diagram_id": diagram.id, "version_id": version.id, "etag": diagram.etag},
    )
    return await _read_with_owner(session, diagram)


@router.get("", response_model=DiagramList)
async def list_diagrams(
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    trashed: bool = Query(default=False),
    mine: bool = Query(default=False),
) -> DiagramList:
    """Только свои и расшаренные диаграммы; администратор видит все.

    `trashed=true` возвращает корзину: мягко удалённые схемы, которые
    окончательно исчезнут через 30 дней. `mine=true` — фильтр «мои схемы»
    (4.16): остаются схемы, где пользователь владелец.
    """
    if trashed:
        await _purge_expired_trash(session)

    shared = select(DiagramAcl.diagram_id).where(DiagramAcl.user_id == principal.id)
    accessible = Diagram.owner_id == principal.id
    folder_roles = await group_folder_roles(session, principal)
    folder_ids = [
        folder_id for folder_id, role in folder_roles.items() if role_allows(role, "viewer")
    ]
    group_shared = Diagram.folder_id.in_(folder_ids) if folder_ids else None
    filters: list[ColumnElement[bool]] = [
        Diagram.deleted_at.is_not(None) if trashed else Diagram.deleted_at.is_(None),
    ]
    if mine:
        filters.append(Diagram.owner_id == principal.id)
    query = select(Diagram).where(*filters)
    count_query = select(func.count()).select_from(Diagram).where(*filters)
    if not principal.is_admin:
        allowed = or_(accessible, Diagram.id.in_(shared))
        if group_shared is not None:
            allowed = or_(allowed, group_shared)
        query = query.where(allowed)
        count_query = count_query.where(allowed)
    total = await session.scalar(count_query)
    rows = await session.scalars(
        query.order_by(Diagram.updated_at.desc()).limit(limit).offset(offset)
    )
    loaded = list(rows)
    return DiagramList(
        items=await _read_many_with_owner(session, loaded),
        total=total or 0,
    )


@router.post("/bulk", response_model=DiagramBulkResult)
async def bulk_diagrams(
    payload: DiagramBulkRequest,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> DiagramBulkResult:
    """Массовое удаление/восстановление/перенос — одной транзакцией.

    Сначала проверяются все схемы и папка, поэтому ошибка на одной схеме не
    оставляет половину изменённых: исключение откатывает сессию.
    """
    ids = list(dict.fromkeys(payload.ids))
    folder: Folder | None = None
    if payload.action == "move":
        if "folder_id" not in payload.model_fields_set:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="для переноса нужно поле folder_id (null — без папки)",
            )
        if payload.folder_id is not None:
            folder = await session.get(Folder, payload.folder_id)
            if folder is None or (folder.owner_id != principal.id and not principal.is_admin):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail="папка не найдена"
                )

    diagrams: list[Diagram] = []
    for diagram_id in ids:
        diagram = await session.get(Diagram, diagram_id)
        if diagram is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=f"диаграмма {diagram_id} не найдена"
            )
        if payload.action == "delete" and diagram.deleted_at is not None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="диаграмма уже удалена"
            )
        if payload.action == "restore" and diagram.deleted_at is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail="диаграмма не в корзине"
            )
        await ensure_diagram_access(session, diagram, principal, "owner")
        diagrams.append(diagram)

    now = datetime.now(UTC)
    for diagram in diagrams:
        if payload.action == "delete":
            diagram.deleted_at = now
        elif payload.action == "restore":
            diagram.deleted_at = None
        else:
            diagram.folder_id = payload.folder_id
    await session.commit()
    return DiagramBulkResult(updated=len(diagrams))


@router.get("/{diagram_id}", response_model=DiagramRead, dependencies=[Depends(viewer_access)])
async def get_diagram(diagram_id: str, session: AsyncSession = Depends(get_session)) -> DiagramRead:
    return await _read_with_owner(session, await _load(session, diagram_id))


@router.patch("/{diagram_id}", response_model=DiagramRead, dependencies=[Depends(editor_access)])
async def update_diagram(
    diagram_id: str,
    payload: DiagramUpdate,
    session: AsyncSession = Depends(get_session),
) -> DiagramRead:
    diagram = await _load(session, diagram_id)
    if payload.title is not None:
        diagram.title = payload.title
    if "description" in payload.model_fields_set:
        diagram.description = payload.description or None
    if payload.status is not None:
        diagram.status = payload.status
    if "version_retention_days" in payload.model_fields_set:
        diagram.version_retention_days = payload.version_retention_days
    if "version_limit" in payload.model_fields_set:
        diagram.version_limit = payload.version_limit
    await session.commit()
    await session.refresh(diagram)
    return await _read_with_owner(session, diagram)


@router.post(
    "/{diagram_id}/transfer",
    response_model=DiagramRead,
    dependencies=[Depends(owner_access)],
)
async def transfer_ownership(
    diagram_id: str,
    payload: TransferOwnership,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> DiagramRead:
    """4.16: передача владения по email; пишется в аудит.

    Имя прежнего владельца остаётся в журнале и в `owner_label` схемы, поэтому
    удаление учётной записи не стирает историю.
    """
    diagram = await _load(session, diagram_id)
    if payload.user_id:
        target = await session.get(User, payload.user_id)
    elif payload.email:
        target = await session.scalar(
            select(User).where(User.email == payload.email.strip().lower())
        )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "UserRequired", "message": "выберите нового владельца"},
        )
    if target is None or not target.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "UserNotFound", "message": "активный пользователь не найден"},
        )
    if target.id == diagram.owner_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "OwnerRole", "message": "пользователь уже владеет схемой"},
        )
    previous_id = diagram.owner_id
    previous_label = diagram.owner_label
    if previous_id == principal.id:
        previous_label = principal.display_name
    diagram.owner_id = target.id
    diagram.owner_label = target.display_name
    # Папки личные: чужую папку новый владелец схемы не получает (пункт 1
    # аудита). Схема остаётся без папки, чтобы через неё нельзя было выдавать
    # группе права на папку прежнего владельца.
    folder_cleared = False
    if diagram.folder_id:
        folder = await session.get(Folder, diagram.folder_id)
        if folder is not None and folder.owner_id != target.id and not target.is_admin:
            diagram.folder_id = None
            folder_cleared = True
    # Строка ACL нового владельца больше не нужна: владелец видит схему
    # независимо от прав, а иначе после следующей передачи осталась бы роль.
    await session.execute(
        delete(DiagramAcl).where(
            DiagramAcl.diagram_id == diagram.id,
            DiagramAcl.user_id == target.id,
        )
    )
    await record_audit(
        session,
        principal,
        action="diagram.owner_transfer",
        subject_type="diagram",
        subject_id=diagram.id,
        subject_name=diagram.title,
        details={
            "from_user_id": previous_id,
            "from_name": previous_label,
            "to_user_id": target.id,
            "to_name": target.display_name,
            "to_email": target.email,
            "folder_cleared": folder_cleared,
        },
    )
    await session.commit()
    await session.refresh(diagram)
    return await _read_with_owner(session, diagram)


@router.delete(
    "/{diagram_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(owner_access)]
)
async def delete_diagram(diagram_id: str, session: AsyncSession = Depends(get_session)) -> Response:
    """Мягкое удаление: схема попадает в корзину на 30 дней (1.8.4)."""
    diagram = await _load(session, diagram_id)
    diagram.deleted_at = datetime.now(UTC)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{diagram_id}/bpmn",
    responses={200: {"content": {"application/xml": {}}}},
    dependencies=[Depends(viewer_access)],
)
async def get_bpmn(diagram_id: str, session: AsyncSession = Depends(get_session)) -> Response:
    diagram = await _load(session, diagram_id)
    xml = await _current_xml(session, diagram)
    headers = {"ETag": f'"{diagram.etag}"'} if diagram.etag else {}
    return Response(content=xml, media_type="application/xml", headers=headers)


@router.put("/{diagram_id}/bpmn", response_model=BpmnSaved, dependencies=[Depends(editor_access)])
async def put_bpmn(
    diagram_id: str,
    request: Request,
    response: Response,
    if_match: str | None = Header(default=None, alias="If-Match"),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> BpmnSaved:
    diagram = await _load(session, diagram_id)
    if collab_hub.is_open(diagram_id):
        # Пока комната жива, авторитетен CRDT-документ: PUT с ETag из БД
        # затёр бы правки, которые сервер ещё не успел материализовать.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "CollabActive",
                "message": "диаграмма открыта для совместного редактирования; "
                "изменения сохранит сервер",
            },
        )
    _check_if_match(diagram, if_match)
    body = await _read_limited_body(request, MAX_XML_BYTES)

    try:
        xml = body.decode("utf-8")
    except UnicodeDecodeError as exc:
        detail = {
            "code": "BpmnSyntaxError",
            "message": "XML должен быть в UTF-8",
            "line": None,
            "column": None,
        }
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=detail) from exc
    document = _validated(xml)
    etag = _etag(xml)

    # 2.2.3: предупреждаем о проблемах заголовками, но не блокируем сохранение.
    report = _report(document)
    response.headers["X-Validation-Errors"] = str(report.summary.errors)
    response.headers["X-Validation-Warnings"] = str(report.summary.warnings)
    response.headers["X-Validation-Hints"] = str(report.summary.infos)

    if diagram.etag and etag == diagram.etag:
        return BpmnSaved(etag=diagram.etag, version_id=diagram.current_version_id or "")

    # 4.7.1: PUT — это автосохранение рабочей копии, а не новая версия истории.
    # Контрольные точки создаёт отдельный эндпоинт (и позже — выход участника).
    diagram.working_xml = xml
    diagram.etag = etag
    diagram.diagram_type = _diagram_type(document)
    await session.commit()
    await publish_event(
        DIAGRAM_SAVED,
        {
            "diagram_id": diagram.id,
            "version_id": diagram.current_version_id,
            "etag": etag,
        },
    )
    return BpmnSaved(etag=diagram.etag, version_id=diagram.current_version_id or "")


def _categories(include: str | None) -> frozenset[RuleCategory] | None:
    """`?include=xsd,structure,gateway` — пустое значение проверяет всё."""
    if include is None or not include.strip():
        return None
    parts = {part.strip().lower() for part in include.split(",") if part.strip()}
    unknown = parts - _RULE_CATEGORIES - {"xsd"}
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "UnknownValidationCategory",
                "message": "неизвестная категория: " + ", ".join(sorted(unknown)),
                "allowed": sorted(_RULE_CATEGORIES | {"xsd"}),
            },
        )
    categories = frozenset(cast(RuleCategory, part) for part in parts & _RULE_CATEGORIES)
    return categories


def _parse_engine(
    include: str | None,
    *,
    style: Literal["on", "off"] | None = None,
    strict: bool | None = None,
    style_disabled: str | None = None,
    branch_condition: Literal["expression", "name"] | None = None,
) -> tuple[ValidationEngine, list[str]]:
    config = load_rule_config(get_settings().validation_rules_file)
    disabled_style = (
        {part.strip() for part in style_disabled.split(",") if part.strip()}
        if style_disabled
        else None
    )
    engine = build_engine(
        config,
        categories=_categories(include),
        style_enabled=None if style is None else style == "on",
        style_strict=strict,
        style_disabled=disabled_style,
        gateway_branch_condition=branch_condition,
    )
    return engine, list(config.errors)


def _with_config(report: ValidationReport, config_errors: list[str]) -> ValidationReport:
    if not config_errors:
        return report
    return report.model_copy(update={"config_errors": config_errors})


def _report(document: BpmnDocument, include: str | None = None) -> ValidationReport:
    engine, config_errors = _parse_engine(include)
    return _with_config(engine.validate(document), config_errors)


def _xsd_report(exc: BpmnError, config_errors: list[str]) -> ValidationReport:
    """Битый сохранённый XML — это отчёт, а не 500: CI должен получить JSON."""
    finding = Finding(
        rule_id="BPMN-XSD-001",
        severity="error",
        message=exc.message,
        # lxml отдаёт 0 для неизвестной позиции, а контракт — 1-based или null.
        line=exc.line if exc.line and exc.line >= 1 else None,
        column=exc.column if exc.column and exc.column >= 1 else None,
        hint="исправьте XML и сохраните диаграмму заново",
    )
    return ValidationReport.from_findings([finding], duration_ms=0.0, config_errors=config_errors)


async def _validate_saved(
    session: AsyncSession,
    diagram: Diagram,
    include: str | None,
    *,
    style: Literal["on", "off"] | None = None,
    strict: bool | None = None,
    style_disabled: str | None = None,
    branch_condition: Literal["expression", "name"] | None = None,
) -> ValidationReport:
    xml = await _current_xml(session, diagram)
    _check_size(xml)
    engine, config_errors = _parse_engine(
        include,
        style=style,
        strict=strict,
        style_disabled=style_disabled,
        branch_condition=branch_condition,
    )
    try:
        document, _ = parse_and_validate_bpmn(xml)
    except BpmnError as exc:
        return _xsd_report(exc, config_errors)
    return _with_config(engine.validate(document), config_errors)


_VALIDATE_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "Отчёт валидации; 200 возвращается и для схемы с ошибками (valid=false)",
        "content": {
            "application/json": {
                "example": {
                    "valid": False,
                    "summary": {"errors": 1, "warnings": 0, "infos": 0},
                    "findings": [
                        {
                            "rule_id": "BPMN-GATEWAY-001",
                            "severity": "error",
                            "message": "ветка «Разветвление» без условия",
                            "element_id": "Flow_1",
                            "element_name": None,
                            "line": None,
                            "column": None,
                            "hint": "добавьте conditionExpression",
                        }
                    ],
                    "duration_ms": 3.2,
                    "schema_version": "1.0",
                    "config_errors": [],
                }
            }
        },
    },
    400: {"description": "Неизвестная категория в include"},
    404: {"description": "Диаграмма не найдена"},
    413: {"description": "Сохранённый XML больше 5 МиБ"},
    429: {"description": "Превышен лимит запросов"},
    504: {"description": "Проверка не уложилась в таймаут"},
}


@router.get(
    "/validation/rules",
    response_model=list[RuleInfo],
)
async def validation_rules() -> list[RuleInfo]:
    """Каталог правил с описаниями для панели проблем (2.5.3)."""
    return [
        RuleInfo(
            rule_id=rule.rule_id,
            category=rule.category,
            default_severity=rule.default_severity,
            title=rule.title or rule.rule_id,
            description=rule.description or rule.title or rule.rule_id,
            group=rule.group,
        )
        for rule in sorted(default_registry.all(), key=lambda item: item.rule_id)
        if rule.title is not None
    ]


@router.post(
    "/{diagram_id}/validate",
    response_model=ValidationReport,
    responses=_VALIDATE_RESPONSES,
    dependencies=[Depends(viewer_access)],
)
async def validate_diagram_post(
    diagram_id: str,
    include: str | None = Query(
        default=None,
        description="Категории правил: xsd,structure,gateway,event,lane,style",
        examples=["structure,gateway"],
    ),
    style: Literal["on", "off"] | None = Query(
        default=None,
        description="Разово включить или выключить набор BPMN-STYLE-* поверх конфига",
    ),
    strict: bool | None = Query(
        default=None,
        description="Разово перевести рекомендации в предупреждения поверх конфига",
    ),
    style_disabled: str | None = Query(
        default=None,
        description="Разово отключить отдельные BPMN-STYLE-* через запятую",
    ),
    branch_condition: Literal["expression", "name"] | None = Query(
        default=None,
        description="BPMN-GATEWAY-001: проверять conditionExpression или название потока",
    ),
    session: AsyncSession = Depends(get_session),
) -> ValidationReport:
    """Проверяет сохранённый XML; не создаёт версию и не меняет диаграмму (2.2.1)."""
    diagram = await _load(session, diagram_id)
    return await _validate_saved(
        session,
        diagram,
        include,
        style=style,
        strict=strict,
        style_disabled=style_disabled,
        branch_condition=branch_condition,
    )


@router.get(
    "/{diagram_id}/validation",
    response_model=ValidationReport,
    responses=_VALIDATE_RESPONSES,
    deprecated=True,
    dependencies=[Depends(viewer_access)],
)
async def validate_diagram(
    diagram_id: str,
    include: str | None = Query(default=None),
    style: Literal["on", "off"] | None = Query(default=None),
    strict: bool | None = Query(default=None),
    style_disabled: str | None = Query(default=None),
    branch_condition: Literal["expression", "name"] | None = Query(default=None),
    session: AsyncSession = Depends(get_session),
) -> ValidationReport:
    """Совместимый GET для UI; контракт для CI — `POST /validate`."""
    diagram = await _load(session, diagram_id)
    return await _validate_saved(
        session,
        diagram,
        include,
        style=style,
        strict=strict,
        style_disabled=style_disabled,
        branch_condition=branch_condition,
    )


@router.get("/{diagram_id}/validation/report.docx", dependencies=[Depends(viewer_access)])
async def validation_report_docx(
    diagram_id: str, session: AsyncSession = Depends(get_session)
) -> Response:
    """DOCX-отчёт по сохранённой версии (2.4.2)."""
    diagram = await _load(session, diagram_id)
    report = await _validate_saved(session, diagram, None)
    payload = await run_in_threadpool(
        build_validation_docx,
        report,
        diagram_title=diagram.title,
        diagram_id=diagram.id,
    )
    filename = quote(f"validation-{diagram.id}.docx")
    return Response(
        content=payload,
        media_type=_REPORT_MEDIA_TYPE,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )


def _version_read(
    version: DiagramVersion,
    author_name: str | None,
    current_version_id: str | None,
) -> VersionRead:
    return VersionRead(
        id=version.id,
        diagram_id=version.diagram_id,
        message=version.message,
        reason=version.reason,
        pinned=version.pinned,
        author_id=version.author_id,
        author_name=author_name,
        size=len(version.xml.encode("utf-8")),
        is_current=version.id == current_version_id,
        created_at=version.created_at,
    )


async def _load_version(session: AsyncSession, diagram_id: str, version_id: str) -> DiagramVersion:
    version = await session.get(DiagramVersion, version_id)
    if version is None or version.diagram_id != diagram_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="версия не найдена")
    return version


@router.get(
    "/{diagram_id}/versions",
    response_model=list[VersionRead],
    dependencies=[Depends(viewer_access)],
)
async def list_versions(
    diagram_id: str,
    session: AsyncSession = Depends(get_session),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> list[VersionRead]:
    diagram = await _load(session, diagram_id)
    rows = (
        await session.execute(
            select(DiagramVersion, User.display_name)
            .outerjoin(User, User.id == DiagramVersion.author_id)
            .where(DiagramVersion.diagram_id == diagram_id)
            .order_by(DiagramVersion.created_at.desc(), DiagramVersion.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [
        _version_read(version, author_name, diagram.current_version_id)
        for version, author_name in rows
    ]


@router.get(
    "/{diagram_id}/versions/diff",
    response_model=VersionDiffRead,
    dependencies=[Depends(viewer_access)],
)
async def diff_version(
    diagram_id: str,
    session: AsyncSession = Depends(get_session),
    base: str = Query(min_length=1, max_length=36),
    target: str = Query(min_length=1, max_length=36),
) -> VersionDiffRead:
    """Сравнивает две версии схемы: добавленные, удалённые и изменённые поля."""
    base_version = await _load_version(session, diagram_id, base)
    target_version = await _load_version(session, diagram_id, target)
    diff = diff_versions(
        base_version.xml,
        target_version.xml,
        base_id=base_version.id,
        target_id=target_version.id,
    )
    return VersionDiffRead(
        base_id=diff.base_id,
        target_id=diff.target_id,
        added=[VersionElementChange(**item.__dict__) for item in diff.added],
        removed=[VersionElementChange(**item.__dict__) for item in diff.removed],
        changed=[
            VersionElementChange(
                id=item.id,
                type=item.type,
                name=item.name,
                fields=[change.__dict__ for change in item.fields],
            )
            for item in diff.changed
        ],
        truncated=diff.truncated,
    )


@router.get(
    "/{diagram_id}/versions/{version_id}/xml",
    response_class=Response,
    dependencies=[Depends(viewer_access)],
)
async def get_version_xml(
    diagram_id: str,
    version_id: str,
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Отдаёт XML версии для предпросмотра, не меняя рабочую копию."""
    await _load(session, diagram_id)
    version = await _load_version(session, diagram_id, version_id)
    return Response(content=version.xml, media_type="application/xml")


@router.post(
    "/{diagram_id}/versions",
    response_model=VersionRead,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(editor_access)],
)
async def create_version(
    diagram_id: str,
    payload: VersionCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> VersionRead:
    """Создаёт контрольную точку из актуальной рабочей копии (4.7.1)."""
    diagram = await _load(session, diagram_id)
    room = collab_hub.get(diagram_id)
    if room is not None:
        # Сначала материализуем CRDT, иначе версия будет сделана из старого XML.
        await room.flush()
        await session.refresh(diagram)
    xml = await _current_xml(session, diagram)
    version = DiagramVersion(
        diagram_id=diagram.id,
        xml=xml,
        message=(payload.message or "").strip() or "Ручное сохранение",
        reason="manual",
        author_id=principal.id,
    )
    session.add(version)
    await session.flush()
    diagram.current_version_id = version.id
    await session.commit()
    await session.refresh(version)
    await publish_event(
        DIAGRAM_SAVED,
        {"diagram_id": diagram.id, "version_id": version.id, "etag": diagram.etag},
    )
    return _version_read(version, principal.display_name, diagram.current_version_id)


@router.patch(
    "/{diagram_id}/versions/{version_id}",
    response_model=VersionRead,
    dependencies=[Depends(editor_access)],
)
async def update_version(
    diagram_id: str,
    version_id: str,
    payload: VersionUpdate,
    session: AsyncSession = Depends(get_session),
) -> VersionRead:
    """Закрепляет версию: retention её не тронет."""
    diagram = await _load(session, diagram_id)
    version = await _load_version(session, diagram_id, version_id)
    version.pinned = payload.pinned
    await session.commit()
    await session.refresh(version)
    author = await session.get(User, version.author_id) if version.author_id is not None else None
    return _version_read(
        version, author.display_name if author else None, diagram.current_version_id
    )


@router.post(
    "/{diagram_id}/versions/{version_id}/restore",
    response_model=BpmnSaved,
    dependencies=[Depends(editor_access)],
)
async def restore_version(
    diagram_id: str,
    version_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> BpmnSaved:
    """Возвращает выбранный снимок, создавая новую версию для аудита."""
    diagram = await _load(session, diagram_id)
    source = await _load_version(session, diagram_id, version_id)
    document = _validated(source.xml)
    room = collab_hub.get(diagram_id)
    if room is not None:
        # Открытые вкладки получат откат как обычное Yjs-обновление.
        if not room.replace_with_xml(source.xml):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="версия содержит невалидный XML"
            )
        await room.flush()
    version = DiagramVersion(
        diagram_id=diagram.id,
        xml=source.xml,
        message=f"Восстановлена версия от {source.created_at:%d.%m.%Y %H:%M}",
        reason="restore",
        author_id=principal.id,
    )
    session.add(version)
    await session.flush()
    diagram.current_version_id = version.id
    diagram.working_xml = source.xml
    diagram.etag = _etag(source.xml)
    diagram.diagram_type = _diagram_type(document)
    await session.commit()
    await publish_event(
        DIAGRAM_SAVED,
        {"diagram_id": diagram.id, "version_id": version.id, "etag": diagram.etag},
    )
    return BpmnSaved(etag=diagram.etag, version_id=version.id)


__all__ = ["router", "MAX_XML_BYTES"]
