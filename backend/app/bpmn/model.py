"""Объектная модель подмножества BPMN 2.0.

Модель — это *чтение* диаграммы: она не хранит чужие расширения и не является
источником истины (см. ADR-003). Источник истины — XML, который лежит рядом
в виде `source_xml`.
"""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator


def _empty_to_none(value: str | None) -> str | None:
    """Пустая строка и отсутствие значения для BPMN — одно и то же."""
    return value or None


class NodeType(StrEnum):
    """Типы узлов, которые поддерживаются в v0.1."""

    START_EVENT = "startEvent"
    END_EVENT = "endEvent"
    INTERMEDIATE_CATCH_EVENT = "intermediateCatchEvent"
    INTERMEDIATE_THROW_EVENT = "intermediateThrowEvent"
    BOUNDARY_EVENT = "boundaryEvent"
    TASK = "task"
    USER_TASK = "userTask"
    SERVICE_TASK = "serviceTask"
    SCRIPT_TASK = "scriptTask"
    MANUAL_TASK = "manualTask"
    SEND_TASK = "sendTask"
    RECEIVE_TASK = "receiveTask"
    BUSINESS_RULE_TASK = "businessRuleTask"
    CALL_ACTIVITY = "callActivity"
    EXCLUSIVE_GATEWAY = "exclusiveGateway"
    PARALLEL_GATEWAY = "parallelGateway"
    INCLUSIVE_GATEWAY = "inclusiveGateway"
    EVENT_BASED_GATEWAY = "eventBasedGateway"
    SUB_PROCESS = "subProcess"
    TRANSACTION = "transaction"
    AD_HOC_SUB_PROCESS = "adHocSubProcess"
    CHOREOGRAPHY_TASK = "choreographyTask"
    SUB_CHOREOGRAPHY = "subChoreography"


class LoopType(StrEnum):
    """Вид цикла активности по BPMN."""

    STANDARD = "standard"
    PARALLEL = "parallel"
    SEQUENTIAL = "sequential"


class EventTrigger(StrEnum):
    """Вид определения события (что запускает или перехватывает событие)."""

    MESSAGE = "message"
    TIMER = "timer"
    ERROR = "error"
    ESCALATION = "escalation"
    COMPENSATION = "compensation"
    CONDITIONAL = "conditional"
    SIGNAL = "signal"
    CANCEL = "cancel"
    TERMINATE = "terminate"
    LINK = "link"


class TimerKind(StrEnum):
    """Вид определения таймера по BPMN."""

    DURATION = "timeDuration"
    DATE = "timeDate"
    CYCLE = "timeCycle"


class TimerDefinition(BaseModel):
    """Определение таймера события: длительность, дата или цикл."""

    model_config = ConfigDict(str_strip_whitespace=True, frozen=True)

    kind: TimerKind
    expression: str = Field(min_length=1, max_length=255)


class ErrorDefinition(BaseModel):
    """Корневое `bpmn:error`: ссылка из errorEventDefinition и код."""

    model_config = ConfigDict(str_strip_whitespace=True, frozen=True)

    id: str = Field(min_length=1, max_length=255)
    name: str | None = None
    error_code: str | None = Field(default=None, max_length=255)


class MessageDefinition(BaseModel):
    """Корневое `bpmn:message`, на которое ссылается message flow."""

    model_config = ConfigDict(str_strip_whitespace=True, frozen=True)

    id: str = Field(min_length=1, max_length=255)
    name: str | None = None


class EscalationDefinition(BaseModel):
    """Корневое `bpmn:escalation`: ссылка из escalationEventDefinition и код."""

    model_config = ConfigDict(str_strip_whitespace=True, frozen=True)

    id: str = Field(min_length=1, max_length=255)
    name: str | None = None
    escalation_code: str | None = Field(default=None, max_length=255)


class FlowType(StrEnum):
    SEQUENCE = "sequenceFlow"
    MESSAGE = "messageFlow"
    ASSOCIATION = "association"


class ArtifactType(StrEnum):
    TEXT_ANNOTATION = "textAnnotation"
    GROUP = "group"
    DATA_OBJECT = "dataObject"


class Bounds(BaseModel):
    """Геометрия фигуры (BPMNDI)."""

    model_config = ConfigDict(frozen=True)

    x: float
    y: float
    width: float
    height: float


class Waypoint(BaseModel):
    """Точка излома связи."""

    model_config = ConfigDict(frozen=True)

    x: float
    y: float


