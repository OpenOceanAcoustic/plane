/** Copyright (c) 2026 OpenOceanAcoustic and contributors. SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function setup(
  page: Page,
  {
    status = "open",
    selected = "target",
    missing = false,
    lead = false,
    failPayment = false,
    failSubmission = false,
    failPublication = false,
    rewardTiers = [],
  }: {
    status?: string;
    selected?: string;
    missing?: boolean;
    lead?: boolean;
    failPayment?: boolean;
    failSubmission?: boolean;
    failPublication?: boolean;
    rewardTiers?: { name: string; amount: string }[];
  } = {}
) {
  let currentStatus = status;
  let currentAmount = rewardTiers.length ? String(Math.max(...rewardTiers.map((tier) => Number(tier.amount)))) : "5.00";
  let selectedRewardTier = "";
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/auth/get-csrf-token/", (route) => route.fulfill({ json: { csrf_token: "test-csrf" } }));
  await page.route("**/api/workspaces/lab/lab/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/planner/"))
      return route.fulfill({
        json: {
          user_id: "member",
          projects: [{ id: "project", name: "测试项目", lead }],
          folders: [],
          items: [],
          categories: [],
          timezone: "Asia/Shanghai",
          week_start: 1,
          step_minutes: 15,
        },
      });
    if (path.endsWith("/finance/overview/")) return route.fulfill({ json: { accounts: [] } });
    if (path.endsWith("/cash-bounties/target/claim/")) {
      writes.push({ path, body: route.request().postDataJSON() });
      currentStatus = "claimed";
      return route.fulfill({ json: {} });
    }
    if (path.endsWith("/cash-bounties/target/submit/")) {
      writes.push({ path, body: route.request().postDataJSON() });
      if (failSubmission) return route.fulfill({ status: 400, json: { detail: "提交暂时失败" } });
      currentStatus = "submitted";
      return route.fulfill({ json: {} });
    }
    if (path.endsWith("/cash-bounties/target/accept/")) {
      writes.push({ path, body: route.request().postDataJSON() });
      const tier = rewardTiers.find((item) => item.name === writes.at(-1)?.body.reward_tier);
      if (tier) {
        currentAmount = tier.amount;
        selectedRewardTier = tier.name;
      }
      currentStatus = "accepted";
      return route.fulfill({ json: {} });
    }
    if (path.endsWith("/cash-bounties/target/pay/")) {
      writes.push({ path, body: route.request().postDataJSON() });
      if (failPayment) return route.fulfill({ status: 400, json: { detail: "项目现金余额不足" } });
      currentStatus = "paid";
      return route.fulfill({ json: {} });
    }
    if (path.endsWith("/cash-bounties/") && route.request().method() === "POST") {
      writes.push({ path, body: route.request().postDataJSON() });
      if (failPublication) return route.fulfill({ status: 400, json: { detail: "发布暂时失败" } });
      return route.fulfill({ status: 201, json: { id: "created" } });
    }
    if (path.endsWith("/cash-bounties/"))
      return route.fulfill({
        json: missing
          ? []
          : [
              {
                id: "target",
                project_id: "project",
                project: "测试项目",
                title: "UI点击测试",
                amount: currentAmount,
                reward_tiers: rewardTiers,
                selected_reward_tier: selectedRewardTier,
                status: currentStatus,
                publisher: { id: "lead", name: "负责人" },
                reviewer: { id: "lead", name: "负责人" },
                claimed_by: currentStatus === "claimed" ? { id: "member", name: "成员" } : null,
                deliverable: "提交已测步骤和文字反馈",
                criteria: "按步骤操作，发现问题也算有效反馈",
                can_claim: currentStatus === "open",
                can_submit: currentStatus === "claimed",
                can_accept: lead && currentStatus === "submitted",
                can_pay: lead && currentStatus === "accepted",
              },
              {
                id: "another",
                project_id: "project",
                project: "测试项目",
                title: "其他开放任务",
                amount: "7.00",
                status: "open",
                deliverable: "其他交付",
                criteria: "",
                can_claim: true,
              },
            ],
      });
    return route.fulfill({ json: [] });
  });
  await page.goto(`/cash-bounties${selected ? `?bounty_id=${selected}` : ""}`);
  return writes;
}

