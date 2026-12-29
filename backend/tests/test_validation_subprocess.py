"""Правила подпроцессов, граничных и парных событий, потоков сообщений."""

from __future__ import annotations

from app.bpmn.model import (
    BpmnDocument,
    Collaboration,
    ErrorDefinition,
    EscalationDefinition,
    Flow,
    FlowType,
    Lane,
    LoopType,
    Node,
    NodeType,
    Participant,
    Process,
)
from app.bpmn.parse import parse_bpmn
from app.validation import ValidationEngine


def node(
    element_id: str,
    node_type: NodeType = NodeType.TASK,
    *,
    name: str | None = None,
    triggers: list[str] | None = None,
    attached_to: str | None = None,
    cancel_activity: bool | None = None,
    is_interrupting: bool | None = None,
    loop: LoopType | None = None,
    loop_cardinality: int | None = None,
    collection: str | None = None,
    link_name: str | None = None,
    error_ref: str | None = None,
    escalation_ref: str | None = None,
    terminate: bool = False,
    triggered_by_event: bool = False,
    nodes: list[Node] | None = None,
    flows: list[Flow] | None = None,
) -> Node:
    return Node(
        id=element_id,
        type=node_type,
        name=name,
        event_triggers=triggers or [],
        attached_to=attached_to,
        cancel_activity=cancel_activity,
        is_interrupting=is_interrupting,
        loop_type=loop,
        loop_cardinality=loop_cardinality,
        collection=collection,
        link_name=link_name,
        error_ref=error_ref,
        escalation_ref=escalation_ref,
        terminate=terminate,
        triggered_by_event=triggered_by_event,
        nodes=nodes or [],
        flows=flows or [],
    )


def flow(flow_id: str, source: str, target: str) -> Flow:
    return Flow(id=flow_id, type=FlowType.SEQUENCE, source_ref=source, target_ref=target)


def validate(process: Process, **kwargs: object) -> set[str]:
    document = BpmnDocument(id="Definitions_1", processes=[process], **kwargs)
    report = ValidationEngine().validate(document)
    return {item.rule_id for item in report.findings}


def test_event_subprocess_clean_has_no_new_findings() -> None:
    sub = node(
        "EventSub",
        NodeType.SUB_PROCESS,
        triggered_by_event=True,
        nodes=[
            node("ES_Start", NodeType.START_EVENT, triggers=["message"]),
            node("ES_Task"),
            node("ES_End", NodeType.END_EVENT),
        ],
        flows=[flow("EF1", "ES_Start", "ES_Task"), flow("EF2", "ES_Task", "ES_End")],
    )
    process = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            sub,
            node("End", NodeType.END_EVENT),
        ],
        flows=[flow("F1", "Start", "End")],
    )

    found = validate(process)

    assert not {code for code in found if code.startswith("BPMN-STRUCT-01")}


def test_event_subprocess_rules_detect_violations() -> None:
    bad_start = node(
        "ES_Start_Link",
        NodeType.START_EVENT,
        triggers=["link"],
        is_interrupting=False,
    )
    error_start = node(
        "ES_Start_Error",
        NodeType.START_EVENT,
        triggers=["error"],
        is_interrupting=False,
    )
    sub = node(
        "EventSub",
        NodeType.SUB_PROCESS,
        triggered_by_event=True,
        loop=LoopType.STANDARD,
        nodes=[bad_start, error_start],
    )
    process = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            sub,
            node("End", NodeType.END_EVENT),
            node(
                "B_Event",
                NodeType.BOUNDARY_EVENT,
                attached_to="EventSub",
                triggers=["timer"],
            ),
        ],
        flows=[
            flow("F_In", "Start", "EventSub"),
            flow("F_Out", "EventSub", "End"),
            flow("F_B", "B_Event", "End"),
        ],
    )

    found = validate(process)

    for code in (
        "BPMN-STRUCT-010",
        "BPMN-STRUCT-011",
        "BPMN-STRUCT-012",
        "BPMN-STRUCT-013",
        "BPMN-STRUCT-014",
        "BPMN-STRUCT-015",
    ):
        assert code in found