class DiagramElement(BaseModel):
    """Общая часть: id, имя, документация."""

    model_config = ConfigDict(str_strip_whitespace=True)

    id: str = Field(min_length=1, max_length=255)
    name: str | None = None
    documentation: str | None = None
    bounds: Bounds | None = None

    @field_validator("documentation")
    @classmethod
    def _documentation_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)


class Node(DiagramElement):
    """Задача, событие, шлюз или подпроцесс."""

    type: NodeType
    attached_to: str | None = None
    cancel_activity: bool | None = None
    is_expanded: bool | None = None
    #: QName по спецификации (tImplementation)
    implementation: str | None = Field(
        default=None, pattern=r"^[A-Za-z_][\w.\-]*(:[A-Za-z_][\w.\-]*)?$"
    )
    script_format: str | None = None
    script: str | None = None
    #: id исходящего потока по умолчанию (`default` у шлюза или активности).
    default_flow: str | None = None
    #: Таймер стартового, промежуточного ловящего или граничного события.
    timer: TimerDefinition | None = None
    #: Ссылка на корневой `bpmn:error` у события-ошибки.
    error_ref: str | None = None
    #: Ссылка на корневой `bpmn:escalation` у события-эскалации.
    escalation_ref: str | None = None
    #: Определения событий: message, timer, error, escalation, compensation,
    #: conditional, signal, cancel, terminate, link. У Multiple их несколько.
    event_triggers: list[str] = Field(default_factory=list)
    #: Событие-подпроцесс (`triggeredByEvent="true"`).
    triggered_by_event: bool = False
    #: Стартовое событие прерывает охватывающий процесс (по умолчанию true).
    is_interrupting: bool | None = None
    #: Параллельный multiple (`parallelMultiple="true"`).
    parallel_multiple: bool = False
    #: Завершающее событие с terminateEventDefinition останавливает процесс.
    terminate: bool = False
    #: Имя linkEventDefinition у события-ссылки.
    link_name: str | None = None
    #: Цикл/мультиэкземпляр активности.
    loop_type: LoopType | None = None
    loop_cardinality: int | None = Field(default=None, ge=1, le=1000)
    loop_cardinality_expression: str | None = None
    loop_maximum: int | None = Field(default=None, ge=1, le=1000)
    loop_condition: str | None = None
    test_before: bool | None = None
    collection: str | None = None
    element_variable: str | None = None
    #: Участники задачи хореографии (`participantRef`).
    participant_refs: list[str] = Field(default_factory=list)
    #: Инициатор задачи хореографии (`initiatingParticipantRef`, обязателен).
    initiating_participant_ref: str | None = None
    #: Ссылки на message flow задачи хореографии (`messageFlowRef`).
    message_flow_refs: list[str] = Field(default_factory=list)
    #: Вложенные элементы раскрытого подпроцесса; у остальных типов пусто.
    nodes: list[Node] = Field(default_factory=list)
    flows: list[Flow] = Field(default_factory=list)

    @field_validator("loop_cardinality_expression")
    @classmethod
    def _cardinality_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)

    @field_validator("script")
    @classmethod
    def _script_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)

    @model_validator(mode="after")
    def _check_type_specifics(self) -> Node:
        if self.type is NodeType.BOUNDARY_EVENT and not self.attached_to:
            msg = "граничному событию нужен attachedToRef"
            raise ValueError(msg)
        if self.type is not NodeType.BOUNDARY_EVENT and self.attached_to:
            msg = "attachedToRef допустим только для граничного события"
            raise ValueError(msg)
        if self.implementation and self.type is not NodeType.SERVICE_TASK:
            msg = "implementation допустим только для сервисной задачи"
            raise ValueError(msg)
        if (self.script or self.script_format) and self.type is not NodeType.SCRIPT_TASK:
            msg = "script допустим только для скрипт-задачи"
            raise ValueError(msg)
        subprocess_types = {
            NodeType.SUB_PROCESS,
            NodeType.TRANSACTION,
            NodeType.AD_HOC_SUB_PROCESS,
            NodeType.SUB_CHOREOGRAPHY,
        }
        if self.is_expanded is not None and self.type not in subprocess_types:
            msg = "isExpanded допустим только для подпроцесса и подхореографии"
            raise ValueError(msg)
        if self.terminate and self.type is not NodeType.END_EVENT:
            msg = "terminateEventDefinition допустим только для завершающего события"
            raise ValueError(msg)
        if self.link_name and self.type not in {
            NodeType.INTERMEDIATE_CATCH_EVENT,
            NodeType.INTERMEDIATE_THROW_EVENT,
        }:
            msg = "linkEventDefinition допустим только для промежуточного события"
            raise ValueError(msg)
        if self.loop_type is not None and self.type not in {
            NodeType.TASK,
            NodeType.USER_TASK,
            NodeType.SERVICE_TASK,
            NodeType.SCRIPT_TASK,
            NodeType.MANUAL_TASK,
            NodeType.SEND_TASK,
            NodeType.RECEIVE_TASK,
            NodeType.BUSINESS_RULE_TASK,
            NodeType.CALL_ACTIVITY,
            NodeType.SUB_PROCESS,
            NodeType.TRANSACTION,
            NodeType.AD_HOC_SUB_PROCESS,
        }:
            msg = "loopCharacteristics допустим только для активности"
        choreography_types = {NodeType.CHOREOGRAPHY_TASK, NodeType.SUB_CHOREOGRAPHY}
        if self.participant_refs and self.type not in choreography_types:
            msg = "participantRef допустим только для элемента хореографии"
            raise ValueError(msg)
        if self.type is NodeType.CHOREOGRAPHY_TASK:
            if len(self.participant_refs) < 2:
                msg = "задаче хореографии нужны минимум два участника"
                raise ValueError(msg)
            if not self.initiating_participant_ref:
                msg = "задаче хореографии нужен initiatingParticipantRef"
                raise ValueError(msg)
        if self.initiating_participant_ref and self.type not in choreography_types:
            msg = "initiatingParticipantRef допустим только для элемента хореографии"
            raise ValueError(msg)
        if self.cancel_activity is not None and self.type is not NodeType.BOUNDARY_EVENT:
            msg = "cancelActivity допустим только для граничного события"
            raise ValueError(msg)
        timer_events = {
            NodeType.START_EVENT,
            NodeType.INTERMEDIATE_CATCH_EVENT,
            NodeType.BOUNDARY_EVENT,
        }
        if self.timer is not None and self.type not in timer_events:
            msg = "таймер допустим только для стартового, промежуточного или граничного события"
            raise ValueError(msg)
        error_events = {
            NodeType.START_EVENT,
            NodeType.END_EVENT,
            NodeType.INTERMEDIATE_CATCH_EVENT,
            NodeType.INTERMEDIATE_THROW_EVENT,
            NodeType.BOUNDARY_EVENT,
        }
        if self.error_ref and self.type not in error_events:
            msg = "errorRef допустим только для события"
            raise ValueError(msg)
        return self