test("a cash bounty deep link shows the exact task and keeps it visible after claiming", async ({ page }) => {
  const writes = await setup(page);
  const card = page.getByRole("article", { name: "UI点击测试", exact: true });
  await expect(card).toContainText("¥5.00");
  await expect(card).toContainText("提交已测步骤和文字反馈");
  await expect(card).toContainText("按步骤操作，发现问题也算有效反馈");
  await expect(page.getByRole("article", { name: "其他开放任务" })).toHaveCount(0);
  expect(writes).toEqual([]);
  await card.getByRole("button", { name: "我要接" }).click();
  await expect(card.getByRole("button", { name: "提交成果" })).toBeVisible();
  expect(writes).toHaveLength(1);
  await page.getByRole("button", { name: "查看全部现金悬赏" }).click();
  await expect(page.getByRole("article", { name: "其他开放任务" })).toBeVisible();
});

for (const status of ["claimed", "submitted", "accepted", "paid", "cancelled", "proposed"]) {
  test(`a deep link remains visible for a ${status} task outside the default open filter`, async ({ page }) => {
    await setup(page, { status });
    await expect(page.getByRole("article", { name: "UI点击测试", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "我要接" })).toHaveCount(0);
  });
}

test("an unavailable target has an explicit error and can return to the full list", async ({ page }) => {
  await setup(page, { selected: "missing" });
  await expect(page.getByRole("alert")).toHaveText("悬赏不存在或你暂无查看权限。");
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.getByRole("button", { name: "查看全部现金悬赏" }).click();
  await expect(page.getByRole("article", { name: "UI点击测试" })).toBeVisible();
});

test("a short paper bounty publishes for 1000 yuan without a template or optional fields", async ({ page }) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await expect(dialog.locator("textarea:visible")).toHaveCount(1);
  await expect(dialog.getByLabel("项目", { exact: true })).toHaveValue("project");
  await expect(dialog.getByLabel("模板类型")).toBeHidden();
  await dialog.getByLabel("任务名称", { exact: true }).fill("完成一篇论文");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("1000");
  await dialog.getByLabel("任务说明与验收要求").fill("完成指定主题论文，提交全文和录用证明，录用后验收。");
  await dialog.getByRole("button", { name: "发布", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toEqual({
    project_id: "project",
    title: "完成一篇论文",
    amount: "1000",
    deliverable: "完成指定主题论文，提交全文和录用证明，录用后验收。",
    due_at: null,
  });
});

test("publishing requires only a name valid positive amount and nonblank task description", async ({ page }) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  const publish = dialog.getByRole("button", { name: "发布", exact: true });
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("任务名称", { exact: true }).fill("整理数据");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("10");
  await dialog.getByLabel("任务说明与验收要求").fill("   ");
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("任务说明与验收要求").fill("整理数据并提交表格。");
  await expect(publish).toBeEnabled();
  await dialog.getByLabel("任务名称", { exact: true }).fill(" ");
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("任务名称", { exact: true }).fill("整理数据");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("0");
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("现金赏金", { exact: true }).fill("0.01");
  await expect(publish).toBeEnabled();
  expect(writes).toHaveLength(0);
});

