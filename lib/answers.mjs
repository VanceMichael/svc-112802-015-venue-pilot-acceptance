import { loadDataset, resolveAt } from './model.mjs';
import {
  adminView,
  buyerView,
  evaluateSignoff,
  venueObligations,
  volunteerView,
} from './domain.mjs';

const usage = `用法：node lib/answers.mjs [问题编号] [--at 时刻]
问题：
  1  下一队志愿者哪里能去（含被收窄/撤回的展室与人群）
  2  供应商哪些工作有资格验收、哪些仍在等待
  3  馆方后续还承担什么义务
省略问题编号则依次输出 1-3。`;

function parseArgs(argv) {
  const args = { question: null, at: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--at') {
      args.at = argv[++i];
    } else if (/^[123]$/.test(argv[i])) {
      args.question = Number(argv[i]);
    } else {
      throw new Error(usage);
    }
  }
  return args;
}

function volunteerAnswer(view) {
  const lines = ['【问题1】下一队志愿者可进入范围（以馆方当前有效许可为准，现场仍需核对）'];
  for (const site of view.accessibleSites) {
    lines.push(
      `- ${site.site} / ${site.pilot}（${site.purpose}，许可 ${site.currentGrant}，${site.effectiveAt} 生效）：房间 ${site.rooms.join('、')}；人群 ${site.visitorGroups.join('、')}`,
    );
    if (site.withdrawnRooms.length) {
      lines.push(`  已撤回展室：${site.withdrawnRooms.join('、')}`);
    }
    if (site.withdrawnVisitorGroups.length) {
      lines.push(`  已撤回人群：${site.withdrawnVisitorGroups.join('、')}`);
    }
  }
  lines.push('注：志愿者/受邀人群的受控试用不等于对普通观众开放。');
  return lines;
}

function acceptanceAnswer(dataset, at, buyer, admin) {
  const lines = ['【问题2】供应商工作的验收资格'];
  for (const stage of buyer.stages) {
    lines.push(
      `■ ${stage.pilot} ${stage.deliverable}（款项上限 ${stage.paymentCapCents}，已到账 ${stage.paidCents}）`,
    );
    if (stage.items.length === 0) {
      lines.push('  - 暂无验收记录');
      continue;
    }
    for (const item of stage.items) {
      lines.push(
        `  - ${item.signoff} @ ${item.site}：${item.status}；要求版本 ${item.requiredRevision}，见证版本 ${item.seenRevision ?? '无'}；签字 ${item.signedAt ?? '未取得'}`,
      );
      for (const blocker of item.blockers) {
        lines.push(`      等待[${blocker.code}]：${blocker.detail}`);
      }
      if (item.blockers.length === 0 && item.paidCents < item.paymentCapCents) {
        lines.push(
          `      等待[付款]：阶段款上限 ${item.paymentCapCents}，已到账 ${item.paidCents}，尚无该馆点到账记录或仍有未到账款`,
        );
      }
    }
  }
  lines.push('发布受理：');
  for (const site of admin.openSites) {
    lines.push(`- 已开放 ${site.site} 房间 ${site.rooms.join('、')}（回执 ${site.platformReceipt.id}）`);
  }
  for (const site of admin.acceptedButNotPublished) {
    lines.push(
      `- 已具备正式验收但未发布：${site.site}（平台回执：${site.platformReceipt ? site.platformReceipt.kind : '尚无回执'}）`,
    );
  }
  lines.push('试用阶段验收只触发阶段付款，不自动开放公众；单馆证据不能替代另一馆同意或签字。');
  // 保持 dataset/at 被引用语义清晰：逐条给出证据执行时有效性摘要。
  for (const signoff of dataset.signoff) {
    const evaluation = evaluateSignoff(dataset, signoff, at);
    if (evaluation.evidence) {
      lines.push(
        `证据 ${evaluation.evidence.observation}（${evaluation.evidence.source}）执行时在许可内：${evaluation.evidence.validAtExecution ? '是' : '否'}；复用授权：${evaluation.evidence.reuseAuthorized ?? '不涉及'}`,
      );
    }
  }
  return lines;
}

function obligationsAnswer(view) {
  const lines = ['【问题3】馆方后续义务'];
  if (view.obligations.length === 0) {
    lines.push('- 当前没有未履行的馆方义务');
    return lines;
  }
  for (const obligation of view.obligations) {
    lines.push(`- [${obligation.type}] ${obligation.site} / ${obligation.pilot}：${obligation.detail}`);
    for (const duty of obligation.duties) {
      lines.push(`    · ${duty}`);
    }
  }
  return lines;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataset = await loadDataset();
  const at = resolveAt(dataset, args.at);
  const sections = [];
  if (args.question === null || args.question === 1) {
    sections.push(...volunteerAnswer(volunteerView(dataset, at)));
  }
  if (args.question === null || args.question === 2) {
    sections.push(
      ...acceptanceAnswer(dataset, at, buyerView(dataset, at), adminView(dataset, at)),
    );
  }
  if (args.question === null || args.question === 3) {
    sections.push(...obligationsAnswer(venueObligations(dataset, at)));
  }
  sections.unshift(`评估时刻：${at.toISOString()}`);
  console.log(sections.join('\n'));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