class Flow(DiagramElement):
    """Поток последовательности, сообщения или ассоциация."""

    type: FlowType
    source_ref: str
    target_ref: str
    condition: str | None = None
    #: `messageRef` у message flow: ссылка на корневое `bpmn:message`.
    message_ref: str | None = None
    waypoints: list[Waypoint] = Field(default_factory=list)

    @field_validator("condition")
    @classmethod
    def _condition_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)

    @model_validator(mode="after")
    def _check_condition(self) -> Flow:
        if self.condition and self.type is not FlowType.SEQUENCE:
            msg = "условие допустимо только для потока последовательности"
            raise ValueError(msg)
        if self.name and self.type is FlowType.ASSOCIATION:
            msg = "у ассоциации нет имени по спецификации BPMN"
            raise ValueError(msg)
        return self


class Lane(DiagramElement):
    """Дорожка внутри пула."""

    flow_node_refs: list[str] = Field(default_factory=list)
    child_lanes: list[Lane] = Field(default_factory=list)


class Participant(DiagramElement):
    """Пул: участник коллаборации со ссылкой на процесс."""

    process_ref: str | None = None


class Artifact(DiagramElement):
    """Аннотация, группа или объект данных."""

    type: ArtifactType
    text: str | None = None
    #: QName по спецификации: либо NCName, либо префикс:NCName
    category_value_ref: str | None = Field(
        default=None, pattern=r"^[A-Za-z_][\w.\-]*(:[A-Za-z_][\w.\-]*)?$"
    )

    @field_validator("text")
    @classmethod
    def _text_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)

    @model_validator(mode="after")
    def _check_name(self) -> Artifact:
        # В BPMN имя есть только у объекта данных; аннотация и группа безымянны.
        if self.name and self.type is not ArtifactType.DATA_OBJECT:
            msg = f"у {self.type.value} нет имени по спецификации BPMN"
            raise ValueError(msg)
        return self


class Process(DiagramElement):
    """Процесс со своим набором элементов."""

    is_executable: bool = False
    nodes: list[Node] = Field(default_factory=list)
    flows: list[Flow] = Field(default_factory=list)
    associations: list[Flow] = Field(default_factory=list)
    lanes: list[Lane] = Field(default_factory=list)
    artifacts: list[Artifact] = Field(default_factory=list)
    plane_id: str | None = None
    diagram_id: str | None = None

    def node_ids(self) -> set[str]:
        return {node.id for node in self.nodes}