def test_event_subprocess_empty_start_trigger_is_invalid() -> None:
    sub = node(
        "EventSub",
        NodeType.SUB_PROCESS,
        triggered_by_event=True,
        nodes=[node("ES_Start", NodeType.START_EVENT)],
    )
    process = Process(id="Process_1", nodes=[node("Start", NodeType.START_EVENT), sub])

    assert "BPMN-STRUCT-012" in validate(process)


def test_ordinary_subprocess_rules() -> None:
    sub = node(
        "Sub",
        NodeType.SUB_PROCESS,
        nodes=[
            node("S_Start", NodeType.START_EVENT, triggers=["timer"]),
            node("S_Task", loop=LoopType.PARALLEL),
        ],
    )
    process = Process(
        id="Process_1",
        nodes=[node("Start", NodeType.START_EVENT), sub, node("End", NodeType.END_EVENT)],
        flows=[flow("F1", "Start", "End")],
        lanes=[
            Lane(id="Lane_A", flow_node_refs=["Sub"]),
            Lane(id="Lane_B", flow_node_refs=["S_Task"]),
        ],
    )

    found = validate(process)

    for code in (
        "BPMN-STRUCT-016",
        "BPMN-STRUCT-017",
        "BPMN-STRUCT-018",
        "BPMN-STRUCT-019",
        "BPMN-STRUCT-020",
    ):
        assert code in found


def test_ordinary_subprocess_valid_start_end_and_multiinstance_source() -> None:
    sub = node(
        "Sub",
        NodeType.SUB_PROCESS,
        loop=LoopType.PARALLEL,
        collection="orders",
        nodes=[
            node("S_Start", NodeType.START_EVENT),
            node("S_End", NodeType.END_EVENT),
        ],
        flows=[flow("SF", "S_Start", "S_End")],
    )
    process = Process(
        id="Process_1",
        nodes=[node("Start", NodeType.START_EVENT), sub, node("End", NodeType.END_EVENT)],
        flows=[flow("F1", "Start", "Sub"), flow("F2", "Sub", "End")],
    )

    found = validate(process)

    assert not {code for code in found if code.startswith("BPMN-STRUCT-01")}
    assert "BPMN-STRUCT-020" not in found


def test_ad_hoc_subprocess_without_start_and_end_is_allowed() -> None:
    sub = node("AdHoc", NodeType.AD_HOC_SUB_PROCESS, nodes=[node("T")])
    process = Process(
        id="Process_1",
        nodes=[node("Start", NodeType.START_EVENT), sub, node("End", NodeType.END_EVENT)],
        flows=[flow("F1", "Start", "Sub"), flow("F2", "Sub", "End")],
    )

    assert "BPMN-STRUCT-018" not in validate(process)


def test_boundary_event_incoming_outgoing_and_cancel() -> None:
    task = node("Task")
    process = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            task,
            node("End", NodeType.END_EVENT),
            node(
                "B_Error",
                NodeType.BOUNDARY_EVENT,
                attached_to="Task",
                triggers=["error"],
                cancel_activity=False,
            ),
            node(
                "B_Cancel",
                NodeType.BOUNDARY_EVENT,
                attached_to="Task",
                triggers=["cancel"],
                cancel_activity=True,
            ),
        ],
        flows=[
            flow("F1", "Start", "Task"),
            flow("F2", "Task", "End"),
            flow("F_IN", "Start", "B_Error"),
            flow("F_B1", "B_Error", "End"),
            flow("F_B2", "B_Error", "Task"),
            flow("F_C1", "B_Cancel", "End"),
        ],
    )

    found = validate(process)

    assert "BPMN-EVENT-005" in found
    assert "BPMN-EVENT-006" in found
    assert "BPMN-EVENT-008" in found
    assert "BPMN-EVENT-009" in found


def test_boundary_cancel_on_transaction_is_allowed() -> None:
    transaction = node("Tx", NodeType.TRANSACTION, nodes=[node("T")])
    process = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            transaction,
            node("End", NodeType.END_EVENT),
            node(
                "B_Cancel",
                NodeType.BOUNDARY_EVENT,
                attached_to="Tx",
                triggers=["cancel"],
                cancel_activity=True,
            ),
        ],
        flows=[
            flow("F1", "Start", "Tx"),
            flow("F2", "Tx", "End"),
            flow("F_C", "B_Cancel", "End"),
        ],
    )

    assert "BPMN-EVENT-009" not in validate(process)


