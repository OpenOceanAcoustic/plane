# Copyright (c) 2026 OpenOceanAcoustic and contributors. SPDX-License-Identifier: AGPL-3.0-only
from datetime import timedelta
from decimal import Decimal
from unittest.mock import Mock

import pytest
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from plane.lab import agent_views
from plane.lab.models import AgentAction, AgentThread, CashBounty
from plane.lab.finance_models import FinancialOperation
from plane.lab.finance_services import balance
from .test_project_receipts import received, project_account

pytestmark = [pytest.mark.django_db(transaction=True), pytest.mark.contract]


def task(lab, **extra):
    return {
        "project_id": str(lab["project"].id),
        "title": "现金悬赏页面人工测试",
        "amount": "5.00",
        "target": "/lab/lab/cash，桌面和手机浏览器",
        "steps": "切换筛选，查看详情，检查长文本布局",
        "deliverable": "已测步骤、文字反馈和覆盖清单",
        "criteria": "桌面和手机各一轮，每个问题可重现",
        **extra,
    }


def publish(lab, **extra):
    response = lab["client"](lab["lead"]).post(lab["base"] + "cash-bounties/", task(lab, **extra), format="json")
    assert response.status_code == 201, response.content
    return response.json()["id"]


def action(lab, pk, name, user=None, **data):
    return lab["client"](user or lab["lead"]).post(lab["base"] + f"cash-bounties/{pk}/{name}/", data, format="json")


@pytest.mark.parametrize("description", ["", "  ", None])
def test_publishing_requires_a_task_description(laboratory, description):
    lab = laboratory
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "cash-bounties/", task(lab, deliverable=description), format="json"
    )
    assert response.status_code == 400
    assert not CashBounty.objects.exists()


@pytest.mark.parametrize("optional_fields", [{}, {"target": None, "steps": None, "criteria": None}])
def test_publishing_a_generic_task_only_needs_one_description(laboratory, optional_fields):
    lab = laboratory
    description = "完成一篇论文，提交全文并经负责人验收。"
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "cash-bounties/",
        {
            "project_id": str(lab["project"].id),
            "title": "论文撰写",
            "amount": "1000",
            "deliverable": description,
            **optional_fields,
        },
        format="json",
    )
    assert response.status_code == 201, response.content
    row = CashBounty.objects.get(id=response.data["id"])
    assert row.deliverable == description
    assert row.criteria == ""
    assert row.amount == Decimal("1000")
    assert response.data["reward_tiers"] == []
    assert response.data["selected_reward_tier"] == ""


@pytest.mark.parametrize("field", ["target", "steps", "criteria"])
def test_legacy_description_fields_are_optional(laboratory, field):
    lab = laboratory
    payload = task(lab)
    payload.pop(field)
    response = lab["client"](lab["lead"]).post(lab["base"] + "cash-bounties/", payload, format="json")
    assert response.status_code == 201, response.content
    row = CashBounty.objects.get(id=response.data["id"])
    assert payload["deliverable"] in row.deliverable
    assert row.criteria == payload.get("criteria", "")


def test_full_fixed_cash_workflow_keeps_acceptance_separate_from_payment(laboratory):
    lab = laboratory
    received(lab, gross="11", costs="0")
    source = project_account(lab)
    pk = publish(lab)
    row = CashBounty.objects.get(id=pk)
    assert "/lab/lab/cash" in row.deliverable and "操作步骤" in row.deliverable and "覆盖清单" in row.deliverable
    assert row.criteria == task(lab)["criteria"]
    assert action(lab, pk, "claim", lab["member"], amount="1").status_code == 200
    row.refresh_from_db()
    assert row.amount == Decimal("5")
    assert action(lab, pk, "submit", lab["member"], evidence="合成文字测试报告").status_code == 200
    assert action(lab, pk, "accept", lab["member"]).status_code == 403
    assert action(lab, pk, "pay", payment_evidence="synthetic-transfer").status_code == 400
    assert action(lab, pk, "accept", note="测试报告符合约定").status_code == 200
    assert balance(source) == Decimal("11") and not FinancialOperation.objects.filter(kind="expense").exists()
    assert action(lab, pk, "pay", lab["member"], payment_evidence="fake").status_code == 403
    assert action(lab, pk, "pay").status_code == 400
    proof = "流程测试记账，未实际转账，合成凭证 TEST-001"
    result = action(lab, pk, "pay", payment_evidence=proof)
    assert result.status_code == 200, result.content
    row.refresh_from_db()
    assert row.status == "paid" and row.paid_at and row.accepted_at
    assert balance(source) == Decimal("6")
    operation = row.payment_operation
    assert operation.evidence == proof and operation.evidence != row.evidence
    assert operation.payload["payee_id"] == str(lab["member"].id)
    assert result.json()["payment_operation_id"] == str(operation.id)
    assert action(lab, pk, "pay").status_code == 200
    assert balance(source) == Decimal("6") and FinancialOperation.objects.filter(kind="expense").count() == 1