class Collaboration(BaseModel):
    """Коллаборация: пулы и потоки сообщений между ними."""

    id: str = Field(min_length=1, max_length=255)
    participants: list[Participant] = Field(default_factory=list)
    message_flows: list[Flow] = Field(default_factory=list)
    plane_id: str | None = None
    diagram_id: str | None = None


class Choreography(BaseModel):
    """Хореография: задачи и подхореографии с участниками и message flow.

    Хореография — не процесс: она описывает обмен сообщениями между
    участниками, поэтому живёт отдельно от `processes` и не исполняется
    симулятором.
    """

    id: str = Field(min_length=1, max_length=255)
    name: str | None = None
    participants: list[Participant] = Field(default_factory=list)
    nodes: list[Node] = Field(default_factory=list)
    flows: list[Flow] = Field(default_factory=list)
    message_flows: list[Flow] = Field(default_factory=list)
    plane_id: str | None = None
    diagram_id: str | None = None


class BpmnDocument(BaseModel):
    """Корень: `bpmn:definitions` + то, что нам нужно для работы."""

    model_config = ConfigDict(str_strip_whitespace=True)

    id: str = Field(min_length=1, max_length=255)
    target_namespace: str = "http://bpmn-studio.dev/schema"
    exporter: str | None = None
    processes: list[Process] = Field(default_factory=list)
    choreographies: list[Choreography] = Field(default_factory=list)
    collaboration: Collaboration | None = None
    #: Корневые определения ошибок, на которые ссылаются события.
    errors: list[ErrorDefinition] = Field(default_factory=list)
    #: Корневые определения эскалаций, на которые ссылаются события.
    escalations: list[EscalationDefinition] = Field(default_factory=list)
    #: Корневые сообщения, на которые ссылаются message flow хореографии.
    messages: list[MessageDefinition] = Field(default_factory=list)

    _source_xml: str | None = PrivateAttr(default=None)

    @field_validator("exporter")
    @classmethod
    def _exporter_optional(cls, value: str | None) -> str | None:
        return _empty_to_none(value)

    @property
    def source_xml(self) -> str | None:
        """Исходный XML, если документ получен парсингом."""
        return self._source_xml

    def keep_source(self, xml: str) -> BpmnDocument:
        self._source_xml = xml
        return self

    def __eq__(self, other: object) -> bool:
        """Сравниваем только модель: исходный XML — не часть данных документа.

        Иначе два одинаковых разбора одного файла считались бы разными из-за
        кеша исходника, а тесты round-trip теряют смысл.
        """
        if not isinstance(other, BpmnDocument):
            return NotImplemented
        return self.model_dump() == other.model_dump()

    def detached(self) -> BpmnDocument:
        """Копия без исходного XML: сериализатор построит документ заново."""
        return BpmnDocument.model_validate(self.model_dump())

    def nodes(self) -> list[Node]:
        """Узлы верхнего уровня: элементы внутри подпроцессов сюда не входят."""
        return [node for process in self.processes for node in process.nodes]

    def flows(self) -> list[Flow]:
        """Потоки верхнего уровня: внутренние потоки подпроцессов не входят."""
        return [flow for process in self.processes for flow in process.flows]

    def all_nodes(self) -> list[Node]:
        """Все узлы, включая вложенные в подпроцессы на любую глубину."""
        result: list[Node] = []
        for process in self.processes:
            stack = list(reversed(process.nodes))
            while stack:
                node = stack.pop()
                result.append(node)
                stack.extend(reversed(node.nodes))
        return result

    def all_flows(self) -> list[Flow]:
        """Все потоки, включая внутренние потоки подпроцессов."""
        result: list[Flow] = [flow for process in self.processes for flow in process.flows]
        stack = list(reversed(self.nodes()))
        while stack:
            node = stack.pop()
            result.extend(node.flows)
            stack.extend(reversed(node.nodes))
        return result

    def plane_for(self, element_ref: str) -> tuple[str, str] | None:
        for process in self.processes:
            if process.id == element_ref and process.plane_id and process.diagram_id:
                return process.diagram_id, process.plane_id
        collaboration = self.collaboration
        if (
            collaboration is not None
            and collaboration.id == element_ref
            and collaboration.plane_id
            and collaboration.diagram_id
        ):
            return collaboration.diagram_id, collaboration.plane_id
        return None


# `Node.flows` ссылается на `Flow`, объявленный ниже, — собираем модель после него.
Node.model_rebuild()