test("ordinary members can propose non-testing work using the same compact form", async ({ page }) => {
  const writes = await setup(page, { selected: "" });
  await page.getByRole("button", { name: "提议现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "提议现金悬赏", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("整理实验数据");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("300");
  await dialog.getByLabel("任务说明与验收要求").fill("合并实验数据表并核对缺失值，交付一份完整表格。");
  await dialog.getByRole("button", { name: "提交审批", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("现金悬赏提议已提交，等待负责人审批。", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ title: "整理实验数据", amount: "300", project_id: "project" });
});

test("an optional detailed test template combines scope steps and acceptance into one description", async ({
  page,
}) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await dialog.getByText("参考模板（可选）", { exact: true }).click();
  await expect(dialog.getByLabel("测试类型")).toHaveCount(0);
  await dialog.getByLabel("模板类型").selectOption("test");
  await expect(dialog.getByLabel("测试类型")).toHaveValue("custom");
  await expect(dialog.getByLabel("测试类型").locator("option")).toHaveCount(7);
  await dialog.getByLabel("测试类型").selectOption("state");
  await expect(dialog.getByLabel("任务说明与验收要求")).toHaveValue("");
  await dialog.getByRole("button", { name: "填入模板", exact: true }).click();
  const description = dialog.getByLabel("任务说明与验收要求");
  await expect(description).toHaveValue(/\/lab\/lab\/cash/);
  await expect(description).toHaveValue(/可接单.*我的.*待审批.*全部/);
  await expect(description).toHaveValue(/发现产品问题同样属于有效测试/);
  await expect(description).toHaveValue(/无需开发页面、编写代码或上传截图/);
  await expect(dialog.locator("textarea")).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: "发布", exact: true })).toBeDisabled();
  await dialog.getByLabel("现金赏金", { exact: true }).fill("5");
  await dialog.getByRole("button", { name: "发布", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ title: "现金悬赏页面人工测试", amount: "5" });
  expect(Object.keys(writes[0].body).toSorted()).toEqual(["amount", "deliverable", "due_at", "project_id", "title"]);
});

test("template changes are opt-in and appending keeps the existing title amount and description", async ({ page }) => {
  await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("已经写好的任务");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("1000");
  const description = dialog.getByLabel("任务说明与验收要求");
  await description.fill("保留我的论文主题与约定。");
  await dialog.getByText("参考模板（可选）", { exact: true }).click();
  await dialog.getByLabel("模板类型").selectOption("paper");
  await expect(description).toHaveValue("保留我的论文主题与约定。");
  await dialog.getByRole("button", { name: "追加模板", exact: true }).click();
  const appended = await description.inputValue();
  expect(appended).toMatch(/^保留我的论文主题与约定。/);
  expect(appended).toContain("论文");
  await expect(dialog.getByLabel("任务名称", { exact: true })).toHaveValue("已经写好的任务");
  await expect(dialog.getByLabel("现金赏金", { exact: true })).toHaveValue("1000");
  await dialog.getByLabel("模板类型").selectOption("general");
  await expect(description).toHaveValue(appended);
  await dialog.getByLabel("模板类型").selectOption("test");
  await dialog.getByLabel("测试类型").selectOption("form");
  await expect(description).toHaveValue(appended);
});

