"""Симуляция токена: выражения, шлюзы и API (этап 3, `v0.3`)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from app.bpmn import BpmnDocument, parse_bpmn, serialize_bpmn
from app.bpmn.model import TimerDefinition, TimerKind
from app.schemas.simulation import SimulationEventOutcome
from app.simulation import ExpressionError, SimulationError, evaluate_condition, simulate
from app.simulation.expressions import ExpressionError as ExpressionErrorDirect
from app.simulation.expressions import evaluate_value
from app.simulation.timers import parse_duration_ms, timer_wait_ms
from httpx import AsyncClient

API = "/api/v1"
FIXTURES = Path(__file__).parent / "fixtures" / "bpmn"

NS = (
    'xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" '
    'xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" '
    'xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" '
    'xmlns:di="http://www.omg.org/spec/DD/20100524/DI"'
)


def xml(body: str) -> str:
    return (
        f'<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<bpmn:definitions {NS} id="D" targetNamespace="http://bpmn-studio.dev/test">'
        f"{body}</bpmn:definitions>"
    )


def document(body: str) -> BpmnDocument:
    return parse_bpmn(xml(body))


def linear_body() -> str:
    return """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="Task" name="Согласовать"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:userTask>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Task" />
    <bpmn:sequenceFlow id="F2" sourceRef="Task" targetRef="End" />
  </bpmn:process>"""


def exclusive_body() -> str:
    return """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:exclusiveGateway id="Split" name="Сумма" default="FHigh">
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>FLow</bpmn:outgoing>
      <bpmn:outgoing>FHigh</bpmn:outgoing>
    </bpmn:exclusiveGateway>
    <bpmn:task id="Low" name="Малая"><bpmn:incoming>FLow</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="High" name="Большая"><bpmn:incoming>FHigh</bpmn:incoming>
      <bpmn:outgoing>F3</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming>
      <bpmn:incoming>F3</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FLow" sourceRef="Split" targetRef="Low">
      <bpmn:conditionExpression>amount &lt; 1000</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="FHigh" sourceRef="Split" targetRef="High" />
    <bpmn:sequenceFlow id="F2" sourceRef="Low" targetRef="End" />
    <bpmn:sequenceFlow id="F3" sourceRef="High" targetRef="End" />
  </bpmn:process>"""


def parallel_body() -> str:
    return """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:parallelGateway id="Split"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>FA</bpmn:outgoing>
      <bpmn:outgoing>FB</bpmn:outgoing></bpmn:parallelGateway>
    <bpmn:task id="A"><bpmn:incoming>FA</bpmn:incoming>
      <bpmn:outgoing>FA2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="B"><bpmn:incoming>FB</bpmn:incoming>
      <bpmn:outgoing>FB2</bpmn:outgoing></bpmn:task>
    <bpmn:parallelGateway id="Join"><bpmn:incoming>FA2</bpmn:incoming>
      <bpmn:incoming>FB2</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:parallelGateway>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FA" sourceRef="Split" targetRef="A" />
    <bpmn:sequenceFlow id="FB" sourceRef="Split" targetRef="B" />
    <bpmn:sequenceFlow id="FA2" sourceRef="A" targetRef="Join" />
    <bpmn:sequenceFlow id="FB2" sourceRef="B" targetRef="Join" />
    <bpmn:sequenceFlow id="F2" sourceRef="Join" targetRef="End" />
  </bpmn:process>"""


# --- выражения -------------------------------------------------------------


def test_expression_precedence_and_variables() -> None:
    assert evaluate_condition("amount < 1000 && status == 'new'", {"amount": 500, "status": "new"})
    assert not evaluate_condition(
        "amount >= 1000 || !(status == 'new')", {"amount": 500, "status": "new"}
    )
    assert evaluate_condition("(1 + 2) * 3 == 9", {})
    assert evaluate_condition("rate / 2 > 0.4", {"rate": 1})


def test_evaluate_value_returns_typed_result() -> None:
    assert evaluate_value("amount + 500", {"amount": 1000}) == 1500
    assert evaluate_value("amount > 1000", {"amount": 1000}) is False
    assert evaluate_value("status == 'new' && !vip", {"status": "new", "vip": False}) is True


def test_expression_rejects_code_and_missing_variables() -> None:
    with pytest.raises(ExpressionError):
        evaluate_condition("__import__('os')", {})
    with pytest.raises(ExpressionError, match="не задана"):
        evaluate_condition("missing > 1", {})
    with pytest.raises(ExpressionError, match="деление на ноль"):
        evaluate_condition("1 / 0", {})
    assert ExpressionError is ExpressionErrorDirect


# --- движок ----------------------------------------------------------------


def test_linear_process_runs_to_end() -> None:
    report = simulate(document(linear_body()))
    assert report.completed
    assert [step.node_id for step in report.steps] == ["Start", "Task", "End"]
    assert [step.index for step in report.steps] == [1, 2, 3]
    assert report.counts == {"Start": 1, "Task": 1, "End": 1}
    assert report.tokens_started == report.tokens_completed == 1


def inclusive_body() -> str:
    return """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:inclusiveGateway id="Split"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>FA</bpmn:outgoing>
      <bpmn:outgoing>FB</bpmn:outgoing></bpmn:inclusiveGateway>
    <bpmn:task id="A"><bpmn:incoming>FA</bpmn:incoming>
      <bpmn:outgoing>FA2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="B"><bpmn:incoming>FB</bpmn:incoming>
      <bpmn:outgoing>FB2</bpmn:outgoing></bpmn:task>
    <bpmn:inclusiveGateway id="Join"><bpmn:incoming>FA2</bpmn:incoming>
      <bpmn:incoming>FB2</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:inclusiveGateway>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FA" sourceRef="Split" targetRef="A">
      <bpmn:conditionExpression>ok == true</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="FB" sourceRef="Split" targetRef="B">
      <bpmn:conditionExpression>vip == true</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="FA2" sourceRef="A" targetRef="Join" />
    <bpmn:sequenceFlow id="FB2" sourceRef="B" targetRef="Join" />
    <bpmn:sequenceFlow id="F2" sourceRef="Join" targetRef="End" />
  </bpmn:process>"""


def test_exclusive_gateway_uses_condition_and_default() -> None:
    low = simulate(document(exclusive_body()), variables={"amount": 10})
    assert low.completed
    assert "Low" in low.counts and "High" not in low.counts

    high = simulate(document(exclusive_body()), variables={"amount": 5000})
    assert high.completed
    assert "High" in high.counts and "Low" not in high.counts


def test_manual_branches_stop_even_when_condition_matches() -> None:
    report = simulate(document(exclusive_body()), variables={"amount": 10}, manual_branches=True)

    assert report.completed is False
    assert report.decision is not None
    assert report.decision.reason == "manual"
    assert {branch.flow_id for branch in report.decision.branches} == {"FLow", "FHigh"}

    chosen = simulate(
        document(exclusive_body()),
        variables={"amount": 10},
        choices={"Split": "FHigh"},
        manual_branches=True,
    )
    assert chosen.completed
    assert "High" in chosen.counts


def test_manual_cycles_ask_again_after_limit() -> None:
    body = """
  <bpmn:process id="P">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:exclusiveGateway id="Split" name="Повторить?">
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:incoming>FA</bpmn:incoming>
      <bpmn:outgoing>FBack</bpmn:outgoing>
      <bpmn:outgoing>FEnd</bpmn:outgoing>
    </bpmn:exclusiveGateway>
    <bpmn:task id="A"><bpmn:incoming>FBack</bpmn:incoming>
      <bpmn:outgoing>FA</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End"><bpmn:incoming>FEnd</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FBack" sourceRef="Split" targetRef="A" />
    <bpmn:sequenceFlow id="FEnd" sourceRef="Split" targetRef="End" />
    <bpmn:sequenceFlow id="FA" sourceRef="A" targetRef="Split" />
  </bpmn:process>"""

    once = simulate(
        document(body),
        choices={"Split": "FBack"},
        manual_branches=True,
        manual_cycles=1,
    )
    assert once.completed is False
    assert once.decision is not None
    assert once.decision.reason == "manual"
    assert [step.node_id for step in once.steps] == ["Start", "Split", "A", "Split"]

    twice = simulate(
        document(body),
        choices={"Split": "FBack"},
        manual_branches=True,
        manual_cycles=2,
    )
    assert twice.decision is not None
    assert [step.node_id for step in twice.steps] == [
        "Start",
        "Split",
        "A",
        "Split",
        "A",
        "Split",
    ]


def script_body(script: str) -> str:
    return f"""
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:scriptTask id="Prepare" name="Подготовить" scriptFormat="python">
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing>
      <bpmn:script>{script}</bpmn:script>
    </bpmn:scriptTask>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Prepare" />
    <bpmn:sequenceFlow id="F2" sourceRef="Prepare" targetRef="End" />
  </bpmn:process>"""


def test_script_task_updates_variables_and_snapshots_steps() -> None:
    body = script_body(
        "amount = amount + 500\n# комментарий\napproved = amount &gt; 1000\nnote = 'готово'"
    )
    report = simulate(document(body), variables={"amount": 700})

    assert report.completed
    start, prepare, end = report.steps
    assert start.variables == {"amount": 700}
    assert prepare.changed == ["amount", "approved", "note"]
    assert prepare.variables == {"amount": 1200, "approved": True, "note": "готово"}
    assert end.variables == prepare.variables
    assert end.changed == []


def test_script_task_condition_sees_updated_variable() -> None:
    body = script_body("approved = amount &gt; 1000").replace(
        '<bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>',
        '<bpmn:exclusiveGateway id="Check" default="FNo">'
        "<bpmn:incoming>F2</bpmn:incoming>"
        "<bpmn:outgoing>FYes</bpmn:outgoing>"
        "<bpmn:outgoing>FNo</bpmn:outgoing></bpmn:exclusiveGateway>"
        '<bpmn:task id="Yes"><bpmn:incoming>FYes</bpmn:incoming>'
        "<bpmn:outgoing>F3</bpmn:outgoing></bpmn:task>"
        '<bpmn:task id="No"><bpmn:incoming>FNo</bpmn:incoming>'
        "<bpmn:outgoing>F4</bpmn:outgoing></bpmn:task>"
        '<bpmn:endEvent id="End"><bpmn:incoming>F3</bpmn:incoming>'
        "<bpmn:incoming>F4</bpmn:incoming></bpmn:endEvent>",
    )
    body = body.replace(
        '<bpmn:sequenceFlow id="F2" sourceRef="Prepare" targetRef="End" />',
        '<bpmn:sequenceFlow id="F2" sourceRef="Prepare" targetRef="Check" />'
        '<bpmn:sequenceFlow id="FYes" sourceRef="Check" targetRef="Yes">'
        "<bpmn:conditionExpression>approved == true</bpmn:conditionExpression>"
        "</bpmn:sequenceFlow>"
        '<bpmn:sequenceFlow id="FNo" sourceRef="Check" targetRef="No" />'
        '<bpmn:sequenceFlow id="F3" sourceRef="Yes" targetRef="End" />'
        '<bpmn:sequenceFlow id="F4" sourceRef="No" targetRef="End" />',
    )

    big = simulate(document(body), variables={"amount": 5000})
    assert big.completed
    assert "Yes" in big.counts and "No" not in big.counts

    small = simulate(document(body), variables={"amount": 10})
    assert small.completed
    assert "No" in small.counts and "Yes" not in small.counts


def test_script_task_rejects_unsupported_code() -> None:
    with pytest.raises(SimulationError, match="строка 2.*присваивания"):
        simulate(document(script_body("ok = true\nimport os")))
    with pytest.raises(SimulationError, match="строка 1.*не задана"):
        simulate(document(script_body("amount = missing + 1")))


def subprocess_body(
    *,
    expanded: bool = True,
    boundary: bool = False,
    nested_script: str | None = None,
) -> str:
    inner = """
      <bpmn:startEvent id="SubStart"><bpmn:outgoing>SF1</bpmn:outgoing></bpmn:startEvent>
      <bpmn:task id="SubTask" name="Сверить">
        <bpmn:incoming>SF1</bpmn:incoming>
        <bpmn:outgoing>SF2</bpmn:outgoing></bpmn:task>
      <bpmn:endEvent id="SubEnd"><bpmn:incoming>SF2</bpmn:incoming></bpmn:endEvent>
      <bpmn:sequenceFlow id="SF1" sourceRef="SubStart" targetRef="SubTask" />
      <bpmn:sequenceFlow id="SF2" sourceRef="SubTask" targetRef="SubEnd" />"""
    if nested_script is not None:
        inner = f"""
      <bpmn:startEvent id="SubStart"><bpmn:outgoing>SF1</bpmn:outgoing></bpmn:startEvent>
      <bpmn:subProcess id="Inner" name="Глубже">
        <bpmn:incoming>SF1</bpmn:incoming>
        <bpmn:outgoing>SF2</bpmn:outgoing>
        <bpmn:startEvent id="DeepStart"><bpmn:outgoing>DF1</bpmn:outgoing></bpmn:startEvent>
        <bpmn:scriptTask id="DeepTask" name="Посчитать" scriptFormat="python">
          <bpmn:incoming>DF1</bpmn:incoming>
          <bpmn:outgoing>DF2</bpmn:outgoing>
          <bpmn:script>{nested_script}</bpmn:script>
        </bpmn:scriptTask>
        <bpmn:endEvent id="DeepEnd"><bpmn:incoming>DF2</bpmn:incoming></bpmn:endEvent>
        <bpmn:sequenceFlow id="DF1" sourceRef="DeepStart" targetRef="DeepTask" />
        <bpmn:sequenceFlow id="DF2" sourceRef="DeepTask" targetRef="DeepEnd" />
      </bpmn:subProcess>
      <bpmn:endEvent id="SubEnd"><bpmn:incoming>SF2</bpmn:incoming></bpmn:endEvent>
      <bpmn:sequenceFlow id="SF1" sourceRef="SubStart" targetRef="Inner" />
      <bpmn:sequenceFlow id="SF2" sourceRef="Inner" targetRef="SubEnd" />"""
    boundary_xml = (
        """
      <bpmn:boundaryEvent id="Timeout" name="Просрочено" attachedToRef="Sub">
        <bpmn:outgoing>BF</bpmn:outgoing>
        <bpmn:timerEventDefinition><bpmn:timeDuration>PT5M</bpmn:timeDuration>
        </bpmn:timerEventDefinition>
      </bpmn:boundaryEvent>
      <bpmn:task id="Late" name="Эскалация">
        <bpmn:incoming>BF</bpmn:incoming>
        <bpmn:outgoing>BF2</bpmn:outgoing></bpmn:task>
      <bpmn:sequenceFlow id="BF" sourceRef="Timeout" targetRef="Late" />
      <bpmn:sequenceFlow id="BF2" sourceRef="Late" targetRef="End" />"""
        if boundary
        else ""
    )
    shape = ""
    if expanded:
        shape += (
            '<bpmndi:BPMNShape id="Sub_di" bpmnElement="Sub" isExpanded="true">'
            '<dc:Bounds x="200" y="80" width="400" height="200" />'
            "</bpmndi:BPMNShape>"
        )
    if nested_script is not None:
        shape += (
            '<bpmndi:BPMNShape id="Inner_di" bpmnElement="Inner" isExpanded="true">'
            '<dc:Bounds x="240" y="120" width="240" height="120" />'
            "</bpmndi:BPMNShape>"
        )
    return f"""
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:subProcess id="Sub" name="Проверка">
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing>{inner}
    </bpmn:subProcess>{boundary_xml}
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Sub" />
    <bpmn:sequenceFlow id="F2" sourceRef="Sub" targetRef="End" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1">
    <bpmndi:BPMNPlane id="Plane_1" bpmnElement="P">{shape}</bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>"""


def test_expanded_subprocess_runs_inner_nodes() -> None:
    report = simulate(document(subprocess_body(expanded=True)))

    assert report.completed
    assert [step.node_id for step in report.steps] == [
        "Start",
        "Sub",
        "SubStart",
        "SubTask",
        "SubEnd",
        "End",
    ]
    assert report.counts == {
        "Start": 1,
        "Sub": 1,
        "SubStart": 1,
        "SubTask": 1,
        "SubEnd": 1,
        "End": 1,
    }
    assert report.tokens_started == report.tokens_completed == 1


def test_collapsed_subprocess_is_a_single_step() -> None:
    report = simulate(document(subprocess_body(expanded=False)))

    assert report.completed
    assert [step.node_id for step in report.steps] == ["Start", "Sub", "End"]
    assert "SubTask" not in report.counts and "SubEnd" not in report.counts


def test_boundary_timer_interrupts_subprocess() -> None:
    report = simulate(document(subprocess_body(expanded=True, boundary=True)))

    assert report.completed
    assert [step.node_id for step in report.steps] == ["Start", "Sub", "Timeout", "Late", "End"]
    assert "SubTask" not in report.counts
    timeout = next(step for step in report.steps if step.node_id == "Timeout")
    assert timeout.action == "waiting"
    assert timeout.wait_ms == 300_000
    assert "прерван" in (report.steps[1].message or "")


def test_non_interrupting_boundary_timer_runs_in_parallel() -> None:
    body = subprocess_body(expanded=True, boundary=True).replace(
        'attachedToRef="Sub">', 'attachedToRef="Sub" cancelActivity="false">'
    )
    report = simulate(document(body))

    assert report.completed
    ids = [step.node_id for step in report.steps]
    assert "SubTask" in ids and "Late" in ids
    assert report.counts["SubTask"] == 1
    assert report.counts["Late"] == 1
    assert report.tokens_completed == 2
    assert report.tokens_started == 2
    timeout = next(step for step in report.steps if step.node_id == "Timeout")
    assert timeout.wait_ms == 300_000
    # Непрерывающее событие отводит отдельный токен: подпроцесс идёт своим.
    assert timeout.token != next(step for step in report.steps if step.node_id == "Sub").token


def task_boundary_body(*, interrupting: bool = True) -> str:
    cancel = "true" if interrupting else "false"
    return f"""
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="Task" name="Ждать">
      <bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing>
    </bpmn:task>
    <bpmn:boundaryEvent id="Timeout" name="Просрочено"
      attachedToRef="Task" cancelActivity="{cancel}">
      <bpmn:outgoing>BF</bpmn:outgoing>
      <bpmn:timerEventDefinition><bpmn:timeDuration>PT5M</bpmn:timeDuration>
      </bpmn:timerEventDefinition>
    </bpmn:boundaryEvent>
    <bpmn:task id="Late" name="Эскалация">
      <bpmn:incoming>BF</bpmn:incoming><bpmn:outgoing>BF2</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End">
      <bpmn:incoming>F2</bpmn:incoming><bpmn:incoming>BF2</bpmn:incoming>
    </bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Task" />
    <bpmn:sequenceFlow id="F2" sourceRef="Task" targetRef="End" />
    <bpmn:sequenceFlow id="BF" sourceRef="Timeout" targetRef="Late" />
    <bpmn:sequenceFlow id="BF2" sourceRef="Late" targetRef="End" />
  </bpmn:process>"""


def test_boundary_timer_on_task_interrupts_task() -> None:
    report = simulate(document(task_boundary_body()))

    assert report.completed
    assert [step.node_id for step in report.steps] == ["Start", "Task", "Timeout", "Late", "End"]
    assert report.counts["Task"] == 1
    assert "прерван" in (report.steps[1].message or "")


def test_non_interrupting_boundary_timer_on_task_runs_both_paths() -> None:
    report = simulate(document(task_boundary_body(interrupting=False)))

    assert report.completed
    ids = [step.node_id for step in report.steps]
    assert ids[:4] == ["Start", "Task", "Timeout", "Late"]
    assert report.counts["Task"] == 1
    assert report.counts["Late"] == 1
    assert report.counts["End"] == 2
    assert report.tokens_completed == 2
    assert report.tokens_started == 2
    task = next(step for step in report.steps if step.node_id == "Task")
    late = next(step for step in report.steps if step.node_id == "Late")
    assert late.token != task.token
    ends = [step.token for step in report.steps if step.node_id == "End"]
    assert sorted(ends) == [task.token, late.token]


def multi_boundary_body() -> str:
    return """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="Task" name="Ждать">
      <bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing>
    </bpmn:task>
    <bpmn:boundaryEvent id="Timeout" name="Просрочено" attachedToRef="Task">
      <bpmn:outgoing>BF</bpmn:outgoing>
      <bpmn:timerEventDefinition><bpmn:timeDuration>PT5M</bpmn:timeDuration>
      </bpmn:timerEventDefinition>
    </bpmn:boundaryEvent>
    <bpmn:boundaryEvent id="Reminder" name="Напоминание" attachedToRef="Task"
      cancelActivity="false">
      <bpmn:outgoing>RF</bpmn:outgoing>
      <bpmn:timerEventDefinition><bpmn:timeDuration>PT1M</bpmn:timeDuration>
      </bpmn:timerEventDefinition>
    </bpmn:boundaryEvent>
    <bpmn:task id="Late" name="Эскалация">
      <bpmn:incoming>BF</bpmn:incoming><bpmn:outgoing>BF2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="Remind" name="Напомнить">
      <bpmn:incoming>RF</bpmn:incoming><bpmn:outgoing>RF2</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End">
      <bpmn:incoming>F2</bpmn:incoming><bpmn:incoming>BF2</bpmn:incoming>
      <bpmn:incoming>RF2</bpmn:incoming>
    </bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Task" />
    <bpmn:sequenceFlow id="F2" sourceRef="Task" targetRef="End" />
    <bpmn:sequenceFlow id="BF" sourceRef="Timeout" targetRef="Late" />
    <bpmn:sequenceFlow id="BF2" sourceRef="Late" targetRef="End" />
    <bpmn:sequenceFlow id="RF" sourceRef="Reminder" targetRef="Remind" />
    <bpmn:sequenceFlow id="RF2" sourceRef="Remind" targetRef="End" />
  </bpmn:process>"""


def test_manual_mode_offers_each_boundary_event() -> None:
    report = simulate(document(multi_boundary_body()), manual_branches=True)

    assert not report.completed
    assert report.decision is not None
    assert report.decision.node_id == "Task#boundary"
    assert report.decision.reason == "manual"
    assert [branch.flow_id for branch in report.decision.branches] == [
        "BF",
        "RF",
        "none",
    ]
    assert [branch.flow_name for branch in report.decision.branches] == [
        "Просрочено",
        "Напоминание",
        "Не сработало",
    ]


def test_manual_boundary_none_skips_event() -> None:
    report = simulate(
        document(multi_boundary_body()),
        manual_branches=True,
        choices={"Task#boundary": "none"},
    )

    assert report.completed
    assert [step.node_id for step in report.steps] == ["Start", "Task", "End"]
    assert report.tokens_started == 1


def test_manual_boundary_picks_second_event() -> None:
    report = simulate(
        document(multi_boundary_body()),
        manual_branches=True,
        choices={"Task#boundary": "RF"},
    )

    assert report.completed
    ids = [step.node_id for step in report.steps]
    assert "Remind" in ids and "Late" not in ids
    assert report.counts["Task"] == 1
    assert report.counts["End"] == 2
    assert report.tokens_started == 2
    task = next(step for step in report.steps if step.node_id == "Task")
    remind = next(step for step in report.steps if step.node_id == "Remind")
    assert remind.token != task.token


def error_boundary_body(*, boundary: bool = True) -> str:
    boundary_xml = (
        """
      <bpmn:boundaryEvent id="Catch" name="Сбой" attachedToRef="Sub">
        <bpmn:outgoing>BF</bpmn:outgoing>
        <bpmn:errorEventDefinition errorRef="Err" />
      </bpmn:boundaryEvent>
      <bpmn:task id="Recover" name="Восстановить">
        <bpmn:incoming>BF</bpmn:incoming><bpmn:outgoing>BF2</bpmn:outgoing></bpmn:task>
      <bpmn:sequenceFlow id="BF" sourceRef="Catch" targetRef="Recover" />
      <bpmn:sequenceFlow id="BF2" sourceRef="Recover" targetRef="End" />"""
        if boundary
        else ""
    )
    shape = (
        '<bpmndi:BPMNShape id="Sub_di" bpmnElement="Sub" isExpanded="true">'
        '<dc:Bounds x="200" y="80" width="400" height="200" />'
        "</bpmndi:BPMNShape>"
    )
    return f"""
  <bpmn:error id="Err" name="Сбой" errorCode="FAIL" />
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:subProcess id="Sub" name="Проверка">
      <bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing>
      <bpmn:startEvent id="SubStart"><bpmn:outgoing>SF1</bpmn:outgoing></bpmn:startEvent>
      <bpmn:scriptTask id="Prepare" name="Считать" scriptFormat="python">
        <bpmn:incoming>SF1</bpmn:incoming><bpmn:outgoing>SF2</bpmn:outgoing>
        <bpmn:script>total = missing + 1</bpmn:script>
      </bpmn:scriptTask>
      <bpmn:endEvent id="SubEnd"><bpmn:incoming>SF2</bpmn:incoming></bpmn:endEvent>
      <bpmn:sequenceFlow id="SF1" sourceRef="SubStart" targetRef="Prepare" />
      <bpmn:sequenceFlow id="SF2" sourceRef="Prepare" targetRef="SubEnd" />
    </bpmn:subProcess>{boundary_xml}
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Sub" />
    <bpmn:sequenceFlow id="F2" sourceRef="Sub" targetRef="End" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1">
    <bpmndi:BPMNPlane id="Plane_1" bpmnElement="P">{shape}</bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>"""


def test_error_boundary_catches_script_failure() -> None:
    parsed = document(error_boundary_body())
    catch = next(node for node in parsed.nodes() if node.id == "Catch")
    assert catch.attached_to == "Sub"
    assert catch.error_ref == "Err"
    assert [error.error_code for error in parsed.errors] == ["FAIL"]

    report = simulate(parsed, variables={"total": 1})
    assert report.completed
    ids = [step.node_id for step in report.steps]
    assert "Prepare" not in ids and "Recover" in ids
    caught = next(step for step in report.steps if step.node_id == "Catch")
    assert caught.action == "completed"
    assert "missing" in (caught.message or "")
    assert "Sub" in report.counts

    with pytest.raises(SimulationError, match="строка 1.*не задана"):
        simulate(document(error_boundary_body(boundary=False)), variables={"total": 1})


def test_error_definitions_survive_detached_round_trip() -> None:
    restored = parse_bpmn(serialize_bpmn(document(error_boundary_body()).detached()))
    assert [error.id for error in restored.errors] == ["Err"]
    catch = next(node for node in restored.nodes() if node.id == "Catch")
    assert catch.error_ref == "Err"


def test_nested_script_task_changes_shared_variables() -> None:
    report = simulate(
        document(subprocess_body(expanded=True, nested_script="total = total + 1")),
        variables={"total": 41},
    )

    assert report.completed
    deep = next(step for step in report.steps if step.node_id == "DeepTask")
    assert deep.changed == ["total"]
    assert deep.variables == {"total": 42}
    assert report.steps[-1].variables == {"total": 42}
    assert report.counts["DeepTask"] == 1


def test_parallel_split_waits_for_both_branches() -> None:
    report = simulate(document(parallel_body()))
    assert report.completed
    assert report.counts["A"] == 1 and report.counts["B"] == 1
    assert report.counts["Join"] == 1
    assert report.tokens_completed == 1
    assert any(step.action == "waiting" for step in report.steps)
    # Ветки идут разными токенами: на холсте это отдельные кружки, а не один
    # скачущий между A и B.
    branch_tokens = {step.token for step in report.steps if step.node_id in {"A", "B"}}
    assert len(branch_tokens) == 2
    assert report.tokens_started == 2


def test_inclusive_gateway_manual_choice_accepts_multiple_flows() -> None:
    report = simulate(
        document(inclusive_body()),
        variables={"ok": True, "vip": True},
        manual_branches=True,
    )
    assert report.decision is not None
    assert report.decision.node_id == "Split"
    assert report.decision.multiple is True

    chosen = simulate(
        document(inclusive_body()),
        variables={"ok": True, "vip": True},
        choices={"Split": ["FA", "FB"]},
        manual_branches=True,
    )
    assert chosen.completed
    assert chosen.counts["A"] == 1 and chosen.counts["B"] == 1
    assert chosen.tokens_started == 2


def test_inclusive_join_waits_only_for_started_branches() -> None:
    both = simulate(document(inclusive_body()), variables={"ok": True, "vip": True})
    assert both.completed
    assert both.counts["A"] == 1 and both.counts["B"] == 1
    assert both.counts["Join"] == 1
    assert both.tokens_completed == 1
    assert any(step.action == "waiting" for step in both.steps)

    # Вторая ветка не выбрана условием: слияние не должно её ждать.
    single = simulate(document(inclusive_body()), variables={"ok": True, "vip": False})
    assert single.completed
    assert single.counts["A"] == 1 and "B" not in single.counts
    assert single.counts["Join"] == 1
    assert not any(step.action == "waiting" for step in single.steps)


def test_parallel_join_uses_smallest_token_number_even_if_it_arrives_last() -> None:
    body = """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:parallelGateway id="Split"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>FA</bpmn:outgoing>
      <bpmn:outgoing>FB</bpmn:outgoing></bpmn:parallelGateway>
    <bpmn:task id="A1"><bpmn:incoming>FA</bpmn:incoming>
      <bpmn:outgoing>FA1</bpmn:outgoing></bpmn:task>
    <bpmn:task id="A2"><bpmn:incoming>FA1</bpmn:incoming>
      <bpmn:outgoing>FA2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="B"><bpmn:incoming>FB</bpmn:incoming>
      <bpmn:outgoing>FB2</bpmn:outgoing></bpmn:task>
    <bpmn:parallelGateway id="Join"><bpmn:incoming>FA2</bpmn:incoming>
      <bpmn:incoming>FB2</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:parallelGateway>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FA" sourceRef="Split" targetRef="A1" />
    <bpmn:sequenceFlow id="FA1" sourceRef="A1" targetRef="A2" />
    <bpmn:sequenceFlow id="FA2" sourceRef="A2" targetRef="Join" />
    <bpmn:sequenceFlow id="FB" sourceRef="Split" targetRef="B" />
    <bpmn:sequenceFlow id="FB2" sourceRef="B" targetRef="Join" />
    <bpmn:sequenceFlow id="F2" sourceRef="Join" targetRef="End" />
  </bpmn:process>"""
    report = simulate(document(body))

    assert report.completed
    assert report.tokens_completed == 1
    join_steps = [step for step in report.steps if step.node_id == "Join"]
    assert any(step.token == 2 and step.action == "merged" for step in join_steps)
    end_step = next(step for step in report.steps if step.node_id == "End")
    assert end_step.token == 1
    assert all(step.token == 1 for step in report.steps if step.node_id in {"A1", "A2", "End"})


def test_event_outcome_blocks_token_and_terminate_clears_blocked_branch() -> None:
    body = """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:intermediateCatchEvent id="Wait" name="Отказ клиента">
      <bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing>
    </bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Wait" />
    <bpmn:sequenceFlow id="F2" sourceRef="Wait" targetRef="End" />
  </bpmn:process>"""
    doc = document(body)
    blocked = simulate(doc, events={"Wait": SimulationEventOutcome(occurred=False)})
    assert not blocked.completed
    assert blocked.counts["Wait"] == 1
    assert "End" not in blocked.counts
    assert blocked.steps[-1].message == "событие не наступило"

    waited = simulate(doc, events={"Wait": SimulationEventOutcome(occurred=True, wait_ms=500)})
    assert waited.completed
    assert next(step for step in waited.steps if step.node_id == "Wait").wait_ms == 500

    parallel = """
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:parallelGateway id="Split"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>FA</bpmn:outgoing>
      <bpmn:outgoing>FB</bpmn:outgoing></bpmn:parallelGateway>
    <bpmn:intermediateCatchEvent id="Wait" name="Отказ клиента">
      <bpmn:incoming>FA</bpmn:incoming><bpmn:outgoing>FA2</bpmn:outgoing>
    </bpmn:intermediateCatchEvent>
    <bpmn:task id="B"><bpmn:incoming>FB</bpmn:incoming>
      <bpmn:outgoing>FB2</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="Stop"><bpmn:incoming>FB2</bpmn:incoming>
      <bpmn:terminateEventDefinition /></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Split" />
    <bpmn:sequenceFlow id="FA" sourceRef="Split" targetRef="Wait" />
    <bpmn:sequenceFlow id="FA2" sourceRef="Wait" targetRef="Stop" />
    <bpmn:sequenceFlow id="FB" sourceRef="Split" targetRef="B" />
    <bpmn:sequenceFlow id="FB2" sourceRef="B" targetRef="Stop" />
  </bpmn:process>"""
    terminated = simulate(
        document(parallel),
        events={"Wait": SimulationEventOutcome(occurred=False)},
    )
    assert terminated.completed
    assert "Wait" in terminated.counts
    assert terminated.counts["Stop"] == 1
    assert "B" in terminated.counts


def test_isolated_start_event_does_not_break_simulation() -> None:
    body = linear_body().replace(
        '<bpmn:startEvent id="Start"',
        '<bpmn:startEvent id="Lonely" />\n    <bpmn:startEvent id="Start"',
    )
    report = simulate(document(body))

    assert report.completed
    assert "Task" in report.counts
    assert "Lonely" not in report.counts


def test_process_without_start_or_with_dead_end_fails() -> None:
    no_start = document('<bpmn:process id="P"><bpmn:task id="T" /></bpmn:process>')
    with pytest.raises(SimulationError, match="стартового события"):
        simulate(no_start)

    dead_end = document(
        """
  <bpmn:process id="P">
    <bpmn:startEvent id="S"><bpmn:outgoing>F</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="T"><bpmn:incoming>F</bpmn:incoming></bpmn:task>
    <bpmn:sequenceFlow id="F" sourceRef="S" targetRef="T" />
  </bpmn:process>"""
    )
    with pytest.raises(SimulationError, match="тупик"):
        simulate(dead_end)


def test_terminal_throw_event_completes_instead_of_dead_end() -> None:
    body = """
  <bpmn:process id="P">
    <bpmn:startEvent id="S"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="T"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:intermediateThrowEvent id="Throw">
      <bpmn:incoming>F2</bpmn:incoming>
    </bpmn:intermediateThrowEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="S" targetRef="T" />
    <bpmn:sequenceFlow id="F2" sourceRef="T" targetRef="Throw" />
  </bpmn:process>"""
    report = simulate(document(body))

    assert report.completed
    assert report.tokens_completed == 1
    assert report.counts["Throw"] == 1


def test_unknown_variable_asks_for_manual_branch() -> None:
    report = simulate(document(exclusive_body()))
    assert not report.completed
    assert report.decision is not None
    assert report.decision.node_id == "Split"
    assert report.decision.reason == "variables_missing"
    assert {branch.flow_id for branch in report.decision.branches} == {"FLow", "FHigh"}
    assert [step.node_id for step in report.steps] == ["Start", "Split"]

    chosen = simulate(document(exclusive_body()), choices={"Split": "FLow"})
    assert chosen.completed
    assert chosen.decision is None
    assert "Low" in chosen.counts and "High" not in chosen.counts

    with pytest.raises(SimulationError, match="не исходит"):
        simulate(document(exclusive_body()), choices={"Split": "F1"})


def test_gateway_without_conditions_offers_branches() -> None:
    body = exclusive_body()
    body = body.replace(' default="FHigh"', "")
    body = body.replace(
        "      <bpmn:conditionExpression>amount &lt; 1000</bpmn:conditionExpression>\n", ""
    )
    report = simulate(document(body))
    assert report.decision is not None
    assert report.decision.reason == "no_conditions"
    assert len(report.decision.branches) == 2


def test_bad_condition_and_step_limit_are_reported() -> None:
    body = exclusive_body().replace("amount &lt; 1000", "1 &lt;")
    with pytest.raises(SimulationError, match="FLow"):
        simulate(document(body))

    # Петля из двух задач упирается в лимит шагов.
    loop = document(
        """
  <bpmn:process id="P">
    <bpmn:startEvent id="S"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="A"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="B"><bpmn:incoming>F2</bpmn:incoming>
      <bpmn:outgoing>F3</bpmn:outgoing></bpmn:task>
    <bpmn:sequenceFlow id="F1" sourceRef="S" targetRef="A" />
    <bpmn:sequenceFlow id="F2" sourceRef="A" targetRef="B" />
    <bpmn:sequenceFlow id="F3" sourceRef="B" targetRef="A" />
  </bpmn:process>"""
    )
    report = simulate(loop, max_steps=20)

    # Лимит не прячет журнал: клиент получает 20 шагов и подсказку о цикле.
    assert report.completed is False
    assert report.truncated is True
    assert len(report.steps) == 20
    assert report.cycle is not None
    assert report.cycle.node_ids == ["A", "B", "A"]
    assert report.cycle.start_index == 2
    assert report.cycle.occurrences >= 2


# --- таймеры ---------------------------------------------------------------


def timer_body(kind: str = "timeDuration", value: str = "PT1H30M") -> str:
    return f"""
  <bpmn:process id="P" isExecutable="true">
    <bpmn:startEvent id="Start"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:intermediateCatchEvent id="Wait" name="Пауза">
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing>
      <bpmn:timerEventDefinition><bpmn:{kind}>{value}</bpmn:{kind}>
      </bpmn:timerEventDefinition>
    </bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="End"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start" targetRef="Wait" />
    <bpmn:sequenceFlow id="F2" sourceRef="Wait" targetRef="End" />
  </bpmn:process>"""


def test_timer_definition_parsed_and_serialized() -> None:
    document = parse_bpmn(xml(timer_body()))
    wait = next(node for node in document.nodes() if node.id == "Wait")
    assert wait.timer == TimerDefinition(kind=TimerKind.DURATION, expression="PT1H30M")

    restored = parse_bpmn(serialize_bpmn(document.detached()))
    wait = next(node for node in restored.nodes() if node.id == "Wait")
    assert wait.timer == TimerDefinition(kind=TimerKind.DURATION, expression="PT1H30M")


def test_empty_timer_definition_is_ignored() -> None:
    document = parse_bpmn(xml(timer_body("timeDate", "")))
    wait = next(node for node in document.nodes() if node.id == "Wait")
    assert wait.timer is None


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("PT45S", 45_000),
        ("PT1H30M", 5_400_000),
        ("P1DT2H", 93_600_000),
        ("P1W", 604_800_000),
        ("PT0,5S", 500),
        ("P", None),
        ("PT", None),
        ("1 hour", None),
    ],
)
def test_parse_duration_ms(expression: str, expected: int | None) -> None:
    assert parse_duration_ms(expression) == expected


def test_timer_step_waits_for_duration() -> None:
    report = simulate(document(timer_body()))
    assert report.completed is True
    wait = next(step for step in report.steps if step.node_id == "Wait")
    assert wait.action == "waiting"
    assert wait.wait_ms == 5_400_000
    assert wait.message == "ожидание таймера: PT1H30M"


def test_timer_date_has_no_wait_but_still_waits() -> None:
    report = simulate(document(timer_body("timeDate", "2026-12-31T23:59:59Z")))
    assert report.completed is True
    wait = next(step for step in report.steps if step.node_id == "Wait")
    assert wait.action == "waiting"
    assert wait.wait_ms is None


def test_timer_wait_ms_ignores_non_duration() -> None:
    timer = TimerDefinition(kind=TimerKind.CYCLE, expression="R3/PT10M")
    assert timer_wait_ms(timer) is None
    assert timer_wait_ms(None) is None


# --- API -------------------------------------------------------------------


async def test_api_simulate_returns_steps_and_validation_errors(db_client: AsyncClient) -> None:
    xml_text = (FIXTURES / "camunda-simple.bpmn").read_text(encoding="utf-8")
    created = await db_client.post(
        f"{API}/diagrams", json={"title": "Симуляция", "bpmn_xml": xml_text}
    )
    assert created.status_code == 201, created.text
    diagram: dict[str, Any] = created.json()

    response = await db_client.post(
        f"{API}/diagrams/{diagram['id']}/simulate",
        json={"variables": {"reviewer": "anna"}, "max_steps": 100},
    )
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["completed"] is True
    assert report["schema_version"] == "1.0"
    assert [step["node_id"] for step in report["steps"]] == [
        "StartEvent_1",
        "Task_Review",
        "EndEvent_1",
    ]
    assert report["counts"]["Task_Review"] == 1

    too_small = await db_client.post(
        f"{API}/diagrams/{diagram['id']}/simulate", json={"max_steps": 0}
    )
    assert too_small.status_code == 422

    no_version = await db_client.post(f"{API}/diagrams/missing/simulate", json={})
    assert no_version.status_code == 404


async def test_api_simulation_limit_returns_partial_report(db_client: AsyncClient) -> None:
    loop_body = """
  <bpmn:process id="P">
    <bpmn:startEvent id="S"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="A"><bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:task id="B"><bpmn:incoming>F2</bpmn:incoming>
      <bpmn:outgoing>F3</bpmn:outgoing></bpmn:task>
    <bpmn:sequenceFlow id="F1" sourceRef="S" targetRef="A" />
    <bpmn:sequenceFlow id="F2" sourceRef="A" targetRef="B" />
    <bpmn:sequenceFlow id="F3" sourceRef="B" targetRef="A" />
  </bpmn:process>"""
    created = await db_client.post(
        f"{API}/diagrams", json={"title": "Лимит шагов", "bpmn_xml": xml(loop_body)}
    )
    assert created.status_code == 201, created.text
    diagram: dict[str, Any] = created.json()

    response = await db_client.post(
        f"{API}/diagrams/{diagram['id']}/simulate", json={"max_steps": 20}
    )

    assert response.status_code == 200, response.text
    report = response.json()
    assert report["truncated"] is True
    assert report["completed"] is False
    assert len(report["steps"]) == 20
    assert report["cycle"]["node_ids"] == ["A", "B", "A"]


async def test_api_simulate_reports_unsimulatable_schema(db_client: AsyncClient) -> None:
    empty = await db_client.post(f"{API}/diagrams", json={"title": "Пустая"})
    assert empty.status_code == 201, empty.text
    diagram: dict[str, Any] = empty.json()

    response = await db_client.post(f"{API}/diagrams/{diagram['id']}/simulate", json={})
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "SimulationError"
