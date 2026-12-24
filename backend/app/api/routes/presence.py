"""WebSocket присутствия на диаграмме (4.3).

Токен передаётся в `?token=`: браузерный WebSocket не умеет заголовок
`Authorization`. Доступ проверяется как у HTTP: роль не ниже viewer.
"""

from __future__ import annotations

import logging

from app.api.deps import principal_from_token
from app.core.acl import Principal, ensure_diagram_access
from app.core.db import get_session_factory
from app.core.presence import parse_cursor_message, presence_hub
from app.db.models import Diagram
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect

logger = logging.getLogger(__name__)

router = APIRouter(tags=["presence"])

#: Коды закрытия WebSocket: клиент показывает причину без переподключения.
WS_UNAUTHORIZED = 4401
WS_FORBIDDEN = 4403
WS_NOT_FOUND = 4404


async def _authorize(websocket: WebSocket, diagram_id: str) -> Principal:
    session = get_session_factory()()
    try:
        principal = await principal_from_token(
            websocket.query_params.get("token", ""),
            websocket.app.state.settings,
            session,
        )
        diagram = await session.get(Diagram, diagram_id)
        if diagram is None:
            raise HTTPException(status_code=404, detail="диаграмма не найдена")
        await ensure_diagram_access(session, diagram, principal, "viewer")
        return principal
    finally:
        await session.close()


@router.websocket("/diagrams/{diagram_id}/presence")
async def diagram_presence(websocket: WebSocket, diagram_id: str) -> None:
    """Пускает в комнату и пересылает курсоры; состояние — в `presence_hub`."""
    try:
        principal = await _authorize(websocket, diagram_id)
    except HTTPException as exc:
        code = {
            401: WS_UNAUTHORIZED,
            403: WS_FORBIDDEN,
            404: WS_NOT_FOUND,
        }.get(exc.status_code, WS_FORBIDDEN)
        # Сначала accept, потом close: отказ до рукопожатия превращается в HTTP
        # 403, и браузер видит код 1006 — клиент не отличает «нет доступа» от
        # обрыва сети и переподключается бесконечно.
        await websocket.accept()
        await websocket.close(code=code)
        return
    except Exception:  # pragma: no cover - недоступная БД не должна вешать сокет
        logger.exception("presence: не удалось проверить доступ")
        await websocket.accept()
        await websocket.close(code=1011)
        return

    await websocket.accept()
    client = await presence_hub.connect(
        diagram_id,
        user_id=principal.id,
        name=principal.display_name,
        avatar=principal.avatar,
        send=websocket.send_json,
    )
    try:
        while True:
            try:
                payload = await websocket.receive_json()
            except ValueError:
                continue
            point = parse_cursor_message(payload)
            if point is not None:
                await presence_hub.cursor(diagram_id, client.connection_id, point[0], point[1])
    except WebSocketDisconnect:
        pass
    finally:
        await presence_hub.disconnect(diagram_id, client.connection_id)