def test_failed_payment_leaves_accepted_task_unpaid_and_does_not_write_expense(laboratory):
    lab = laboratory
    received(lab, gross="1", costs="0")
    pk = publish(lab)
    assert action(lab, pk, "claim", lab["member"]).status_code == 200
    assert action(lab, pk, "submit", lab["member"], evidence="合成报告").status_code == 200
    assert action(lab, pk, "accept", note="验收通过").status_code == 200
    response = action(lab, pk, "pay", payment_evidence="流程测试记账，未实际转账")
    assert response.status_code == 400
    row = CashBounty.objects.get(id=pk)
    assert row.status == "accepted" and row.paid_at is None and row.payment_operation_id is None
    assert balance(project_account(lab)) == Decimal("1")
    assert not FinancialOperation.objects.filter(kind="expense").exists()


def prepared(lab, kind, payload, target=""):
    thread = AgentThread.objects.create(
        workspace=lab["workspace"], project=lab["project"], user=lab["lead"], title="合成测试"
    )
    return AgentAction.objects.create(
        workspace=lab["workspace"],
        project=lab["project"],
        user=lab["lead"],
        thread=thread,
        kind=kind,
        target_type="cash_bounty",
        target_id=target,
        payload=payload,
        expires_at=timezone.now() + timedelta(minutes=10),
    )


def test_confirming_an_ai_draft_requires_the_description_but_allows_optional_fields(laboratory):
    lab = laboratory
    payload = task(lab)
    payload.pop("deliverable")
    draft = prepared(lab, "bounty_create", payload)
    with pytest.raises(ValidationError):
        agent_views.execute_bounty_action(draft, lab["lead"], lab["workspace"])
    assert not CashBounty.objects.exists()
    draft.payload = {"title": "论文撰写", "deliverable": "完成一篇论文并验收", "amount": "1000", "criteria": None}
    draft.save(update_fields=["payload"])
    result = agent_views.execute_bounty_action(draft, lab["lead"], lab["workspace"])
    row = CashBounty.objects.get(id=result["result"]["id"])
    assert row.status == "open" and row.deliverable == "完成一篇论文并验收"
    assert row.criteria == ""


def test_ai_asks_for_missing_description_before_creating_an_action(laboratory, monkeypatch):
    lab = laboratory
    monkeypatch.setattr(agent_views, "_config", lambda: ("test", "test", "test"))
    monkeypatch.setattr(agent_views, "_redis_counter", lambda *args: 0)
    model = Mock(
        return_value={
            "intent": "cash_bounty",
            "bounty": {"action": "create", "title": "UI点击测试", "amount": "5"},
        }
    )
    monkeypatch.setattr(agent_views, "_call_deepseek_tools", model)
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "agent/chat/", {"project_id": str(lab["project"].id), "message": "发布5元现金悬赏"}, format="json"
    )
    assert response.status_code == 200, response.content
    assert response.data["intent"] == "needs_input"
    assert "任务说明与验收要求" in response.data["question"]
    assert "操作步骤" not in response.data["question"]
    assert not AgentAction.objects.exists() and not CashBounty.objects.exists()


TIERS = [{"name": "一区", "amount": "2000.00"}, {"name": "二区", "amount": "1000.00"}]


@pytest.mark.parametrize(
    "tiers",
    [
        None,
        {},
        "一区1000",
        ["一区", "二区"],
        [{"name": "一区", "amount": "1000"}],
        [{"name": str(index), "amount": "1"} for index in range(21)],
        [{"name": " ", "amount": "1"}, TIERS[1]],
        [{"name": "名" * 101, "amount": "1"}, TIERS[1]],
        [{"name": "一区", "amount": "1"}, {"name": " 一区 ", "amount": "2"}],
        [{"name": "一区"}, TIERS[1]],
        [{"name": "一区", "amount": "0"}, TIERS[1]],
        [{"name": "一区", "amount": "-1"}, TIERS[1]],
        [{"name": "一区", "amount": "1.001"}, TIERS[1]],
        [{"name": "一区", "amount": "NaN"}, TIERS[1]],
    ],
)
def test_invalid_reward_tiers_cannot_be_published(laboratory, tiers):
    lab = laboratory
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "cash-bounties/", task(lab, reward_tiers=tiers), format="json"
    )
    assert response.status_code == 400, response.content
    assert not CashBounty.objects.exists()


