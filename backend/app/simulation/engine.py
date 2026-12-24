"""Симуляция токена по BPMN-схеме — первый срез этапа 3.

Движок детерминированно проводит токены по последовательным потокам:
стартовые/конечные события, задачи, эксклюзивные, параллельные и инклюзивные
шлюзы. Условия на потоках вычисляются безопасным `evaluate_condition`, без
`eval`. Если условие не задано, ссылается на неизвестную переменную или ни одна
ветка не подошла, прогон останавливается с `decision`: ветку выбирает
пользователь, а повторный запуск получает выбор в `choices`. Таймер события
даёт шаг `waiting` с `wait_ms` (для `timeDuration`), остальные промежуточные
события считаются «ручным шагом» — токен проходит дальше; скрипт-задача
исполняет безопасные присваивания `имя = выражение`, а каждый шаг несёт снимок
переменных после себя.

Подпроцессы: свёрнутый проходит одним шагом и не раскрывается в журнале,
раскрытый (`isExpanded`) входит через внутренние стартовые события и выходит
через внутренние концы на исходящие потоки подпроцесса; вложенность любой
глубины, внутренние узлы видны в журнале и счётчиках, переменные общие.
Граничные события работают у задач и подпроцессов: прерывающее событие
уводит токен по своему потоку, `cancelActivity="false"` запускает параллельную
ветку, не останавливая активность. Таймер даёт шаг `waiting`; событие без
таймера считается сработавшим сразу — в детерминированной симуляции нет
внешнего источника сообщений. Ошибка скрипта ловится ближайшим граничным
событием-ошибкой (`errorEventDefinition`) у задачи или внешнего подпроцесса,
остальные ошибки по-прежнему дают `SimulationError`. В ручном режиме
граничная развилка спрашивается как ветка шлюза: для активности со многими
событиями можно выбрать, какое сработало, или «не сработало» (`choices` по
ключу `id#boundary`).
"""

from __future__ import annotations

import re
from collections import defaultdict, deque
from collections.abc import Mapping
from dataclasses import dataclass
from typing import NoReturn

from app.bpmn.model import BpmnDocument, Flow, LoopType, Node, NodeType
from app.schemas.simulation import (
    SimulationBranch,
    SimulationCycle,
    SimulationDecision,
    SimulationDecisionReason,
    SimulationEventOutcome,
    SimulationReport,
    SimulationStep,
    SimulationStepAction,
    VariableValue,
)
from app.simulation.expressions import (
    ExpressionError,
    MissingVariableError,
    evaluate_condition,
    evaluate_value,
)
from app.simulation.timers import timer_wait_ms


class SimulationError(ValueError):
    """Схему нельзя выполнить: нет старта, тупик, битое выражение."""


class _NeedsChoice(Exception):
    """Внутренний сигнал: прогон ждёт выбора ветки пользователем."""

    def __init__(self, decision: SimulationDecision) -> None:
        super().__init__(decision.node_id)
        self.decision = decision


@dataclass(frozen=True, slots=True)
class _Token:
    node_id: str
    token: int
    from_flow: str | None = None
    #: id подпроцесса, внутри которого сейчас токен; `None` — верхний уровень.
    scope: str | None = None


def _labelled(node: Node) -> str:
    return f"«{node.name or node.id}»"


def _flow_list(flows: list[Flow]) -> str:
    return ", ".join(flow.id for flow in flows)


#: Присваивание в скрипт-задаче: `имя = выражение` из безопасного вычислителя.
_ASSIGNMENT_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$")

#: Значение выбора граничной развилки: ни одно событие не сработало.
BOUNDARY_NONE = "none"


def _boundary_choice_key(node: Node) -> str:
    """Ключ выбора в `choices`: граничная развилка отдельно от потоков задачи."""
    return f"{node.id}#boundary"


