"""Правила хорошего тона BPMN — спринт 2.5, задача 2.5.1.

Это рекомендации по качеству модели, а не проверка корректности. Они не
исполняют выражения, не меняют документ и по умолчанию имеют severity
`info`, поэтому не делают отчёт `valid=false`. Набор опирается на публичные
чек-листы <https://bpmn2.ru/e-mail-course/horoshy-stil-bpmn> и
<https://bpmnbox.org/ru/rule/start>; спорные эстетические советы в корпус не
входят.

Группы набора (`STYLE_GROUPS`) используются конфигом, чтобы включать и
выключать проверки не только целиком, но и по темам.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable

from app.bpmn.model import Flow, FlowType, Lane, Node, NodeType, Process
from app.schemas.validation import Finding, Severity
from app.validation.rules import RuleContext, default_registry

STYLE_GROUPS = ("events", "tasks", "gateways", "lanes", "layout")

_TASK_TYPES = {
    NodeType.TASK,
    NodeType.USER_TASK,
    NodeType.SERVICE_TASK,
    NodeType.SCRIPT_TASK,
    NodeType.MANUAL_TASK,
    NodeType.SEND_TASK,
    NodeType.RECEIVE_TASK,
    NodeType.BUSINESS_RULE_TASK,
    NodeType.CALL_ACTIVITY,
}
_ACTIVITY_TYPES = {
    *_TASK_TYPES,
    NodeType.SUB_PROCESS,
    NodeType.TRANSACTION,
    NodeType.AD_HOC_SUB_PROCESS,
}
_GATEWAY_TYPES = {
    NodeType.EXCLUSIVE_GATEWAY,
    NodeType.PARALLEL_GATEWAY,
    NodeType.INCLUSIVE_GATEWAY,
    NodeType.EVENT_BASED_GATEWAY,
}
#: Инфинитив и повелительное наклонение. Список намеренно узкий: проверка
#: не должна ругаться на существительные, оканчивающиеся на «-ет», «-ит».
_VERB_ENDINGS = ("ть", "ти", "чь", "ться", "тся", "йте", "ите")
#: Английские глаголы, которые чаще всего встречаются в названиях задач.
_EN_VERBS = frozenset(
    {
        "analyse",
        "analyze",
        "approve",
        "archive",
        "assign",
        "calculate",
        "call",
        "cancel",
        "check",
        "choose",
        "close",
        "complete",
        "confirm",
        "contact",
        "create",
        "decide",
        "delete",
        "download",
        "email",
        "enter",
        "escalate",
        "exit",
        "finish",
        "generate",
        "handle",
        "notify",
        "open",
        "pay",
        "prepare",
        "process",
        "publish",
        "receive",
        "register",
        "reject",
        "request",
        "review",
        "send",
        "ship",
        "sign",
        "start",
        "submit",
        "sync",
        "update",
        "upload",
        "validate",
        "verify",
    }
)

#: Допуск геометрии: касание границ не считается наложением.
_GEOMETRY_EPSILON = 1.0


def _finding(
    rule_id: str,
    message: str,
    *,
    element_id: str | None,
    element_name: str | None,
    hint: str | None = None,
    severity: Severity = "info",
) -> Finding:
    return Finding(
        rule_id=rule_id,
        severity=severity,
        message=message,
        element_id=element_id,
        element_name=element_name,
        hint=hint,
    )


def _label(node: Node) -> str:
    return f"«{node.name or node.id}»"


def _label_flow(flow: Flow) -> str:
    return f"«{flow.name or flow.id}»"


def _looks_like_verb(name: str | None) -> bool:
    """Эвристика для статической проверки: есть ли в названии глагол.

    Проверка не претендует на морфологию: она ловит названия-существительные
    («Проверка заявки») и пропускает инфинитивы («Проверить заявку»), не
    трогая короткие английские названия из словаря.
    """
    if not name:
        return False
    words = re.findall(r"[A-Za-zА-Яа-яЁё]+", name.casefold())
    for word in words:
        if word in _EN_VERBS:
            return True
        if any(word.endswith(ending) for ending in _VERB_ENDINGS):
            return True
    return False


@default_registry.rule(
    "BPMN-STYLE-001",
    category="style",
    severity="info",
    group="events",
    title="Один старт на процесс",
    description=(
        "У процесса должно быть одно стартовое событие. Несколько стартов "
        "затрудняют понимание того, с чего начинается процесс."
    ),
)
def one_start_event(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        starts = [node for node in process.nodes if node.type is NodeType.START_EVENT]
        if len(starts) <= 1:
            continue
        findings.append(
            _finding(
                "BPMN-STYLE-001",
                f"в процессе {len(starts)} стартовых событий — оставьте одно",
                element_id=process.id,
                element_name=process.name,
                hint="объедините альтернативные старты в один поток с шлюзом",
            )
        )
    return findings


@default_registry.rule(
    "BPMN-STYLE-002",
    category="style",
    severity="info",
    group="events",
    title="Один финиш на процесс",
    description=(
        "Процессу нужен один завершающий результат. Несколько концов "
        "допустимы как исключение, но затрудняют чтение схемы."
    ),
)
def one_end_event(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        ends = [node for node in process.nodes if node.type is NodeType.END_EVENT]
        if len(ends) <= 1:
            continue
        findings.append(
            _finding(
                "BPMN-STYLE-002",
                f"в процессе {len(ends)} завершающих событий — оставьте одно",
                element_id=process.id,
                element_name=process.name,
                hint="сведите исходы в один endEvent, если различия не важны",
            )
        )
    return findings


@default_registry.rule(
    "BPMN-STYLE-003",
    category="style",
    severity="info",
    group="tasks",
    title="Задача названа действием",
    description=(
        "Название задачи — глагол в инфинитиве: «Проверить заявку», а не "
        "«Проверка заявки». Безымянная задача тоже попадает в рекомендации."
    ),
)
def task_named_with_verb(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for node in context.nodes_by_id.values():
        if node.type not in _TASK_TYPES:
            continue
        if not node.name:
            findings.append(
                _finding(
                    "BPMN-STYLE-003",
                    f"у задачи {_label(node)} нет названия",
                    element_id=node.id,
                    element_name=node.name,
                    hint="назовите задачу действием: «Проверить заявку»",
                )
            )
            continue
        if _looks_like_verb(node.name):
            continue
        findings.append(
            _finding(
                "BPMN-STYLE-003",
                f"название задачи {_label(node)} не начинается с глагола",
                element_id=node.id,
                element_name=node.name,
                hint="переформулируйте: «Проверить заявку» вместо «Проверка заявки»",
            )
        )
    return findings


@default_registry.rule(
    "BPMN-STYLE-004",
    category="style",
    severity="info",
    group="tasks",
    title="У задачи есть входящий поток",
    description="Задача без входящего потока не будет запущена в процессе.",
)
def task_without_incoming(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        graph = context.graph_for(process.id)
        for node in process.nodes:
            if node.type not in _TASK_TYPES or graph.in_degree(node.id) > 0:
                continue
            findings.append(
                _finding(
                    "BPMN-STYLE-004",
                    f"у задачи {_label(node)} нет входящего потока",
                    element_id=node.id,
                    element_name=node.name,
                    hint="подключите задачу к процессу sequenceFlow",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STYLE-005",
    category="style",
    severity="info",
    group="tasks",
    title="У задачи есть исходящий поток",
    description="Задача без исходящего потока останавливает процесс без результата.",
)
def task_without_outgoing(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        graph = context.graph_for(process.id)
        for node in process.nodes:
            if node.type not in _TASK_TYPES or graph.out_degree(node.id) > 0:
                continue
            findings.append(
                _finding(
                    "BPMN-STYLE-005",
                    f"у задачи {_label(node)} нет исходящего потока",
                    element_id=node.id,
                    element_name=node.name,
                    hint="добавьте продолжение процесса или завершающее событие",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STYLE-006",
    category="style",
    severity="info",
    group="gateways",
    title="Шлюз действительно ветвит или сливает",
    description=(
        "Шлюз нужен для ветвления или слияния. Если у него меньше двух "
        "входящих и меньше двух исходящих потоков, это лишний элемент."
    ),
)
def gateway_without_branches(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        graph = context.graph_for(process.id)
        for node in process.nodes:
            if node.type not in _GATEWAY_TYPES:
                continue
            if graph.in_degree(node.id) >= 2 or graph.out_degree(node.id) >= 2:
                continue
            findings.append(
                _finding(
                    "BPMN-STYLE-006",
                    f"шлюз {_label(node)} не ветвит и не сливает потоки",
                    element_id=node.id,
                    element_name=node.name,
                    hint="уберите шлюз или добавьте ветки",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STYLE-007",
    category="style",
    severity="info",
    group="lanes",
    title="Дорожка называет исполнителя",
    description=(
        "Дорожка без названия не отвечает на вопрос «кто выполняет». "
        "Подпишите дорожку ролью или подразделением."
    ),
)
def lane_without_name(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        for lane in _walk_lanes(process):
            if lane.name and lane.name.strip():
                continue
            findings.append(
                _finding(
                    "BPMN-STYLE-007",
                    f"дорожка {lane.id} без названия исполнителя",
                    element_id=lane.id,
                    element_name=lane.name,
                    hint="назовите дорожку ролью: «Менеджер», «Бухгалтерия»",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STYLE-008",
    category="style",
    severity="info",
    group="events",
    title="Старты и финиши сбалансированы",
    description=(
        "Если в процессе несколько стартовых событий, завершающих должно "
        "быть столько же: иначе часть веток выглядит незавершённой."
    ),
)
def paired_start_end_events(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        starts = sum(node.type is NodeType.START_EVENT for node in process.nodes)
        ends = sum(node.type is NodeType.END_EVENT for node in process.nodes)
        if starts == 0 or ends == 0 or starts == ends:
            continue
        findings.append(
            _finding(
                "BPMN-STYLE-008",
                f"в процессе {starts} стартовых и {ends} завершающих событий",
                element_id=process.id,
                element_name=process.name,
                hint="сделайте число стартов и финишей одинаковым",
            )
        )
    return findings


def _intersects(a: Node, b: Node) -> bool:
    assert a.bounds is not None and b.bounds is not None
    left = max(a.bounds.x, b.bounds.x)
    right = min(a.bounds.x + a.bounds.width, b.bounds.x + b.bounds.width)
    top = max(a.bounds.y, b.bounds.y)
    bottom = min(a.bounds.y + a.bounds.height, b.bounds.y + b.bounds.height)
    width = right - left
    height = bottom - top
    if width <= _GEOMETRY_EPSILON or height <= _GEOMETRY_EPSILON:
        return False
    overlap = width * height
    smaller = min(a.bounds.width * a.bounds.height, b.bounds.width * b.bounds.height)
    return smaller > 0 and overlap / smaller > 0.05


@default_registry.rule(
    "BPMN-STYLE-009",
    category="style",
    severity="info",
    group="layout",
    title="Элементы не накладываются",
    description=(
        "Фигуры на холсте не должны перекрываться: наложение скрывает "
        "подписи и мешает читать схему. Граничные события на задаче — "
        "объяснимое исключение."
    ),
)
def overlapping_nodes(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        nodes = [
            node
            for node in process.nodes
            if node.bounds is not None and node.bounds.width > 0 and node.bounds.height > 0
        ]
        nodes.sort(key=lambda item: item.id)
        for index, first in enumerate(nodes):
            for second in nodes[index + 1 :]:
                if first.attached_to == second.id or second.attached_to == first.id:
                    continue
                if not _intersects(first, second):
                    continue
                findings.append(
                    _finding(
                        "BPMN-STYLE-009",
                        f"элементы {_label(first)} и {_label(second)} накладываются",
                        element_id=first.id,
                        element_name=first.name,
                        hint="раздвиньте фигуры, чтобы читались подписи",
                    )
                )
    return findings


def _cross(
    origin: tuple[float, float], first: tuple[float, float], second: tuple[float, float]
) -> float:
    return (first[0] - origin[0]) * (second[1] - origin[1]) - (first[1] - origin[1]) * (
        second[0] - origin[0]
    )


def _proper_segments_cross(
    a1: tuple[float, float],
    a2: tuple[float, float],
    b1: tuple[float, float],
    b2: tuple[float, float],
) -> bool:
    """Пересечение строго внутри отрезков: касания и общие концы не считаем."""
    d1 = _cross(b1, b2, a1)
    d2 = _cross(b1, b2, a2)
    d3 = _cross(a1, a2, b1)
    d4 = _cross(a1, a2, b2)
    if (
        math.isclose(d1, 0.0)
        or math.isclose(d2, 0.0)
        or math.isclose(d3, 0.0)
        or math.isclose(d4, 0.0)
    ):
        return False
    return (d1 > 0) != (d2 > 0) and (d3 > 0) != (d4 > 0)


def _waypoints(flow: Flow) -> list[tuple[float, float]]:
    return [(point.x, point.y) for point in flow.waypoints]


def _flows_cross(first: Flow, second: Flow) -> bool:
    if first.source_ref in {second.source_ref, second.target_ref}:
        return False
    if first.target_ref in {second.source_ref, second.target_ref}:
        return False
    first_points = _waypoints(first)
    second_points = _waypoints(second)
    if len(first_points) < 2 or len(second_points) < 2:
        return False
    for index in range(len(first_points) - 1):
        for other in range(len(second_points) - 1):
            if _proper_segments_cross(
                first_points[index],
                first_points[index + 1],
                second_points[other],
                second_points[other + 1],
            ):
                return True
    return False


def _process_flows(process: Process) -> list[Flow]:
    flows = [flow for flow in process.flows if flow.type is FlowType.SEQUENCE]
    stack = list(process.nodes)
    while stack:
        node = stack.pop()
        flows.extend(flow for flow in node.flows if flow.type is FlowType.SEQUENCE)
        stack.extend(node.nodes)
    return flows


@default_registry.rule(
    "BPMN-STYLE-010",
    category="style",
    severity="info",
    group="layout",
    title="Потоки не пересекаются",
    description=(
        "Последовательные потоки не должны пересекаться без общей вершины: "
        "пересечение читается как лишняя связь."
    ),
)
def crossing_flows(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        flows = sorted(_process_flows(process), key=lambda item: item.id)
        for index, first in enumerate(flows):
            for second in flows[index + 1 :]:
                if not _flows_cross(first, second):
                    continue
                findings.append(
                    _finding(
                        "BPMN-STYLE-010",
                        f"потоки {_label_flow(first)} и {_label_flow(second)} пересекаются",
                        element_id=first.id,
                        element_name=first.name,
                        hint="разведите линии или добавьте точки излома",
                    )
                )
    return findings


def _walk_lanes(process: Process) -> Iterable[Lane]:
    stack = list(process.lanes)
    while stack:
        lane = stack.pop()
        yield lane
        stack.extend(lane.child_lanes)


__all__ = [
    "STYLE_GROUPS",
    "crossing_flows",
    "gateway_without_branches",
    "lane_without_name",
    "one_end_event",
    "one_start_event",
    "overlapping_nodes",
    "paired_start_end_events",
    "task_named_with_verb",
    "task_without_incoming",
    "task_without_outgoing",
]
