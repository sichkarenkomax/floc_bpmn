"""Контракт симуляции токена (этап 3, первый срез `v0.3`)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.bpmn.model import NodeType

SIMULATION_SCHEMA_VERSION = "1.0"

type VariableValue = bool | int | float | str

SimulationStepAction = Literal["completed", "waiting", "merged"]

SimulationDecisionReason = Literal["manual", "no_conditions", "variables_missing", "no_match"]


class SimulationEventOutcome(BaseModel):
    """Исход события в прогоне: наступило и сколько ждать, мс."""

    model_config = ConfigDict(extra="forbid")

    occurred: bool = True
    wait_ms: int | None = Field(default=None, ge=0)


class SimulationRequest(BaseModel):
    """Переменные процесса, ручной выбор ветвей и предел шагов."""

    model_config = ConfigDict(extra="forbid")

    variables: dict[str, VariableValue] = Field(default_factory=dict)
    #: id события → исход (не наступило / ожидание в мс).
    events: dict[str, SimulationEventOutcome] = Field(default_factory=dict)
    #: id шлюза → id исходящего потока (или нескольких для инклюзивного
    #: шлюза): выбор пользователя там, где условие не задано или его нельзя
    #: вычислить.
    choices: dict[str, str | list[str]] = Field(default_factory=dict)
    max_steps: int = Field(default=500, ge=1, le=5000)
    #: Останавливаться на каждом разветвлении и ждать выбора ветки в панели,
    #: даже если условие позволяет выбрать её автоматически.
    manual_branches: bool = False
    #: Сколько раз подряд применять ручной выбор к одному шлюзу, прежде чем
    #: снова спросить ветку. Так цикл в ручном режиме не упирается в лимит шагов.
    manual_cycles: int = Field(default=1, ge=1, le=100)


class SimulationStep(BaseModel):
    """Один шаг токена: элемент, действие и входящий поток."""

    model_config = ConfigDict(extra="forbid")

    index: int = Field(ge=1)
    token: int = Field(ge=1)
    node_id: str = Field(min_length=1, max_length=255)
    node_name: str | None = None
    node_type: NodeType
    action: SimulationStepAction
    flow_id: str | None = None
    message: str | None = None
    #: Сколько симуляция ждёт на таймере (`timeDuration`), мс.
    wait_ms: int | None = Field(default=None, ge=0)
    #: Значения переменных после шага — состояние на этом шаге.
    variables: dict[str, VariableValue] = Field(default_factory=dict)
    #: Имена переменных, которые изменил этот шаг (скрипт-задача).
    changed: list[str] = Field(default_factory=list)


class SimulationBranch(BaseModel):
    """Вариант ветки, который предлагается выбрать вручную."""

    model_config = ConfigDict(extra="forbid")

    flow_id: str = Field(min_length=1, max_length=255)
    flow_name: str | None = None
    target_id: str = Field(min_length=1, max_length=255)
    target_name: str | None = None
    condition: str | None = None


class SimulationDecision(BaseModel):
    """Прогон остановлен на шлюзе: ветку выбирает пользователь."""

    model_config = ConfigDict(extra="forbid")

    node_id: str = Field(min_length=1, max_length=255)
    node_name: str | None = None
    node_type: NodeType
    #: `no_conditions` — условия не заданы, `variables_missing` — переменных нет,
    #: `no_match` — ни одно условие не истинно.
    reason: SimulationDecisionReason
    #: Можно выбрать несколько исходящих потоков (инклюзивный шлюз).
    multiple: bool = False
    branches: list[SimulationBranch] = Field(min_length=1)


class SimulationCycle(BaseModel):
    """Повторяющийся участок пути токена — безопасная подсказка о цикле.

    Это не утверждение об ошибке схемы: цикл может быть задуман. Движок лишь
    показывает, где токен ходит по кругу, чтобы лимит шагов не был тупиком.
    """

    model_config = ConfigDict(extra="forbid")

    #: Узлы цикла в порядке прохождения; последний совпадает с первым.
    node_ids: list[str] = Field(min_length=2)
    labels: list[str] = Field(min_length=2)
    #: Номер шага, с которого начинается показанный участок.
    start_index: int = Field(ge=1)
    #: Сколько раз участок успел повториться в журнале.
    occurrences: int = Field(ge=2)


class SimulationReport(BaseModel):
    """Результат прогона; ошибки структуры приходят как 400, а не как отчёт."""

    model_config = ConfigDict(extra="forbid")

    schema_version: str = Field(default=SIMULATION_SCHEMA_VERSION, min_length=1, max_length=20)
    completed: bool
    steps: list[SimulationStep]
    #: Сколько раз токен входил в элемент — основа heatmap узких мест.
    counts: dict[str, int] = Field(default_factory=dict)
    tokens_started: int = Field(ge=0)
    tokens_completed: int = Field(ge=0)
    max_steps: int = Field(ge=1)
    #: Если задано, прогон ждёт ручного выбора ветки и продолжается с `choices`.
    decision: SimulationDecision | None = None
    #: Движок остановился на `max_steps`, не пройдя очередь токенов.
    truncated: bool = False
    #: Если прогон упирался в лимит, здесь повторяющийся участок пути.
    cycle: SimulationCycle | None = None


class SimulationRunCreate(SimulationRequest):
    """Прогон, который нужно сохранить: входные данные без отчёта."""


class SimulationRunRead(BaseModel):
    """Сохранённый прогон вместе с полученным отчётом."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    diagram_id: str
    version_id: str | None = None
    variables: dict[str, VariableValue] = Field(default_factory=dict)
    choices: dict[str, str | list[str]] = Field(default_factory=dict)
    report: SimulationReport
    created_at: datetime