def test_empty_tiers_require_a_fixed_amount(laboratory):
    lab = laboratory
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "cash-bounties/", task(lab, amount=None, reward_tiers=[]), format="json"
    )
    assert response.status_code == 400
    pk = publish(lab, reward_tiers=[])
    row = CashBounty.objects.get(id=pk)
    assert row.amount == Decimal("5") and row.reward_tiers == []


def test_tiered_cash_workflow_freezes_selected_amount_and_pays_it_once(laboratory):
    lab = laboratory
    received(lab, gross="3000", costs="0")
    source = project_account(lab)
    pk = publish(lab, title="论文成果", reward_tiers=TIERS, amount=None)
    row = CashBounty.objects.get(id=pk)
    assert row.amount == Decimal("2000") and row.reward_tiers == TIERS
    assert row.selected_reward_tier == ""
    assert action(lab, pk, "claim", lab["member"], amount="1").status_code == 200
    assert action(lab, pk, "submit", lab["member"], evidence="论文全文与二区录用证明").status_code == 200
    for invalid in ({}, {"reward_tier": "三区"}, {"reward_tier": None}):
        assert action(lab, pk, "accept", **invalid).status_code == 400
        row.refresh_from_db()
        assert row.status == "submitted" and row.amount == Decimal("2000")
        assert row.selected_reward_tier == "" and row.accepted_at is None
    assert action(lab, pk, "accept", lab["member"], reward_tier="一区").status_code == 403
    result = action(lab, pk, "accept", reward_tier="二区", amount="9999", note="依据二区录用证明")
    assert result.status_code == 200, result.content
    assert result.data["amount"] == "1000.00" and result.data["selected_reward_tier"] == "二区"
    assert action(lab, pk, "accept", reward_tier="一区").status_code == 400
    proof = "流程测试记账，未实际转账 TIER-001"
    result = action(lab, pk, "pay", payment_evidence=proof, reward_tier="一区", amount="9999")
    assert result.status_code == 200, result.content
    row.refresh_from_db()
    assert row.status == "paid" and row.amount == Decimal("1000")
    assert row.selected_reward_tier == "二区" and row.reward_tiers == TIERS
    assert balance(source) == Decimal("2000")
    assert row.payment_operation.payload["amount"] == "1000.00"
    assert action(lab, pk, "pay", amount="9999").status_code == 200
    assert balance(source) == Decimal("2000") and FinancialOperation.objects.filter(kind="expense").count() == 1


def test_ai_execution_uses_the_same_tier_validation_and_acceptance(laboratory):
    lab = laboratory
    draft = prepared(lab, "bounty_create", {"title": "论文奖励", "deliverable": "论文录用后验收", "reward_tiers": TIERS})
    result = agent_views.execute_bounty_action(draft, lab["lead"], lab["workspace"])
    pk = result["result"]["id"]
    assert result["result"]["reward_tiers"] == TIERS
    assert action(lab, pk, "claim", lab["member"]).status_code == 200
    assert action(lab, pk, "submit", lab["member"], evidence="二区录用证明").status_code == 200
    acceptance = prepared(lab, "bounty_accept", {}, target=pk)
    with transaction.atomic(), pytest.raises(ValidationError):
        agent_views.execute_bounty_action(acceptance, lab["lead"], lab["workspace"])
    acceptance.payload = {"reward_tier": "二区", "amount": "1"}
    acceptance.save(update_fields=["payload"])
    with transaction.atomic():
        result = agent_views.execute_bounty_action(acceptance, lab["lead"], lab["workspace"])
    assert result["result"]["amount"] == "1000.00"
    assert result["result"]["selected_reward_tier"] == "二区"


@pytest.mark.parametrize("reward", [{"amount": "1000"}, {"reward_tiers": TIERS}])
def test_ai_prepares_a_generic_bounty_without_forcing_test_fields(laboratory, monkeypatch, reward):
    lab = laboratory
    monkeypatch.setattr(agent_views, "_config", lambda: ("test", "test", "test"))
    monkeypatch.setattr(agent_views, "_redis_counter", lambda *args: 0)
    monkeypatch.setattr(
        agent_views,
        "_call_deepseek_tools",
        Mock(return_value={
            "intent": "cash_bounty",
            "bounty": {"action": "create", "title": "论文奖励", "deliverable": "完成论文并验收", **reward},
        }),
    )
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "agent/chat/", {"project_id": str(lab["project"].id), "message": "发布论文悬赏"}, format="json"
    )
    assert response.status_code == 200, response.content
    assert response.data["intent"] == "cash_bounty"
    draft = AgentAction.objects.get(id=response.data["draft"]["action_id"])
    assert draft.payload["deliverable"] == "完成论文并验收"
    assert draft.payload["criteria"] == ""
    assert draft.payload["reward_tiers"] == reward.get("reward_tiers", [])
    assert not CashBounty.objects.exists()