def test_boundary_branch_terminate_and_dangling_and_xor_merge() -> None:
    def process_with(
        end: Node, extra: list[Node] | None = None, flows: list[Flow] | None = None
    ) -> Process:
        return Process(
            id="Process_1",
            nodes=[
                node("Start", NodeType.START_EVENT),
                node("Task"),
                node("Merge", NodeType.EXCLUSIVE_GATEWAY),
                end,
                node("B", NodeType.BOUNDARY_EVENT, attached_to="Task", triggers=["timer"]),
                *(extra or []),
            ],
            flows=[
                flow("F1", "Start", "Task"),
                flow("F2", "Task", "Merge"),
                flow("F3", "Merge", "End"),
                *(flows or [flow("FB", "B", "End")]),
            ],
        )

    terminate = process_with(node("End", NodeType.END_EVENT, terminate=True))
    assert "BPMN-EVENT-007" in validate(terminate)

    dangling = process_with(
        node("End", NodeType.END_EVENT),
        extra=[node("Hang")],
        flows=[flow("FB", "B", "Hang")],
    )
    assert "BPMN-EVENT-007" in validate(dangling)

    merge = process_with(node("End", NodeType.END_EVENT), flows=[flow("FB", "B", "Merge")])
    assert "BPMN-EVENT-007" not in validate(merge)


def test_link_pairing_same_scope() -> None:
    def process_with(catches: int) -> Process:
        nodes = [
            node("Start", NodeType.START_EVENT),
            node(
                "Throw",
                NodeType.INTERMEDIATE_THROW_EVENT,
                triggers=["link"],
                link_name="L1",
            ),
            node("End", NodeType.END_EVENT),
        ]
        flows = [flow("F1", "Start", "Throw"), flow("F2", "Throw", "End")]
        for index in range(catches):
            catch_id = f"Catch{index}"
            nodes.append(
                node(
                    catch_id,
                    NodeType.INTERMEDIATE_CATCH_EVENT,
                    triggers=["link"],
                    link_name="L1",
                )
            )
            flows.append(flow(f"FC{index}", catch_id, "End"))
        return Process(id="Process_1", nodes=nodes, flows=flows)

    assert "BPMN-EVENT-010" in validate(process_with(0))
    assert "BPMN-EVENT-010" not in validate(process_with(1))
    assert "BPMN-EVENT-010" in validate(process_with(2))


def test_error_throw_requires_catcher_above() -> None:
    error_def = ErrorDefinition(id="Error_1", name="Сбой", error_code="E42")

    def document(with_boundary: bool, catcher_ref: str | None = None) -> BpmnDocument:
        inner = node(
            "Sub",
            NodeType.SUB_PROCESS,
            nodes=[node("Sub_End", NodeType.END_EVENT, triggers=["error"], error_ref="Error_1")],
        )
        nodes: list[Node] = [
            node("Start", NodeType.START_EVENT),
            inner,
            node("End", NodeType.END_EVENT),
        ]
        flows = [flow("F1", "Start", "Sub"), flow("F2", "Sub", "End")]
        if with_boundary:
            nodes.append(
                node(
                    "B",
                    NodeType.BOUNDARY_EVENT,
                    attached_to="Sub",
                    triggers=["error"],
                    error_ref=catcher_ref,
                )
            )
            flows.append(flow("FB", "B", "End"))
        return BpmnDocument(
            id="Definitions_1",
            processes=[Process(id="Process_1", nodes=nodes, flows=flows)],
            errors=[error_def],
        )

    assert "BPMN-EVENT-011" in {
        item.rule_id for item in ValidationEngine().validate(document(False)).findings
    }
    assert "BPMN-EVENT-011" not in {
        item.rule_id for item in ValidationEngine().validate(document(True, "Error_1")).findings
    }
    assert "BPMN-EVENT-011" not in {
        item.rule_id for item in ValidationEngine().validate(document(True, None)).findings
    }