class TestCaseCreate(BaseModel):
    """Тест-кейс: имя, входные данные и ожидаемый результат."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=255)
    variables: dict[str, VariableValue] = Field(default_factory=dict)
    choices: dict[str, str | list[str]] = Field(default_factory=dict)
    expected_steps: list[str] = Field(default_factory=list, max_length=5000)
    expected_variables: dict[str, VariableValue] = Field(default_factory=dict)


class TestCaseUpdate(BaseModel):
    """Частичное изменение тест-кейса; не переданные поля не меняются."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=255)
    variables: dict[str, VariableValue] | None = None
    choices: dict[str, str | list[str]] | None = None
    expected_steps: list[str] | None = Field(default=None, max_length=5000)
    expected_variables: dict[str, VariableValue] | None = None
    #: Перепривязать кейс к другой версии XML.
    version_id: str | None = Field(default=None, max_length=36)


class TestCaseRead(BaseModel):
    """Сохранённый тест-кейс."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    diagram_id: str
    name: str
    version_id: str | None = None
    variables: dict[str, VariableValue] = Field(default_factory=dict)
    choices: dict[str, str | list[str]] = Field(default_factory=dict)
    expected_steps: list[str] = Field(default_factory=list)
    expected_variables: dict[str, VariableValue] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class StepDiff(BaseModel):
    """Расхождение шага: какой элемент ожидали и какой прошёл."""

    index: int = Field(ge=0)
    expected: str | None = None
    actual: str | None = None


class VariableDiff(BaseModel):
    """Расхождение значения переменной после прогона."""

    name: str
    expected: VariableValue | None = None
    actual: VariableValue | None = None


class TestCaseResult(BaseModel):
    """Результат запуска тест-кейса: pass/fail и различия."""

    passed: bool
    report: SimulationReport
    step_diffs: list[StepDiff] = Field(default_factory=list)
    variable_diffs: list[VariableDiff] = Field(default_factory=list)


__all__ = [
    "SIMULATION_SCHEMA_VERSION",
    "SimulationBranch",
    "SimulationCycle",
    "SimulationDecision",
    "SimulationDecisionReason",
    "SimulationReport",
    "SimulationRequest",
    "SimulationRunCreate",
    "SimulationRunRead",
    "SimulationStep",
    "SimulationStepAction",
    "StepDiff",
    "TestCaseCreate",
    "TestCaseRead",
    "TestCaseUpdate",
    "TestCaseResult",
    "VariableDiff",
    "VariableValue",
]