@pytest.mark.parametrize("reply, tiers", [("一区2000元，二区1000元", TIERS), ("1000", [])])
def test_ai_reward_followup_preserves_the_task_and_all_reward_tiers(laboratory, monkeypatch, reply, tiers):
    lab = laboratory
    monkeypatch.setattr(agent_views, "_config", lambda: ("test", "test", "test"))
    monkeypatch.setattr(agent_views, "_redis_counter", lambda *args: 0)
    model = Mock(side_effect=[
        {"intent": "cash_bounty", "bounty": {"action": "create", "title": "论文奖励", "deliverable": "完成论文并验收"}},
        {"intent": "cash_bounty", "bounty": {"action": "create", "reward_tiers": tiers}},
    ])
    monkeypatch.setattr(agent_views, "_call_deepseek_tools", model)
    monkeypatch.setattr(agent_views, "_call_deepseek", model)
    first = lab["client"](lab["lead"]).post(
        lab["base"] + "agent/chat/", {"project_id": str(lab["project"].id), "message": "发布论文悬赏"}, format="json"
    )
    assert first.status_code == 200 and first.data["intent"] == "needs_input", first.content
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "agent/chat/",
        {"project_id": str(lab["project"].id), "thread_id": first.data["thread_id"], "message": reply},
        format="json",
    )
    assert response.status_code == 200 and response.data["intent"] == "cash_bounty", response.content
    draft = AgentAction.objects.get(id=response.data["draft"]["action_id"])
    assert draft.payload["title"] == "论文奖励"
    assert draft.payload["deliverable"] == "完成论文并验收"
    assert draft.payload["reward_tiers"] == tiers
    if tiers:
        assert response.data["draft"]["record"]["amount"] == "1000.00–2000.00"
        assert "一区 ¥2000.00" in response.data["draft"]["record"]["note"]
        assert "二区 ¥1000.00" in response.data["draft"]["record"]["note"]
    else:
        assert draft.payload["amount"] == "1000.00"
        assert model.call_count == 1


def test_ai_claim_draft_shows_the_published_reward_range(laboratory, monkeypatch):
    lab = laboratory
    pk = publish(lab, reward_tiers=TIERS, amount=None)
    monkeypatch.setattr(agent_views, "_config", lambda: ("test", "test", "test"))
    monkeypatch.setattr(agent_views, "_redis_counter", lambda *args: 0)
    monkeypatch.setattr(agent_views, "_call_deepseek_tools", Mock(return_value={
        "intent": "cash_bounty", "bounty": {"action": "claim", "target_id": pk},
    }))
    response = lab["client"](lab["member"]).post(
        lab["base"] + "agent/chat/", {"project_id": str(lab["project"].id), "message": "领取这条现金悬赏"}, format="json"
    )
    assert response.status_code == 200, response.content
    record = response.data["draft"]["record"]
    assert record["amount"] == "1000.00–2000.00"
    assert "一区 ¥2000.00" in record["note"] and "二区 ¥1000.00" in record["note"]


def test_ai_asks_for_a_reward_tier_before_preparing_acceptance(laboratory, monkeypatch):
    lab = laboratory
    pk = publish(lab, reward_tiers=TIERS, amount=None)
    assert action(lab, pk, "claim", lab["member"]).status_code == 200
    assert action(lab, pk, "submit", lab["member"], evidence="论文录用证明").status_code == 200
    monkeypatch.setattr(agent_views, "_config", lambda: ("test", "test", "test"))
    monkeypatch.setattr(agent_views, "_redis_counter", lambda *args: 0)
    monkeypatch.setattr(agent_views, "_call_deepseek", Mock(return_value={
        "intent": "cash_bounty", "bounty": {"action": "accept", "target_id": pk},
    }))
    response = lab["client"](lab["lead"]).post(
        lab["base"] + "agent/chat/", {"project_id": str(lab["project"].id), "message": "验收通过"}, format="json"
    )
    assert response.status_code == 200, response.content
    assert response.data["intent"] == "needs_input"
    assert "一区" in response.data["question"] and "二区" in response.data["question"]
    assert not AgentAction.objects.exists()
    assert CashBounty.objects.get(id=pk).status == "submitted"