class _Runner:
    def __init__(
        self,
        document: BpmnDocument,
        variables: Mapping[str, VariableValue],
        choices: Mapping[str, str | list[str]],
        max_steps: int,
        manual_branches: bool = False,
        manual_cycles: int = 1,
        events: Mapping[str, SimulationEventOutcome] | None = None,
    ) -> None:
        self._document = document
        self._variables = dict(variables)
        self._choices = dict(choices)
        self._events = dict(events or {})
        self._max_steps = max_steps
        self._manual_branches = manual_branches
        self._manual_cycles = manual_cycles
        #: Сколько раз уже применён сохранённый выбор для каждого шлюза.
        self._choice_uses: dict[str, int] = defaultdict(int)
        self._nodes: dict[str, Node] = {node.id: node for node in document.all_nodes()}
        self._flows: dict[str, Flow] = {flow.id: flow for flow in document.all_flows()}
        #: вложенный узел → id подпроцесса, в котором он лежит.
        self._parents: dict[str, str] = {}
        for process in document.processes:
            stack: list[tuple[Node, str | None]] = [(node, None) for node in process.nodes]
            while stack:
                node, parent = stack.pop()
                if parent is not None:
                    self._parents[node.id] = parent
                stack.extend((child, node.id) for child in node.nodes)
        self._boundary: dict[str, list[Node]] = defaultdict(list)
        for node in self._nodes.values():
            if node.type is NodeType.BOUNDARY_EVENT and node.attached_to:
                self._boundary[node.attached_to].append(node)
        self._outgoing: dict[str, list[Flow]] = defaultdict(list)
        self._incoming: dict[str, list[Flow]] = defaultdict(list)
        for flow in self._flows.values():
            self._outgoing[flow.source_ref].append(flow)
            self._incoming[flow.target_ref].append(flow)
        self._queue: deque[_Token] = deque()
        self._steps: list[SimulationStep] = []
        #: Путь каждого токена: (номер шага, id узла) — для диагностики цикла.
        self._token_paths: dict[int, list[tuple[int, str]]] = defaultdict(list)
        self._counts: dict[str, int] = defaultdict(int)
        self._arrivals: dict[str, set[str]] = defaultdict(set)
        #: токены, ожидающие слияния: узел → входящий поток → номер токена.
        self._waiting: dict[str, dict[str, int]] = defaultdict(dict)
        self._next_token = 1
        self._completed = 0
        self._started = 0
        self._blocked_events = 0
        self._decision: SimulationDecision | None = None

    # --- запуск -----------------------------------------------------------

    def run(self) -> SimulationReport:
        starts = [node for node in self._document.nodes() if node.type is NodeType.START_EVENT]
        # Одинокое стартовое событие без исходящего потока — не повод валить
        # весь прогон: если есть рабочие старты, идём по ним, а тупик покажет
        # именно тот путь, который действительно оборвался.
        starts = [
            node
            for node in starts
            if not self._incoming.get(node.id) and self._outgoing.get(node.id)
        ]
        if not starts:
            raise SimulationError("в схеме нет стартового события с исходящим потоком")
        for node in starts:
            self._queue.append(_Token(node.id, self._next_token))
            self._next_token += 1
            self._started += 1

        truncated = False
        try:
            while self._queue:
                # Лимит проверяем до шага: частичный журнал остаётся у клиента,
                # а не превращается в 400 без единого шага диагностики.
                if len(self._steps) >= self._max_steps:
                    truncated = True
                    break
                token = self._queue.popleft()
                self._advance(token)
        except _NeedsChoice as exc:
            self._decision = exc.decision

        return SimulationReport(
            completed=(
                not truncated
                and self._decision is None
                and self._completed > 0
                and not self._queue
                and self._blocked_events == 0
            ),
            steps=self._steps,
            counts=dict(sorted(self._counts.items())),
            tokens_started=self._started,
            tokens_completed=self._completed,
            max_steps=self._max_steps,
            decision=self._decision,
            truncated=truncated,
            cycle=self._detect_cycle() if truncated else None,
        )

    # --- шаг токена -------------------------------------------------------

    def _event_outcome(self, node: Node) -> SimulationEventOutcome | None:
        return self._events.get(node.id)

    def _blocked_event(self, token: _Token, node: Node) -> bool:
        """Событие с исходом «не наступило» останавливает токен на нём."""
        if node.type not in {
            NodeType.START_EVENT,
            NodeType.INTERMEDIATE_CATCH_EVENT,
            NodeType.INTERMEDIATE_THROW_EVENT,
            NodeType.BOUNDARY_EVENT,
        }:
            return False
        outcome = self._event_outcome(node)
        if outcome is None or outcome.occurred:
            return False
        self._log(token, node, "waiting", message="событие не наступило")
        self._counts[node.id] += 1
        self._blocked_events += 1
        return True

    def _event_wait_ms(self, node: Node) -> int | None:
        outcome = self._event_outcome(node)
        return outcome.wait_ms if outcome is not None and outcome.occurred else None

    def _advance(self, token: _Token) -> None:
        node = self._nodes.get(token.node_id)
        if node is None:
            raise SimulationError(f"поток ведёт в неизвестный элемент {token.node_id!r}")

        if self._blocked_event(token, node):
            return

        changed: tuple[str, ...] = ()
        if node.type is NodeType.SCRIPT_TASK and node.script:
            try:
                changed = self._run_script(node)
            except SimulationError as exc:
                if self._handle_script_error(token, node, exc):
                    return
                raise

        if node.type is NodeType.SUB_PROCESS:
            self._enter_subprocess(token, node, changed)
            return

        # Граничные события есть не только у подпроцессов: таймер на задаче
        # тоже должен увести токен (прерывающий) или запустить параллельную
        # ветку (непрерывающий). В ручном режиме сработавшее событие выбирает
        # пользователь — как ветку шлюза.
        boundaries, fired = self._pick_boundary(node)
        if fired is not None and fired.cancel_activity is not False:
            self._log(
                token,
                node,
                "completed",
                message=f"прерван граничным событием {_labelled(fired)}",
                changed=changed,
            )
            self._counts[node.id] += 1
            self._trigger_boundary(token, fired)
            return
        non_interrupting = self._fired_non_interrupting(node, boundaries, fired)

        if node.type is NodeType.END_EVENT and node.terminate:
            self._log(
                token,
                node,
                "completed",
                message="процесс остановлен (terminate)",
                changed=changed,
            )
            self._counts[node.id] += 1
            if token.scope is None:
                self._completed += 1
                self._queue.clear()
                self._waiting.clear()
                self._arrivals.clear()
                self._blocked_events = 0
            else:
                self._queue = deque(item for item in self._queue if item.scope != token.scope)
                self._waiting.clear()
                self._arrivals.clear()
                self._exit_subprocess(token, node)
            return

        incoming = self._incoming.get(node.id, [])
        is_parallel_join = node.type is NodeType.PARALLEL_GATEWAY and len(incoming) > 1
        is_inclusive_join = node.type is NodeType.INCLUSIVE_GATEWAY and len(incoming) > 1
        iterations = 1
        if is_parallel_join:
            arrived = self._arrivals[node.id]
            flow_id = token.from_flow or ""
            arrived.add(flow_id)
            self._waiting[node.id][flow_id] = token.token
            expected = {flow.id for flow in incoming}
            if not expected.issubset(arrived):
                self._log(
                    token,
                    node,
                    "waiting",
                    message=f"ждёт ветки: {_flow_list(incoming)}",
                    changed=changed,
                )
                return
            token = self._merge_token_number(node, token)
            self._log(token, node, "completed", message="ветки синхронизированы", changed=changed)
            self._merge_waiting_tokens(node, token)
            self._arrivals[node.id] = set()
            self._waiting.pop(node.id, None)
        elif is_inclusive_join:
            # Инклюзивное слияние ждёт не все входы, а только те ветки, которые
            # реально запущены и ещё могут дойти: невыбранные условия и ветки,
            # ушедшие в другой конец процесса, не должны блокировать токен.
            flow_id = token.from_flow or ""
            self._waiting[node.id][flow_id] = token.token
            if self._queued_tokens_can_reach(node.id):
                self._log(
                    token,
                    node,
                    "waiting",
                    message="ждёт активные ветки",
                    changed=changed,
                )
                return
            token = self._merge_token_number(node, token)
            self._log(
                token,
                node,
                "completed",
                message="активные ветки сошлись",
                changed=changed,
            )
            self._merge_waiting_tokens(node, token)
            self._waiting.pop(node.id, None)
        elif self._event_wait_ms(node) is not None:
            self._log(
                token,
                node,
                "waiting",
                message="ожидание события",
                wait_ms=self._event_wait_ms(node),
                changed=changed,
            )
        elif node.timer is not None:
            self._log(
                token,
                node,
                "waiting",
                message=f"ожидание таймера: {node.timer.expression}",
                wait_ms=timer_wait_ms(node.timer),
                changed=changed,
            )
        else:
            iterations = self._log_loop_iterations(token, node, changed)
        self._counts[node.id] += iterations
        outgoing = self._outgoing.get(node.id, [])
        # Промежуточное событие-выброс без исходящего потока пользователи часто
        # ставят последним элементом ветки. Считаем его завершением процесса,
        # а не тупиком: иначе симуляция ищет поток у визуально конечного события.
        if node.type is NodeType.END_EVENT or (
            node.type is NodeType.INTERMEDIATE_THROW_EVENT and not outgoing
        ):
            if token.scope is None:
                self._completed += 1
            else:
                self._exit_subprocess(token, node)
            return

        for boundary in non_interrupting:
            self._trigger_boundary(token, boundary, fork=True)

        if not outgoing:
            raise SimulationError(f"тупик: у {_labelled(node)} нет исходящего потока")

        chosen = self._choose_flows(node, outgoing)
        # Параллельный (и неявный) split раздваивает токен: каждой ветке нужен
        # свой номер, иначе на холсте один кружок прыгает между ветками.
        for offset, flow in enumerate(chosen):
            number = token.token
            if len(chosen) > 1 and offset > 0:
                number = self._next_token
                self._next_token += 1
                self._started += 1
            self._queue.append(_Token(flow.target_ref, number, flow.id, token.scope))

    def _loop_iterations(self, node: Node) -> int:
        """Сколько раз исполнить активность с циклом/мультиэкземпляром."""
        if node.loop_type is None:
            return 1
        if node.loop_type in {LoopType.PARALLEL, LoopType.SEQUENTIAL}:
            count = node.loop_cardinality
            if count is None and node.collection:
                value = self._variables.get(node.collection)
                if isinstance(value, (int, float)) and value >= 1:
                    count = min(1000, int(value))
                elif isinstance(value, str):
                    count = len([part for part in value.split(",") if part.strip()]) or None
            return max(1, count or 1)
        if not node.loop_condition:
            return max(1, node.loop_maximum or 1)
        return max(1, node.loop_maximum or 20)

    def _log_loop_iterations(self, token: _Token, node: Node, changed: tuple[str, ...]) -> int:
        """Пишет шаги активности с учётом цикла; возвращает число исполнений."""
        if node.loop_type is None:
            self._log(token, node, "completed", changed=changed)
            return 1
        limit = self._loop_iterations(node)
        executed = 0
        for index in range(limit):
            if index > 0 and node.type is NodeType.SCRIPT_TASK and node.script:
                try:
                    changed = self._run_script(node)
                except SimulationError as exc:
                    if self._handle_script_error(token, node, exc):
                        return index or 1
                    raise
            self._log(token, node, "completed", changed=changed)
            executed += 1
            if node.loop_type is LoopType.STANDARD and node.loop_condition:
                try:
                    if not evaluate_condition(node.loop_condition, self._variables):
                        break
                except ExpressionError as exc:
                    raise SimulationError(f"условие цикла у {_labelled(node)}: {exc}") from exc
                except MissingVariableError:
                    break
        return executed

    # --- подпроцессы ------------------------------------------------------

    def _enter_subprocess(self, token: _Token, node: Node, changed: tuple[str, ...]) -> None:
        boundaries, fired = self._pick_boundary(node)
        if fired is not None and fired.cancel_activity is not False:
            self._log(
                token,
                node,
                "completed",
                message=f"прерван граничным событием {_labelled(fired)}",
                changed=changed,
            )
            self._counts[node.id] += 1
            self._trigger_boundary(token, fired)
            return

        # Неразрушающий таймер запускает параллельную ветку, подпроцесс продолжается.
        non_interrupting = self._fired_non_interrupting(node, boundaries, fired)

        if not node.is_expanded:
            # Свёрнутый подпроцесс — «чёрный ящик»: один шаг без внутренностей.
            self._log(token, node, "completed", changed=changed)
            self._counts[node.id] += 1
            for boundary in non_interrupting:
                self._trigger_boundary(token, boundary, fork=True)
            self._leave_subprocess(token, node, "подпроцесса")
            return

        self._log(token, node, "completed", message="вход в подпроцесс", changed=changed)
        self._counts[node.id] += 1
        for boundary in non_interrupting:
            self._trigger_boundary(token, boundary, fork=True)
        starts = [
            inner
            for inner in node.nodes
            if inner.type is NodeType.START_EVENT and not self._incoming.get(inner.id)
        ]
        if not starts:
            # Пустой раскрытый подпроцесс завершается сразу.
            self._leave_subprocess(token, node, "подпроцесса")
            return
        for start in starts:
            self._queue.append(_Token(start.id, token.token, None, node.id))

    def _exit_subprocess(self, token: _Token, end: Node) -> None:
        """Внутренний конец возвращает токен на исходящие потоки подпроцесса."""
        owner_id = token.scope
        if owner_id is None:
            raise SimulationError(f"внутренний конец {_labelled(end)} вне подпроцесса")
        owner = self._nodes[owner_id]
        self._leave_subprocess(token, owner, "подпроцесса")

    def _leave_subprocess(self, token: _Token, node: Node, what: str) -> None:
        outgoing = self._outgoing.get(node.id, [])
        if not outgoing:
            raise SimulationError(f"тупик: у {what} {_labelled(node)} нет исходящего потока")
        scope = self._parents.get(node.id)
        for flow in outgoing:
            self._queue.append(_Token(flow.target_ref, token.token, flow.id, scope))

    def _handle_script_error(self, token: _Token, node: Node, error: SimulationError) -> bool:
        """Ищет граничное событие-ошибку у задачи, затем у внешних подпроцессов."""
        own = next(
            (item for item in self._boundary.get(node.id, []) if item.error_ref is not None),
            None,
        )
        if own is not None:
            self._log(
                token,
                node,
                "completed",
                message=f"прерван ошибкой: {error}",
            )
            self._counts[node.id] += 1
            self._trigger_boundary(
                token,
                own,
                action="completed",
                message=f"ошибка перехвачена: {error}",
            )
            return True
        scope = token.scope
        while scope is not None:
            owner = self._nodes[scope]
            boundary = next(
                (item for item in self._boundary.get(scope, []) if item.error_ref is not None),
                None,
            )
            if boundary is not None:
                self._log(
                    token,
                    owner,
                    "completed",
                    message=f"прерван ошибкой: {error}",
                )
                self._counts[owner.id] += 1
                self._trigger_boundary(
                    token,
                    boundary,
                    action="completed",
                    message=f"ошибка перехвачена: {error}",
                )
                return True
            scope = self._parents.get(scope)
        return False

    def _pick_boundary(self, node: Node) -> tuple[list[Node], Node | None]:
        """Граничная развилка: сохранённый выбор, ручной вопрос или автоматика.

        Возвращает все не-ошибочные события активности и сработавшее из них;
        `None` — ни одно событие не сработало. В ручном режиме, как у шлюза,
        прогон останавливается и ждёт выбора: какое событие сработало или
        «не сработало», если событий несколько.
        """
        boundaries = [
            item
            for item in self._boundary.get(node.id, [])
            if item.error_ref is None
            and not ((outcome := self._event_outcome(item)) is not None and not outcome.occurred)
        ]
        if not boundaries:
            return boundaries, None

        key = _boundary_choice_key(node)
        choice = self._choices.get(key)
        if choice is not None and (
            not self._manual_branches or self._choice_uses[key] < self._manual_cycles
        ):
            self._choice_uses[key] += 1
            if choice == BOUNDARY_NONE:
                return boundaries, None
            for boundary in boundaries:
                if any(flow.id == choice for flow in self._outgoing.get(boundary.id, [])):
                    return boundaries, boundary
            raise SimulationError(
                f"выбранный поток {choice!r} не исходит из граничного события у {_labelled(node)}"
            )

        if self._manual_branches:
            self._demand_boundary_choice(node, boundaries)

        interrupting = [item for item in boundaries if item.cancel_activity is not False]
        return boundaries, interrupting[0] if interrupting else None

    def _fired_non_interrupting(
        self,
        node: Node,
        boundaries: list[Node],
        fired: Node | None,
    ) -> list[Node]:
        """Непрерывающие события, которые запускают параллельную ветку."""
        if fired is not None:
            return [fired] if fired.cancel_activity is False else []
        # Без ручного режима срабатывают все непрерывающие события. Явный
        # выбор «не сработало» (ручной режим или сохранённый выбор) — ни одного.
        if self._manual_branches or _boundary_choice_key(node) in self._choices:
            return []
        return [item for item in boundaries if item.cancel_activity is False]

    def _demand_boundary_choice(self, node: Node, boundaries: list[Node]) -> None:
        branches: list[SimulationBranch] = []
        for boundary in boundaries:
            outward = self._outgoing.get(boundary.id, [])
            if not outward:
                continue
            flow = outward[0]
            branches.append(
                SimulationBranch(
                    flow_id=flow.id,
                    flow_name=boundary.name,
                    target_id=flow.target_ref,
                    target_name=self._nodes[flow.target_ref].name
                    if flow.target_ref in self._nodes
                    else None,
                    condition=None,
                )
            )
        if not branches:
            return
        branches.append(
            SimulationBranch(
                flow_id=BOUNDARY_NONE,
                flow_name="Не сработало",
                target_id=node.id,
                target_name=node.name,
                condition=None,
            )
        )
        raise _NeedsChoice(
            SimulationDecision(
                node_id=_boundary_choice_key(node),
                node_name=node.name,
                node_type=node.type,
                reason="manual",
                branches=branches,
            )
        )

    def _trigger_boundary(
        self,
        token: _Token,
        boundary: Node,
        *,
        action: SimulationStepAction = "waiting",
        message: str | None = None,
        fork: bool = False,
    ) -> None:
        # Непрерывающее событие не уводит текущий токен, а отводит от него
        # отдельный: обе ветки идут параллельно и видны двумя токенами.
        token_number = token.token
        if fork:
            token_number = self._next_token
            self._next_token += 1
            self._started += 1
        event_wait = self._event_wait_ms(boundary)
        if message is None:
            if event_wait is not None:
                message = "ожидание события"
            elif boundary.timer is not None:
                message = f"ожидание таймера: {boundary.timer.expression}"
            else:
                message = "сработало граничное событие"
        self._append_step(
            token,
            SimulationStep(
                index=len(self._steps) + 1,
                token=token_number,
                node_id=boundary.id,
                node_name=boundary.name,
                node_type=boundary.type,
                action=action,
                message=message,
                wait_ms=event_wait if event_wait is not None else timer_wait_ms(boundary.timer),
                variables=dict(self._variables),
            ),
        )
        self._counts[boundary.id] += 1
        outgoing = self._outgoing.get(boundary.id, [])
        if not outgoing:
            raise SimulationError(
                f"тупик: у граничного события {_labelled(boundary)} нет исходящего потока"
            )
        scope = self._parents.get(boundary.attached_to or "")
        for flow in outgoing:
            self._queue.append(_Token(flow.target_ref, token_number, flow.id, scope))

    def _run_script(self, node: Node) -> tuple[str, ...]:
        """Исполняет присваивания скрипт-задачи и возвращает изменённые имена.

        Это не JS/Groovy-рантайм: поддерживаются только строки `имя = выражение`,
        вычисляемые тем же безопасным парсером, что и условия потоков. Такой
        скрипт может изменить переменные прогона, и состояние видно на каждом шаге.
        """
        if not node.script:
            return ()
        changed: list[str] = []
        for number, raw in enumerate(node.script.splitlines(), start=1):
            line = raw.strip()
            if line == "" or line.startswith("#") or line.startswith("//"):
                continue
            match = _ASSIGNMENT_RE.match(line)
            if match is None:
                raise SimulationError(
                    f"скрипт у {_labelled(node)}, строка {number}: "
                    "поддерживаются только присваивания «имя = выражение»"
                )
            name, expression = match.group(1), match.group(2)
            try:
                self._variables[name] = evaluate_value(expression, self._variables)
            except ExpressionError as exc:
                raise SimulationError(
                    f"скрипт у {_labelled(node)}, строка {number}: {exc}"
                ) from exc
            if name not in changed:
                changed.append(name)
        return tuple(changed)

    def _merge_token_number(self, node: Node, current: _Token) -> _Token:
        """После слияния веток токен всегда получает наименьший номер."""
        numbers = [current.token, *self._waiting.get(node.id, {}).values()]
        smallest = min(numbers)
        if smallest == current.token:
            return current
        return _Token(current.node_id, smallest, current.from_flow, current.scope)

    def _merge_waiting_tokens(self, node: Node, current: _Token) -> None:
        """Помечает ожидавшие токены слитыми в текущий: на холсте они исчезают."""
        for flow_id, waiting_number in list(self._waiting.get(node.id, {}).items()):
            if waiting_number == current.token:
                continue
            waiting = _Token(node.id, waiting_number, flow_id or None, current.scope)
            self._log(waiting, node, "merged", message="ветка объединена")

    def _queued_tokens_can_reach(self, target_id: str) -> bool:
        """Есть ли в очереди токен, которому ещё предстоит дойти до слияния."""
        seen: set[str] = set()

        def reaches(node_id: str) -> bool:
            if node_id == target_id:
                return True
            if node_id in seen:
                return False
            seen.add(node_id)
            return any(reaches(flow.target_ref) for flow in self._outgoing.get(node_id, []))

        return any(reaches(token.node_id) for token in self._queue)

    # --- выбор веток ------------------------------------------------------

    def _choose_flows(self, node: Node, outgoing: list[Flow]) -> list[Flow]:
        # Шлюз-слияние (несколько входов, один выход) не оценивает условия:
        # условия принадлежат разветвлению, а не сходящимся веткам.
        if len(self._incoming.get(node.id, [])) > 1 and len(outgoing) == 1:
            return outgoing
        if node.type is NodeType.PARALLEL_GATEWAY:
            return outgoing

        choice = self._choices.get(node.id)
        # В ручном режиме выбор не зацикливает прогон навсегда: после
        # заданного числа применений снова спрашиваем ветку. Это даёт
        # безопасный выход из петли без увеличения лимита шагов.
        if choice is not None and (
            not self._manual_branches or self._choice_uses[node.id] < self._manual_cycles
        ):
            wanted = choice if isinstance(choice, list) else [choice]
            selected = [flow for flow in outgoing if flow.id in wanted]
            if not selected:
                raise SimulationError(f"выбранный поток {choice!r} не исходит из {_labelled(node)}")
            self._choice_uses[node.id] += 1
            return selected

        # Ручной режим: на разветвлении останавливаемся до вычисления условий,
        # чтобы пользователь сам решил, какая ветка пойдёт. Параллельный шлюз
        # исключён: там токен обязан пройти по всем выходам.
        if (
            self._manual_branches
            and node.type
            in {
                NodeType.EXCLUSIVE_GATEWAY,
                NodeType.INCLUSIVE_GATEWAY,
                NodeType.EVENT_BASED_GATEWAY,
            }
            and len(outgoing) > 1
        ):
            self._demand_choice(
                node,
                outgoing,
                "manual",
                multiple=node.type is NodeType.INCLUSIVE_GATEWAY,
            )

        if node.type is NodeType.EXCLUSIVE_GATEWAY:
            return self._single_branch(node, outgoing)
        if node.type is NodeType.INCLUSIVE_GATEWAY:
            return self._parallel_branches(node, outgoing)
        if node.type is NodeType.EVENT_BASED_GATEWAY:
            # Событийный шлюз ждёт первое событие: без таймеров и сообщений
            # ветку может выбрать только пользователь.
            self._demand_choice(node, outgoing, "no_conditions")
        return self._task_split(node, outgoing)

    def _single_branch(self, node: Node, outgoing: list[Flow]) -> list[Flow]:
        matched, unresolved = self._conditions(node, outgoing)
        if matched:
            return matched[:1]
        if unresolved:
            self._demand_choice(node, outgoing, "variables_missing")
        default = self._fallback_default(node, outgoing)
        if default is not None:
            return [default]
        if any(flow.condition for flow in outgoing):
            self._demand_choice(node, outgoing, "no_match")
        self._demand_choice(node, outgoing, "no_conditions")

    def _parallel_branches(self, node: Node, outgoing: list[Flow]) -> list[Flow]:
        matched, unresolved = self._conditions(node, outgoing)
        if matched:
            return matched
        if unresolved:
            self._demand_choice(node, outgoing, "variables_missing")
        default = self._fallback_default(node, outgoing)
        if default is not None:
            return [default]
        if any(flow.condition for flow in outgoing):
            self._demand_choice(node, outgoing, "no_match")
        self._demand_choice(node, outgoing, "no_conditions")

    def _task_split(self, node: Node, outgoing: list[Flow]) -> list[Flow]:
        """Задача с несколькими выходами — неявный параллельный split."""
        conditional = [flow for flow in outgoing if flow.condition]
        if not conditional:
            return outgoing
        matched, unresolved = self._conditions(node, outgoing)
        if matched:
            return matched
        if unresolved:
            self._demand_choice(node, outgoing, "variables_missing")
        default = self._fallback_default(node, outgoing)
        if default is not None:
            return [default]
        self._demand_choice(node, outgoing, "no_match")

    def _conditions(self, node: Node, outgoing: list[Flow]) -> tuple[list[Flow], bool]:
        """Возвращает сработавшие ветки и признак неизвестной переменной."""
        matched: list[Flow] = []
        unresolved = False
        for flow in outgoing:
            if not flow.condition:
                continue
            try:
                if evaluate_condition(flow.condition, self._variables):
                    matched.append(flow)
            except MissingVariableError:
                unresolved = True
            except ExpressionError as exc:
                raise SimulationError(
                    f"условие потока {flow.id} у {_labelled(node)}: {exc}"
                ) from exc
        return matched, unresolved

    def _fallback_default(self, node: Node, outgoing: list[Flow]) -> Flow | None:
        if node.default_flow:
            for flow in outgoing:
                if flow.id == node.default_flow:
                    return flow
        # Единственный безусловный поток среди условных — фактический default.
        unconditional = [flow for flow in outgoing if not flow.condition]
        if len(unconditional) == 1 and len(unconditional) < len(outgoing):
            return unconditional[0]
        return None

    def _demand_choice(
        self,
        node: Node,
        outgoing: list[Flow],
        reason: SimulationDecisionReason,
        *,
        multiple: bool = False,
    ) -> NoReturn:
        multiple = multiple or node.type is NodeType.INCLUSIVE_GATEWAY
        branches = [
            SimulationBranch(
                flow_id=flow.id,
                flow_name=flow.name,
                target_id=flow.target_ref,
                target_name=self._nodes[flow.target_ref].name
                if flow.target_ref in self._nodes
                else None,
                condition=flow.condition,
            )
            for flow in outgoing
        ]
        raise _NeedsChoice(
            SimulationDecision(
                node_id=node.id,
                node_name=node.name,
                node_type=node.type,
                reason=reason,
                multiple=multiple,
                branches=branches,
            )
        )

    # --- журнал -----------------------------------------------------------

    def _append_step(self, token: _Token, step: SimulationStep) -> None:
        self._steps.append(step)
        self._token_paths[step.token].append((step.index, step.node_id))

    def _log(
        self,
        token: _Token,
        node: Node,
        action: SimulationStepAction,
        message: str | None = None,
        wait_ms: int | None = None,
        changed: tuple[str, ...] = (),
    ) -> None:
        self._append_step(
            token,
            SimulationStep(
                index=len(self._steps) + 1,
                token=token.token,
                node_id=node.id,
                node_name=node.name,
                node_type=node.type,
                action=action,
                flow_id=token.from_flow,
                message=message,
                wait_ms=wait_ms,
                variables=dict(self._variables),
                changed=list(changed),
            ),
        )

    def _detect_cycle(self) -> SimulationCycle | None:
        """Ищет повторяющийся участок пути одного токена.

        Диагностика намеренно консервативная: повтор узла в пути токена — это
        либо задуманный цикл, либо зацикливание. Движок не решает за
        пользователя, а показывает участок и даёт перейти к его началу.
        """
        best: SimulationCycle | None = None
        for visits in self._token_paths.values():
            first_seen: dict[str, int] = {}
            for position, (_, node_id) in enumerate(visits):
                start = first_seen.get(node_id)
                if start is None:
                    first_seen[node_id] = position
                    continue
                length = position - start
                if length <= 0:
                    continue
                occurrences = 1 + (len(visits) - position) // length
                candidate = SimulationCycle(
                    node_ids=[item[1] for item in visits[start : position + 1]],
                    labels=[
                        _labelled(self._nodes[item[1]]) if item[1] in self._nodes else item[1]
                        for item in visits[start : position + 1]
                    ],
                    start_index=visits[start][0],
                    occurrences=max(2, occurrences),
                )
                if best is None or candidate.occurrences > best.occurrences:
                    best = candidate
        return best


def simulate(
    document: BpmnDocument,
    *,
    variables: Mapping[str, VariableValue] | None = None,
    choices: Mapping[str, str | list[str]] | None = None,
    max_steps: int = 500,
    manual_branches: bool = False,
    manual_cycles: int = 1,
    events: Mapping[str, SimulationEventOutcome] | None = None,
) -> SimulationReport:
    """Выполняет схему и возвращает журнал шагов, счётчики и признак завершения.

    Если ветку нельзя выбрать по условиям, отчёт приходит с `decision`:
    пользователь выбирает поток, и прогон повторяется с `choices`.
    """
    if max_steps < 1:
        raise SimulationError("max_steps должен быть положительным")
    return _Runner(
        document,
        variables or {},
        choices or {},
        max_steps,
        manual_branches=manual_branches,
        manual_cycles=manual_cycles,
        events=events,
    ).run()


__all__ = ["SimulationError", "simulate"]
