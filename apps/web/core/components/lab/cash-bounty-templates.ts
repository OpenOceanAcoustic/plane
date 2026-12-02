/** Copyright (c) 2026 OpenOceanAcoustic and contributors. SPDX-License-Identifier: AGPL-3.0-only */
import { cashTestTemplate, type CashTestKind } from "./cash-bounty-test-templates";

export const cashBountyTemplateOptions = [
  { id: "general", label: "通用任务" },
  { id: "paper", label: "论文成果" },
  { id: "test", label: "人工测试" },
] as const;

export type CashBountyTemplateKind = (typeof cashBountyTemplateOptions)[number]["id"];

export function cashBountyTemplate(kind: CashBountyTemplateKind, testKind: CashTestKind | "custom", slug: string) {
  if (kind === "paper") {
    return {
      title: "论文成果悬赏",
      deliverable:
        "任务要求：完成一篇关于【研究主题】的论文。\n交付内容：论文全文、必要的研究材料及【投稿/录用/发表证明】。\n验收要求：达到【目标期刊或分区，注明分区体系及年份】要求，以【完成初稿/录用/正式发表】为验收节点。",
    };
  }
  if (kind === "test") {
    if (testKind === "custom") {
      return {
        title: "人工测试悬赏",
        deliverable:
          "测试要求：测试【对象或入口】，重点检查【操作、范围和预期结果】。\n交付内容：写明实际操作、测试结果及问题；未覆盖项注明原因。\n验收要求：反馈可核对，问题能定位；发现问题也属于有效测试。",
      };
    }
    const template = cashTestTemplate(testKind, slug);
    return {
      title: template.title,
      deliverable: `测试要求：\n${template.target}\n\n操作步骤：\n${template.steps}\n\n交付内容：\n${template.deliverable}\n\n验收要求：\n${template.criteria}`,
    };
  }
  return {
    title: "",
    deliverable: "任务要求：【要完成的事情】\n交付内容：【成果、文件或链接】\n验收要求：【怎样算完成】",
  };
}