def test_escalation_caught_by_event_subprocess() -> None:
    sub = node(
        "EventSub",
        NodeType.SUB_PROCESS,
        triggered_by_event=True,
        nodes=[
            node(
                "ES_Start",
                NodeType.START_EVENT,
                triggers=["escalation"],
                escalation_ref="Esc_1",
            )
        ],
    )
    process = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            node("End", NodeType.END_EVENT, triggers=["escalation"], escalation_ref="Esc_1"),
            sub,
        ],
        flows=[flow("F1", "Start", "End")],
    )
    document = BpmnDocument(
        id="Definitions_1",
        processes=[process],
        escalations=[EscalationDefinition(id="Esc_1", name="Эскалация", escalation_code="ESC")],
    )

    report = ValidationEngine().validate(document)

    assert "BPMN-EVENT-011" not in {item.rule_id for item in report.findings}


def test_message_flow_within_same_pool_is_error() -> None:
    first = Process(
        id="Process_1",
        nodes=[
            node("Start", NodeType.START_EVENT),
            node("Task_A"),
            node("End", NodeType.END_EVENT),
        ],
        flows=[flow("F1", "Start", "Task_A"), flow("F2", "Task_A", "End")],
    )
    second = Process(
        id="Process_2",
        nodes=[
            node("Start2", NodeType.START_EVENT),
            node("Task_B"),
            node("End2", NodeType.END_EVENT),
        ],
        flows=[flow("F3", "Start2", "Task_B"), flow("F4", "Task_B", "End2")],
    )

    def message_flow(flow_id: str, source: str, target: str) -> Flow:
        return Flow(id=flow_id, type=FlowType.MESSAGE, source_ref=source, target_ref=target)

    same = Collaboration(
        id="Collab",
        participants=[
            Participant(id="Pool_1", process_ref="Process_1"),
            Participant(id="Pool_2", process_ref="Process_2"),
        ],
        message_flows=[message_flow("MF_BAD", "Task_A", "Pool_1")],
    )
    cross = Collaboration(
        id="Collab",
        participants=same.participants,
        message_flows=[message_flow("MF_OK", "Task_A", "Task_B")],
    )

    bad_doc = BpmnDocument(id="Definitions_1", processes=[first, second], collaboration=same)
    good_doc = BpmnDocument(id="Definitions_1", processes=[first, second], collaboration=cross)

    assert "BPMN-STRUCT-021" in {
        item.rule_id for item in ValidationEngine().validate(bad_doc).findings
    }
    assert "BPMN-STRUCT-021" not in {
        item.rule_id for item in ValidationEngine().validate(good_doc).findings
    }


def test_xml_parses_triggers_interrupting_escalation_and_collection() -> None:
    xml = """<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:camunda="http://camunda.org/schema/1.0/bpmn"
                  id="Definitions_1" targetNamespace="http://bpmn-studio.dev/schema">
  <bpmn:escalation id="Esc_1" name="Эскалация" escalationCode="ESC" />
  <bpmn:error id="Err_1" name="Ошибка" errorCode="ERR" />
  <bpmn:process id="Process_1" isExecutable="false">
    <bpmn:startEvent id="Start_1" />
    <bpmn:subProcess id="EventSub" triggeredByEvent="true">
      <bpmn:startEvent id="ES_Start" isInterrupting="false">
        <bpmn:errorEventDefinition errorRef="Err_1" />
        <bpmn:escalationEventDefinition escalationRef="Esc_1" />
      </bpmn:startEvent>
    </bpmn:subProcess>
    <bpmn:subProcess id="Multi" triggeredByEvent="false">
      <bpmn:multiInstanceLoopCharacteristics isSequential="true">
        <bpmn:loopDataInputRef>orders</bpmn:loopDataInputRef>
      </bpmn:multiInstanceLoopCharacteristics>
      <bpmn:startEvent id="Multi_Start" />
    </bpmn:subProcess>
  </bpmn:process>
</bpmn:definitions>
"""
    document = parse_bpmn(xml)
    nodes = {node.id: node for node in document.nodes()}
    event_sub = nodes["EventSub"]
    assert event_sub.triggered_by_event is True
    assert event_sub.nodes[0].is_interrupting is False
    assert event_sub.nodes[0].event_triggers == ["error", "escalation"]
    assert event_sub.nodes[0].error_ref == "Err_1"
    assert event_sub.nodes[0].escalation_ref == "Esc_1"
    assert document.escalations[0].escalation_code == "ESC"
    multi = nodes["Multi"]
    assert multi.loop_type is LoopType.SEQUENTIAL
    assert multi.collection == "orders"
