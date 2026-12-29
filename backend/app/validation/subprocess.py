"""Правила подпроцессов, граничных событий, парных событий и message flow.

Правила читают только модель и потоки своей области (процесс или подпроцесс):
ссылки sequenceFlow не пересекают границу области, поэтому граф строится для
каждой области отдельно. Документ не меняется.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass

import networkx as nx

from app.bpmn.model import (
    BpmnDocument,
    ErrorDefinition,
    EscalationDefinition,
    Flow,
    Lane,
    LoopType,
    Node,
    NodeType,
    Process,
)
from app.schemas.validation import Finding, Severity
from app.validation.rules import RuleContext, default_registry

_SUBPROCESS_TYPES = {
    NodeType.SUB_PROCESS,
    NodeType.TRANSACTION,
    NodeType.AD_HOC_SUB_PROCESS,
}

_ALLOWED_START_TRIGGERS = {
    "message",
    "timer",
    "error",
    "escalation",
    "compensation",
    "conditional",
    "signal",
}

_INTERRUPTING_BOUNDARY_TRIGGERS = {"error", "compensation", "cancel"}


def _finding(
    rule_id: str,
    message: str,
    *,
    element_id: str | None,
    element_name: str | None,
    hint: str | None = None,
    severity: Severity = "error",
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


def _is_subprocess(node: Node) -> bool:
    return node.type in _SUBPROCESS_TYPES


def _triggers(node: Node) -> list[str]:
    """Виды триггеров события; для моделей из тестов допускаем вывод по полям."""
    if node.event_triggers:
        return list(node.event_triggers)
    inferred: list[str] = []
    if node.timer is not None:
        inferred.append("timer")
    if node.error_ref:
        inferred.append("error")
    if node.escalation_ref:
        inferred.append("escalation")
    if node.terminate:
        inferred.append("terminate")
    if node.link_name:
        inferred.append("link")
    return inferred


def _is_link_throw(node: Node) -> bool:
    return node.type is NodeType.INTERMEDIATE_THROW_EVENT and "link" in _triggers(node)


def _is_link_catch(node: Node) -> bool:
    return node.type is NodeType.INTERMEDIATE_CATCH_EVENT and "link" in _triggers(node)


@dataclass
class _Scope:
    """Область потоков: процесс или раскрытый подпроцесс."""

    owner: Node | None
    nodes: list[Node]
    flows: list[Flow]
    process: Process
    parent: _Scope | None

    def graph(self) -> nx.DiGraph[str]:
        graph: nx.DiGraph[str] = nx.DiGraph()
        graph.add_nodes_from(node.id for node in self.nodes)
        for flow in self.flows:
            graph.add_edge(flow.source_ref, flow.target_ref, flow_id=flow.id)
        return graph


def _scopes(process: Process) -> Iterator[_Scope]:
    root = _Scope(None, process.nodes, process.flows, process, None)
    stack = [root]
    while stack:
        scope = stack.pop()
        yield scope
        for node in reversed(scope.nodes):
            if _is_subprocess(node):
                stack.append(_Scope(node, node.nodes, node.flows, process, scope))


def _all_scopes(document: BpmnDocument) -> Iterator[_Scope]:
    for process in document.processes:
        yield from _scopes(process)


def _outgoing(scope: _Scope, node_id: str) -> list[Flow]:
    return [flow for flow in scope.flows if flow.source_ref == node_id]


def _incoming(scope: _Scope, node_id: str) -> list[Flow]:
    return [flow for flow in scope.flows if flow.target_ref == node_id]


def _walk_nodes(nodes: Iterable[Node]) -> Iterator[Node]:
    for node in nodes:
        yield node
        yield from _walk_nodes(node.nodes)


def _flatten_lanes(lanes: Iterable[Lane]) -> Iterator[Lane]:
    for lane in lanes:
        yield lane
        yield from _flatten_lanes(lane.child_lanes)


def _trigger_text(node: Node) -> str:
    return ", ".join(_triggers(node)) or "нет"


@default_registry.rule(
    "BPMN-STRUCT-010",
    category="structure",
    title="Событийный подпроцесс без входящих и исходящих потоков",
    description=(
        "Событийный подпроцесс запускается событием, а не потоком управления: "
        "входящие и исходящие sequenceFlow у него запрещены."
    ),
)
def event_subprocess_flows(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not (_is_subprocess(node) and node.triggered_by_event):
                continue
            incoming = _incoming(scope, node.id)
            outgoing = _outgoing(scope, node.id)
            if not incoming and not outgoing:
                continue
            parts: list[str] = []
            if incoming:
                parts.append(f"входящих потоков: {len(incoming)}")
            if outgoing:
                parts.append(f"исходящих потоков: {len(outgoing)}")
            findings.append(
                _finding(
                    "BPMN-STRUCT-010",
                    f"событийный подпроцесс {_label(node)} не должен иметь потоков: "
                    + ", ".join(parts),
                    element_id=node.id,
                    element_name=node.name,
                    hint="уберите sequenceFlow, подключённые к событийному подпроцессу",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-011",
    category="structure",
    title="Одно стартовое событие в событийном подпроцессе",
    description="Внутри событийного подпроцесса должен быть ровно один StartEvent.",
)
def event_subprocess_single_start(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not (_is_subprocess(node) and node.triggered_by_event):
                continue
            starts = [child for child in node.nodes if child.type is NodeType.START_EVENT]
            if len(starts) == 1:
                continue
            findings.append(
                _finding(
                    "BPMN-STRUCT-011",
                    f"в событийном подпроцессе {_label(node)} стартовых событий: "
                    f"{len(starts)}, нужно ровно одно",
                    element_id=node.id,
                    element_name=node.name,
                    hint="оставьте одно стартовое событие с типом запуска",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-012",
    category="structure",
    title="Допустимый тип стартового события событийного подпроцесса",
    description=(
        "Стартовое событие событийного подпроцесса должно иметь триггер Message, "
        "Timer, Error, Escalation, Compensation, Conditional, Signal, Multiple или "
        "ParallelMultiple. Пустой тип и Link запрещены."
    ),
)
def event_subprocess_start_trigger(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not (_is_subprocess(node) and node.triggered_by_event):
                continue
            for start in node.nodes:
                if start.type is not NodeType.START_EVENT:
                    continue
                triggers = _triggers(start)
                invalid = [item for item in triggers if item not in _ALLOWED_START_TRIGGERS]
                if not triggers:
                    message = (
                        f"стартовое событие {_label(start)} в событийном подпроцессе "
                        f"{_label(node)} не имеет типа запуска"
                    )
                elif invalid:
                    message = (
                        f"стартовое событие {_label(start)} в событийном подпроцессе "
                        f"{_label(node)} имеет недопустимый тип запуска: " + ", ".join(invalid)
                    )
                else:
                    continue
                findings.append(
                    _finding(
                        "BPMN-STRUCT-012",
                        message,
                        element_id=start.id,
                        element_name=start.name,
                        hint="выберите Message, Timer, Error, Escalation, Compensation, "
                        "Conditional, Signal, Multiple или ParallelMultiple",
                    )
                )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-013",
    category="structure",
    title="Error и Compensation всегда прерывают событийный подпроцесс",
    description=(
        "Стартовое событие Error или Compensation в событийном подпроцессе обязано "
        "иметь isInterrupting=true: пунктирный контур запрещён стандартом."
    ),
)
def event_subprocess_interrupting_start(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not (_is_subprocess(node) and node.triggered_by_event):
                continue
            for start in node.nodes:
                if start.type is not NodeType.START_EVENT:
                    continue
                triggers = set(_triggers(start))
                if not triggers.intersection({"error", "compensation"}):
                    continue
                if start.is_interrupting is not False:
                    continue
                findings.append(
                    _finding(
                        "BPMN-STRUCT-013",
                        f"стартовое событие {_label(start)} с типом {_trigger_text(start)} "
                        f"должно быть прерывающим (isInterrupting=true)",
                        element_id=start.id,
                        element_name=start.name,
                        hint="включите прерывание: Error и Compensation не могут быть "
                        "непрерывающими",
                    )
                )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-014",
    category="structure",
    title="У событийного подпроцесса нет цикла",
    description=(
        "Событийный подпроцесс не может иметь loopCharacteristics: ни стандартный "
        "цикл, ни многоэкземплярность."
    ),
)
def event_subprocess_without_loop(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if _is_subprocess(node) and node.triggered_by_event and node.loop_type is not None:
                findings.append(
                    _finding(
                        "BPMN-STRUCT-014",
                        f"событийный подпроцесс {_label(node)} имеет маркер цикла или "
                        "многоэкземплярности",
                        element_id=node.id,
                        element_name=node.name,
                        hint="уберите loopCharacteristics у событийного подпроцесса",
                    )
                )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-015",
    category="structure",
    title="На границе событийного подпроцесса нет граничных событий",
    description="На границу событийного подпроцесса нельзя вешать BoundaryEvent.",
)
def event_subprocess_no_boundary(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        event_ids = {
            node.id for node in scope.nodes if _is_subprocess(node) and node.triggered_by_event
        }
        if not event_ids:
            continue
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT or node.attached_to not in event_ids:
                continue
            findings.append(
                _finding(
                    "BPMN-STRUCT-015",
                    f"граничное событие {_label(node)} прикреплено к событийному подпроцессу",
                    element_id=node.id,
                    element_name=node.name,
                    hint="уберите граничное событие: оно недопустимо на событийном подпроцессе",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-016",
    category="structure",
    title="У обычного подпроцесса есть входящий и исходящий поток",
    description=(
        "Обычный подпроцесс (в том числе многоэкземплярный) обязан иметь минимум "
        "один входящий и один исходящий sequenceFlow."
    ),
)
def subprocess_flow_connections(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not _is_subprocess(node) or node.triggered_by_event:
                continue
            if _incoming(scope, node.id) and _outgoing(scope, node.id):
                continue
            missing: list[str] = []
            if not _incoming(scope, node.id):
                missing.append("входящего")
            if not _outgoing(scope, node.id):
                missing.append("исходящего")
            findings.append(
                _finding(
                    "BPMN-STRUCT-016",
                    f"у подпроцесса {_label(node)} нет " + " и ".join(missing) + " потока",
                    element_id=node.id,
                    element_name=node.name,
                    hint="подключите подпроцесс к процессу sequenceFlow с обеих сторон",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-017",
    category="structure",
    title="В обычном подпроцессе старт без триггера",
    description=(
        "Внутри обычного (не событийного) подпроцесса StartEvent должен быть пустым "
        "(None), без сообщений, таймеров и других триггеров."
    ),
)
def subprocess_start_without_trigger(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if not _is_subprocess(node) or node.triggered_by_event:
                continue
            for start in node.nodes:
                if start.type is not NodeType.START_EVENT:
                    continue
                triggers = _triggers(start)
                if not triggers:
                    continue
                findings.append(
                    _finding(
                        "BPMN-STRUCT-017",
                        f"стартовое событие {_label(start)} внутри подпроцесса {_label(node)} "
                        f"имеет тип запуска: {_trigger_text(start)}",
                        element_id=start.id,
                        element_name=start.name,
                        hint="у обычного подпроцесса стартовое событие должно быть пустым",
                    )
                )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-018",
    category="structure",
    title="В подпроцессе с элементами есть старт и финиш",
    description=(
        "Если обычный подпроцесс содержит элементы, внутри должны быть хотя бы один "
        "StartEvent и один EndEvent. Исключение — ad-hoc подпроцесс."
    ),
)
def subprocess_has_start_and_end(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if (
                not _is_subprocess(node)
                or node.triggered_by_event
                or node.type is NodeType.AD_HOC_SUB_PROCESS
                or not node.nodes
            ):
                continue
            has_start = any(child.type is NodeType.START_EVENT for child in node.nodes)
            has_end = any(child.type is NodeType.END_EVENT for child in node.nodes)
            if has_start and has_end:
                continue
            missing = []
            if not has_start:
                missing.append("стартового события")
            if not has_end:
                missing.append("завершающего события")
            findings.append(
                _finding(
                    "BPMN-STRUCT-018",
                    f"в подпроцессе {_label(node)} с элементами нет " + " и ".join(missing),
                    element_id=node.id,
                    element_name=node.name,
                    hint="добавьте внутрь подпроцесса StartEvent и EndEvent",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-019",
    category="structure",
    title="Элементы подпроцесса в одной дорожке",
    description=(
        "Сам подпроцесс и все его вложенные элементы должны принадлежать строго "
        "одной дорожке (Lane)."
    ),
)
def subprocess_single_lane(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        lanes = list(_flatten_lanes(process.lanes))
        if not lanes:
            continue
        node_lanes: dict[str, set[str]] = defaultdict(set)
        for lane in lanes:
            for ref in lane.flow_node_refs:
                node_lanes[ref].add(lane.id)
        if not node_lanes:
            continue
        for node in _walk_nodes(process.nodes):
            if not _is_subprocess(node) or node.triggered_by_event:
                continue
            ids = [node.id]
            ids.extend(child.id for child in _walk_nodes(node.nodes))
            touched: set[str] = set()
            for element_id in ids:
                touched.update(node_lanes.get(element_id, set()))
            if len(touched) <= 1:
                continue
            findings.append(
                _finding(
                    "BPMN-STRUCT-019",
                    f"подпроцесс {_label(node)} и его элементы находятся в разных дорожках: "
                    + ", ".join(sorted(touched)),
                    element_id=node.id,
                    element_name=node.name,
                    hint="перенесите подпроцесс и все его элементы в одну дорожку",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-STRUCT-020",
    category="structure",
    title="Многоэкземплярность задаёт коллекцию или число итераций",
    description=(
        "Если у активности задан маркер многоэкземплярности (||| или ≡), нужна "
        "коллекция (loopDataInputRef или camunda:collection) либо loopCardinality."
    ),
)
def multi_instance_source(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for process in context.document.processes:
        for node in _walk_nodes(process.nodes):
            if node.loop_type not in {LoopType.PARALLEL, LoopType.SEQUENTIAL}:
                continue
            if (
                node.collection
                or node.loop_cardinality is not None
                or node.loop_cardinality_expression
            ):
                continue
            findings.append(
                _finding(
                    "BPMN-STRUCT-020",
                    f"у элемента {_label(node)} задана многоэкземплярность без коллекции "
                    "и без числа итераций",
                    element_id=node.id,
                    element_name=node.name,
                    hint="укажите коллекцию (loopDataInputRef / camunda:collection) "
                    "или loopCardinality",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-EVENT-005",
    category="event",
    title="У граничного события ровно один исходящий поток",
    description=(
        "У каждого BoundaryEvent должен быть ровно один исходящий sequenceFlow: "
        "висячее граничное событие без стрелки — частая ошибка."
    ),
)
def boundary_event_outgoing(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT:
                continue
            outgoing = _outgoing(scope, node.id)
            if len(outgoing) == 1:
                continue
            findings.append(
                _finding(
                    "BPMN-EVENT-005",
                    f"у граничного события {_label(node)} исходящих потоков: "
                    f"{len(outgoing)}, нужен ровно один",
                    element_id=node.id,
                    element_name=node.name,
                    hint="проведите ровно один sequenceFlow от граничного события",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-EVENT-006",
    category="event",
    title="В граничное событие не входит поток",
    description="В BoundaryEvent не может входить sequenceFlow.",
)
def boundary_event_incoming(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT:
                continue
            incoming = _incoming(scope, node.id)
            if not incoming:
                continue
            findings.append(
                _finding(
                    "BPMN-EVENT-006",
                    f"в граничное событие {_label(node)} входят потоки: {len(incoming)}",
                    element_id=node.id,
                    element_name=node.name,
                    hint="уберите входящий sequenceFlow у граничного события",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-EVENT-007",
    category="event",
    title="Ветка граничного события завершается корректно",
    description=(
        "Ветка от граничного события должна заканчиваться обычным EndEvent или "
        "возвращаться в основной поток через шлюз слияния XOR. Terminate из "
        "граничной ветки и висячие задачи запрещены."
    ),
)
def boundary_event_branch(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        graph = scope.graph()
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT:
                continue
            starts = [flow.target_ref for flow in _outgoing(scope, node.id)]
            visited: set[str] = set()
            queue = list(starts)
            terminate_hit: Node | None = None
            dangling_hit: Node | None = None
            while queue:
                current_id = queue.pop()
                if current_id in visited:
                    continue
                visited.add(current_id)
                current = context.node(current_id)
                if current is None:
                    continue
                if current.type is NodeType.END_EVENT:
                    if current.terminate or "terminate" in _triggers(current):
                        terminate_hit = current
                    continue
                if current.type is NodeType.EXCLUSIVE_GATEWAY and graph.in_degree(current_id) > 1:
                    # Шлюз слияния возвращает ветку в основной поток.
                    continue
                successors = list(graph.successors(current_id))
                if not successors:
                    if not _is_link_throw(current):
                        dangling_hit = current
                    continue
                queue.extend(successors)
            if terminate_hit is not None:
                findings.append(
                    _finding(
                        "BPMN-EVENT-007",
                        f"ветка граничного события {_label(node)} заканчивается "
                        f"терминатором {_label(terminate_hit)}",
                        element_id=node.id,
                        element_name=node.name,
                        hint="завершите ветку обычным EndEvent или верните её через "
                        "шлюз слияния XOR",
                    )
                )
            elif dangling_hit is not None:
                findings.append(
                    _finding(
                        "BPMN-EVENT-007",
                        f"ветка граничного события {_label(node)} обрывается на "
                        f"элементе {_label(dangling_hit)}",
                        element_id=node.id,
                        element_name=node.name,
                        hint="завершите ветку EndEvent или верните её через шлюз слияния XOR",
                    )
                )
    return findings


@default_registry.rule(
    "BPMN-EVENT-008",
    category="event",
    title="Error, Compensation и Cancel на границе прерывают активность",
    description=(
        'Граничные события Error, Compensation и Cancel всегда имеют cancelActivity="true".'
    ),
)
def boundary_event_interrupting(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT:
                continue
            if not set(_triggers(node)).intersection(_INTERRUPTING_BOUNDARY_TRIGGERS):
                continue
            if node.cancel_activity is not False:
                continue
            findings.append(
                _finding(
                    "BPMN-EVENT-008",
                    f"граничное событие {_label(node)} с типом {_trigger_text(node)} "
                    "не прерывает активность (cancelActivity=false)",
                    element_id=node.id,
                    element_name=node.name,
                    hint="поставьте cancelActivity=true: эти типы всегда прерывающие",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-EVENT-009",
    category="event",
    title="Cancel только на транзакционном подпроцессе",
    description="Граничное событие Cancel допустимо только на bpmn:Transaction.",
)
def boundary_cancel_transaction(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        for node in scope.nodes:
            if node.type is not NodeType.BOUNDARY_EVENT or "cancel" not in _triggers(node):
                continue
            host = context.node(node.attached_to)
            if host is not None and host.type is NodeType.TRANSACTION:
                continue
            target = _label(host) if host is not None else "неизвестную активность"
            findings.append(
                _finding(
                    "BPMN-EVENT-009",
                    f"граничное событие Cancel {_label(node)} прикреплено к {target}",
                    element_id=node.id,
                    element_name=node.name,
                    hint="Cancel можно вешать только на транзакционный подпроцесс "
                    "(bpmn:Transaction)",
                )
            )
    return findings


@default_registry.rule(
    "BPMN-EVENT-010",
    category="event",
    title="Парность событий-ссылок Link",
    description=(
        "Каждому промежуточному событию отправки ссылки (Throw Link) в той же "
        "области процесса должно соответствовать ровно одно событие приёма "
        "(Catch Link) с идентичным name, и наоборот."
    ),
)
def link_events_pairing(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    for scope in _all_scopes(context.document):
        throws = [node for node in scope.nodes if _is_link_throw(node)]
        catches = [node for node in scope.nodes if _is_link_catch(node)]
        for throw in throws:
            key = throw.link_name or ""
            count = sum(1 for catch in catches if (catch.link_name or "") == key)
            if count == 1:
                continue
            name_text = f" с именем «{key}»" if key else " без имени"
            findings.append(
                _finding(
                    "BPMN-EVENT-010",
                    f"событию-источнику ссылки {_label(throw)}{name_text} найдено "
                    f"событий приёма: {count}, нужно ровно одно",
                    element_id=throw.id,
                    element_name=throw.name,
                    hint="добавьте в ту же область одно событие Catch Link с тем же name",
                )
            )
        for catch in catches:
            key = catch.link_name or ""
            count = sum(1 for throw in throws if (throw.link_name or "") == key)
            if count == 1:
                continue
            name_text = f" с именем «{key}»" if key else " без имени"
            findings.append(
                _finding(
                    "BPMN-EVENT-010",
                    f"событию-приёмнику ссылки {_label(catch)}{name_text} найдено "
                    f"событий отправки: {count}, нужно ровно одно",
                    element_id=catch.id,
                    element_name=catch.name,
                    hint="добавьте в ту же область одно событие Throw Link с тем же name",
                )
            )
    return findings


def _local_ref(ref: str | None) -> str | None:
    if not ref:
        return None
    return ref.split(":")[-1]


def _refs_match(
    throw_ref: str | None,
    catcher_ref: str | None,
    definitions: dict[str, ErrorDefinition | EscalationDefinition],
) -> bool:
    """Совпадают ли ссылки с учётом кода или имени корневого определения."""
    if catcher_ref is None:
        return True
    throw_id = _local_ref(throw_ref)
    catcher_id = _local_ref(catcher_ref)
    if throw_id is None or catcher_id is None:
        return False
    if throw_id == catcher_id:
        return True
    throw_def = definitions.get(throw_id)
    catcher_def = definitions.get(catcher_id)
    if throw_def is None or catcher_def is None:
        return False
    throw_code = getattr(throw_def, "error_code", None) or getattr(
        throw_def, "escalation_code", None
    )
    catcher_code = getattr(catcher_def, "error_code", None) or getattr(
        catcher_def, "escalation_code", None
    )
    if throw_code and catcher_code and throw_code == catcher_code:
        return True
    return bool(throw_def.name and catcher_def.name and throw_def.name == catcher_def.name)


def _throw_ref(node: Node, kind: str) -> str | None:
    return node.error_ref if kind == "error" else node.escalation_ref


def _catcher_matches(
    kind: str,
    throw_ref: str | None,
    catcher_node: Node,
    definitions: dict[str, ErrorDefinition | EscalationDefinition],
) -> bool:
    if kind not in _triggers(catcher_node):
        return False
    return _refs_match(throw_ref, _throw_ref(catcher_node, kind), definitions)


@default_registry.rule(
    "BPMN-EVENT-011",
    category="event",
    title="Error и Escalation перехватываются выше по иерархии",
    description=(
        "Если EndEvent или IntermediateThrowEvent выбрасывает Error или Escalation, "
        "выше по иерархии должен быть BoundaryEvent или событийный подпроцесс с "
        "тем же кодом или именем."
    ),
)
def event_throw_has_catcher(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    errors: dict[str, ErrorDefinition | EscalationDefinition] = {
        item.id: item for item in context.document.errors
    }
    escalations: dict[str, ErrorDefinition | EscalationDefinition] = {
        item.id: item for item in context.document.escalations
    }
    defs_by_kind = {"error": errors, "escalation": escalations}

    scopes = list(_all_scopes(context.document))
    boundary_by_host: dict[str, list[Node]] = defaultdict(list)
    event_subprocesses: list[tuple[Node, _Scope]] = []
    for scope in scopes:
        for node in scope.nodes:
            if node.type is NodeType.BOUNDARY_EVENT and node.attached_to:
                boundary_by_host[node.attached_to].append(node)
            if _is_subprocess(node) and node.triggered_by_event:
                event_subprocesses.append((node, scope))

    for scope in scopes:
        ancestors: list[Node] = []
        chain_paths: set[tuple[str, ...]] = set()
        current: _Scope | None = scope
        while current is not None:
            chain_paths.add(_scope_path(current))
            if current.owner is not None:
                ancestors.append(current.owner)
            current = current.parent

        for node in scope.nodes:
            if node.type not in {NodeType.END_EVENT, NodeType.INTERMEDIATE_THROW_EVENT}:
                continue
            triggers = set(_triggers(node))
            for kind in ("error", "escalation"):
                if kind not in triggers:
                    continue
                throw_ref = _throw_ref(node, kind)
                definitions = defs_by_kind[kind]
                caught = False
                for ancestor in ancestors:
                    for catcher in boundary_by_host.get(ancestor.id, []):
                        if _catcher_matches(kind, throw_ref, catcher, definitions):
                            caught = True
                            break
                    if caught:
                        break
                if not caught:
                    for event_sub, parent_scope in event_subprocesses:
                        # Событийный подпроцесс ловит события своей области.
                        if _scope_path(parent_scope) not in chain_paths:
                            continue
                        for start in event_sub.nodes:
                            if start.type is not NodeType.START_EVENT:
                                continue
                            if _catcher_matches(kind, throw_ref, start, definitions):
                                caught = True
                                break
                        if caught:
                            break
                if caught:
                    continue
                findings.append(
                    _finding(
                        "BPMN-EVENT-011",
                        f"событие {_label(node)} выбрасывает {kind}, но выше по иерархии "
                        "нет перехватчика с тем же кодом или именем",
                        element_id=node.id,
                        element_name=node.name,
                        hint="добавьте граничное событие или событийный подпроцесс с "
                        f"типом {kind} и тем же кодом/именем",
                    )
                )
    return findings


def _scope_path(scope: _Scope) -> tuple[str, ...]:
    """Путь владельцев области от корня процесса до самой области."""
    owners: list[str] = []
    current: _Scope | None = scope
    while current is not None:
        if current.owner is not None:
            owners.append(current.owner.id)
        current = current.parent
    return tuple(reversed(owners))


@default_registry.rule(
    "BPMN-STRUCT-021",
    category="structure",
    title="Потоки сообщений только между разными пулами",
    description=(
        "MessageFlow соединяет элементы только разных пулов (включая границу "
        "пула). Пунктирный поток внутри одного пула запрещён."
    ),
)
def message_flow_between_pools(context: RuleContext) -> list[Finding]:
    findings: list[Finding] = []
    collaboration = context.document.collaboration
    if collaboration is None or not collaboration.message_flows:
        return findings
    node_process: dict[str, str] = {}
    for process in context.document.processes:
        for node in _walk_nodes(process.nodes):
            node_process[node.id] = process.id
    participant_by_process: dict[str, str] = {}
    participant_ids: set[str] = set()
    for participant in collaboration.participants:
        participant_ids.add(participant.id)
        if participant.process_ref and participant.process_ref not in participant_by_process:
            participant_by_process[participant.process_ref] = participant.id

    def container(ref: str) -> str | None:
        if ref in participant_ids:
            return ref
        process_id = node_process.get(ref)
        if process_id is None:
            return None
        return participant_by_process.get(process_id, process_id)

    for flow in collaboration.message_flows:
        source = container(flow.source_ref)
        target = container(flow.target_ref)
        if source is None or target is None or source != target:
            continue
        findings.append(
            _finding(
                "BPMN-STRUCT-021",
                f"поток сообщений «{flow.name or flow.id}» соединяет элементы одного пула",
                element_id=flow.id,
                element_name=flow.name,
                hint="поток сообщений должен соединять разные пулы",
            )
        )
    return findings


__all__ = [
    "boundary_cancel_transaction",
    "boundary_event_branch",
    "boundary_event_incoming",
    "boundary_event_interrupting",
    "boundary_event_outgoing",
    "event_subprocess_flows",
    "event_subprocess_interrupting_start",
    "event_subprocess_no_boundary",
    "event_subprocess_single_start",
    "event_subprocess_start_trigger",
    "event_subprocess_without_loop",
    "event_throw_has_catcher",
    "link_events_pairing",
    "message_flow_between_pools",
    "multi_instance_source",
    "subprocess_flow_connections",
    "subprocess_has_start_and_end",
    "subprocess_single_lane",
    "subprocess_start_without_trigger",
]