test("all detailed test options fill the combined description and preserve the chosen title and amount", async ({
  page,
}) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("我的自定义测试");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("12");
  await dialog.getByText("参考模板（可选）", { exact: true }).click();
  await dialog.getByLabel("模板类型").selectOption("test");
  const description = dialog.getByLabel("任务说明与验收要求");
  // Exercise successive template choices in the same draft.
  /* oxlint-disable no-await-in-loop */
  for (const [kind, expected] of [
    ["form", /关闭表单，不点击发布/],
    ["navigation", /同一标题、项目和金额/],
    ["layout", /文字重叠/],
    ["permission", /不切换他人账号/],
    ["workflow", /尚未发生的环节先注明未覆盖/],
  ] as const) {
    await description.fill("");
    await dialog.getByLabel("测试类型").selectOption(kind);
    await expect(description).toHaveValue("");
    await dialog.getByRole("button", { name: "填入模板", exact: true }).click();
    await expect(description).toHaveValue(expected);
    await expect(dialog.getByLabel("现金赏金", { exact: true })).toHaveValue("12");
    await expect(dialog.getByLabel("任务名称", { exact: true })).toHaveValue("我的自定义测试");
  }
  /* oxlint-enable no-await-in-loop */
  await dialog.getByRole("button", { name: "发布", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({ title: "我的自定义测试", amount: "12" });
  expect(writes[0].body.deliverable).toContain("尚未发生的环节先注明未覆盖");
});

test("publication failures retain the draft while closing and reopening starts a fresh form", async ({ page }) => {
  const writes = await setup(page, { lead: true, selected: "", failPublication: true });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("待发布的论文");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("1000");
  await dialog.getByLabel("任务说明与验收要求").fill("提交论文全文，录用后验收。");
  await dialog.getByLabel("截止时间（可选）").fill("2026-12-01T12:00");
  await dialog.getByText("参考模板（可选）", { exact: true }).click();
  await dialog.getByLabel("模板类型").selectOption("paper");
  await dialog.getByRole("button", { name: "发布", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("发布暂时失败");
  await expect(dialog.getByLabel("任务名称", { exact: true })).toHaveValue("待发布的论文");
  await expect(dialog.getByLabel("现金赏金", { exact: true })).toHaveValue("1000");
  await expect(dialog.getByLabel("任务说明与验收要求")).toHaveValue("提交论文全文，录用后验收。");
  await expect(dialog.getByLabel("截止时间（可选）")).toHaveValue("2026-12-01T12:00");
  await expect(dialog.getByLabel("模板类型")).toHaveValue("paper");
  expect(writes).toHaveLength(1);
  await dialog.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  await expect(dialog.getByLabel("任务名称", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("现金赏金", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("任务说明与验收要求")).toHaveValue("");
  await expect(dialog.getByLabel("截止时间（可选）")).toHaveValue("");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByLabel("赏金方式")).toHaveValue("fixed");
  await dialog.getByText("参考模板（可选）", { exact: true }).click();
  await expect(dialog.getByLabel("模板类型")).toHaveValue("general");
  await dialog.getByLabel("模板类型").selectOption("test");
  await expect(dialog.getByLabel("测试类型")).toHaveValue("custom");
});

test("one paper bounty publishes named reward tiers and validates incomplete or duplicate tiers", async ({ page }) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  const publish = dialog.getByRole("button", { name: "发布", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("按分区奖励论文");
  await dialog.getByLabel("任务说明与验收要求").fill("提交全文及录用证明，验收时按实际分区确定奖励。");
  await dialog.getByLabel("赏金方式").selectOption("tiered");
  await expect(dialog.getByLabel("现金赏金", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "删除档位 1", exact: true })).toBeDisabled();
  await dialog.getByLabel("档位名称 1", { exact: true }).fill("一区");
  await dialog.getByLabel("档位金额 1", { exact: true }).fill("3000");
  await expect(publish).toBeDisabled();
  await dialog.getByLabel("档位名称 2", { exact: true }).fill("一区");
  await dialog.getByLabel("档位金额 2", { exact: true }).fill("1000");
  await expect(publish).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("档位名称不能重复");
  await dialog.getByLabel("档位名称 2", { exact: true }).fill("二区");
  await expect(publish).toBeEnabled();
  await dialog.getByRole("button", { name: "添加档位", exact: true }).click();
  await expect(publish).toBeDisabled();
  await dialog.getByRole("button", { name: "删除档位 3", exact: true }).click();
  await publish.click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({
    project_id: "project",
    title: "按分区奖励论文",
    reward_tiers: [
      { name: "一区", amount: "3000" },
      { name: "二区", amount: "1000" },
    ],
    due_at: null,
  });
  expect(writes[0].body).not.toHaveProperty("amount");
});

test("switching back to a fixed amount excludes unused tier fields from publication", async ({ page }) => {
  const writes = await setup(page, { lead: true, selected: "" });
  await page.getByRole("button", { name: "发布现金悬赏", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "发布现金悬赏", exact: true });
  await dialog.getByLabel("任务名称", { exact: true }).fill("固定论文奖励");
  await dialog.getByLabel("任务说明与验收要求").fill("提交论文和录用证明。");
  await dialog.getByLabel("赏金方式").selectOption("tiered");
  await dialog.getByLabel("档位名称 1", { exact: true }).fill("一区");
  await dialog.getByLabel("档位金额 1", { exact: true }).fill("3000");
  await dialog.getByLabel("赏金方式").selectOption("fixed");
  await dialog.getByLabel("现金赏金", { exact: true }).fill("1000");
  await dialog.getByRole("button", { name: "发布", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(writes[0].body.amount).toBe("1000");
  expect(writes[0].body).not.toHaveProperty("reward_tiers");
});

test("tiered acceptance requires an explicit tier and uses its amount for payment", async ({ page }) => {
  const writes = await setup(page, {
    status: "submitted",
    lead: true,
    rewardTiers: [
      { name: "一区", amount: "3000.00" },
      { name: "二区", amount: "1000.00" },
    ],
  });
  const card = page.getByRole("article", { name: "UI点击测试", exact: true });
  await expect(card).toContainText("¥1,000.00");
  await expect(card).toContainText("¥3,000.00");
  await expect(card).toContainText("一区");
  await expect(card).toContainText("二区");
  await card.getByRole("button", { name: "验收成果", exact: true }).click();
  const acceptance = page.getByRole("dialog", { name: "验收成果", exact: true });
  await expect(acceptance.getByLabel("奖励档位")).toHaveValue("");
  await expect(acceptance.getByRole("button", { name: "验收通过", exact: true })).toBeDisabled();
  expect(writes).toHaveLength(0);
  await acceptance.getByLabel("奖励档位").selectOption("二区");
  await acceptance.getByRole("button", { name: "验收通过", exact: true }).click();
  await expect(acceptance).toBeHidden();
  expect(writes).toHaveLength(1);
  expect(writes[0].body.reward_tier).toBe("二区");
  expect(writes[0].path).toMatch(/accept\/$/);
  await card.getByRole("button", { name: "登记付款 ¥1,000.00", exact: true }).click();
  const payment = page.getByRole("dialog", { name: "登记线下付款", exact: true });
  await expect(payment).toContainText("¥1,000.00");
  await expect(payment).not.toContainText("¥3,000.00");
  await payment.getByLabel("付款凭证或测试记账说明").fill("流程测试记账，未实际转账");
  await payment.getByRole("button", { name: "确认登记付款", exact: true }).click();
  await expect(card).toContainText("已登记付款");
  expect(writes).toHaveLength(2);
  expect(writes[1].path).toMatch(/pay\/$/);
});

test("acceptance does not post a payment and payment registration needs its own proof", async ({ page }) => {
  const writes = await setup(page, { status: "submitted", lead: true });
  const card = page.getByRole("article", { name: "UI点击测试", exact: true });
  await card.getByRole("button", { name: "验收成果", exact: true }).click();
  const acceptance = page.getByRole("dialog", { name: "验收成果", exact: true });
  await acceptance.getByLabel("验收意见（可选）").fill("合成测试报告通过");
  await acceptance.getByRole("button", { name: "验收通过", exact: true }).click();
  await expect(card.getByRole("button", { name: "登记付款 ¥5.00" })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toMatch(/accept\/$/);
  await card.getByRole("button", { name: "登记付款 ¥5.00" }).click();
  const payment = page.getByRole("dialog", { name: "登记线下付款", exact: true });
  await expect(payment).toContainText("不会发起银行卡、微信或支付宝转账");
  await payment.getByRole("button", { name: "确认登记付款" }).click();
  expect(writes).toHaveLength(1);
  await payment.getByLabel("付款凭证或测试记账说明").fill("流程测试记账，未实际转账");
  await payment.getByRole("button", { name: "确认登记付款" }).click();
  await expect(card).toContainText("已登记付款");
  expect(writes).toHaveLength(2);
  expect(writes[1].body.payment_evidence).toBe("流程测试记账，未实际转账");
});

test("failed payment registration keeps the entered proof and does not show paid", async ({ page }) => {
  await setup(page, { status: "accepted", lead: true, failPayment: true });
  const card = page.getByRole("article", { name: "UI点击测试", exact: true });
  await card.getByRole("button", { name: "登记付款 ¥5.00" }).click();
  const dialog = page.getByRole("dialog", { name: "登记线下付款", exact: true });
  await dialog.getByLabel("付款凭证或测试记账说明").fill("流程测试记账，未实际转账");
  await dialog.getByRole("button", { name: "确认登记付款" }).click();
  await expect(dialog.getByLabel("付款凭证或测试记账说明")).toHaveValue("流程测试记账，未实际转账");
  await expect(dialog.getByRole("alert")).toContainText("余额不足");
  await dialog.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await expect(card).not.toContainText("已登记付款");
});

for (const result of ["pass", "fail", "blocked"]) {
  test(`manual ${result} feedback can be submitted as text without a screenshot`, async ({ page }) => {
    const writes = await setup(page, { status: "claimed" });
    const card = page.getByRole("article", { name: "UI点击测试", exact: true });
    await card.getByRole("button", { name: "提交成果" }).click();
    const dialog = page.getByRole("dialog", { name: "提交成果", exact: true });
    await dialog.getByLabel("反馈方式").selectOption("test");
    await dialog.getByLabel("测试结论").selectOption(result);
    await dialog.getByRole("button", { name: "提交验收" }).click();
    expect(writes).toHaveLength(0);
    await dialog.getByLabel("已测步骤与实际结果").fill("点击我的、全部，记录列表结果");
    if (result !== "pass") {
      await dialog.getByRole("button", { name: "提交验收" }).click();
      expect(writes).toHaveLength(0);
      await dialog.getByLabel("问题或无法测试的原因").fill("点击全部后空白，预期显示任务");
    }
    await expect(dialog.locator('input[type="file"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "提交验收" }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText("待验收");
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toMatchObject({
      feedback_mode: "test",
      test_result: result,
      test_steps: "点击我的、全部，记录列表结果",
    });
    expect(writes[0].path).toMatch(/submit\/$/);
  });
}

test("failed report submission preserves the result and written feedback for retry", async ({ page }) => {
  await setup(page, { status: "claimed", failSubmission: true });
  await page.getByRole("button", { name: "提交成果" }).click();
  const dialog = page.getByRole("dialog", { name: "提交成果", exact: true });
  await dialog.getByLabel("反馈方式").selectOption("test");
  await dialog.getByLabel("测试结论").selectOption("fail");
  await dialog.getByLabel("已测步骤与实际结果").fill("点击全部后列表空白");
  await dialog.getByLabel("问题或无法测试的原因").fill("预期显示任务，实际空白");
  await dialog.getByRole("button", { name: "提交验收" }).click();
  await expect(dialog.getByRole("alert")).toContainText("提交暂时失败");
  await expect(dialog.getByLabel("测试结论")).toHaveValue("fail");
  await expect(dialog.getByLabel("已测步骤与实际结果")).toHaveValue("点击全部后列表空白");
  await expect(dialog.getByLabel("问题或无法测试的原因")).toHaveValue("预期显示任务，实际空白");
});

test("ordinary delivery notes still submit through the existing text mode", async ({ page }) => {
  const writes = await setup(page, { status: "claimed" });
  await page.getByRole("button", { name: "提交成果" }).click();
  const dialog = page.getByRole("dialog", { name: "提交成果", exact: true });
  await dialog.getByLabel("成果、链接或交付说明").fill("普通文字交付说明");
  await dialog.getByRole("button", { name: "提交验收" }).click();
  await expect(dialog).toBeHidden();
  expect(writes[0].body).toMatchObject({ feedback_mode: "text", evidence: "普通文字交付说明" });
});
