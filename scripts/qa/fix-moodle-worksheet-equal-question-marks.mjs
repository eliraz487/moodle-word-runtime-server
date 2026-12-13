import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { JSDOM } from "jsdom";
import { request } from "playwright";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const part = argv[i];
    if (!part.startsWith("--")) {
      continue;
    }
    const key = part.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = "true";
      continue;
    }
    args[key] = next;
    i += 1;
  }
  return args;
}

function ensureNumber(value, label) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return parsed;
}

function parseHtml(html) {
  return new JSDOM(html).window.document;
}

function parseEditUrl(rawUrl) {
  const url = new URL(rawUrl);
  const cmid =
    url.searchParams.get("cmid")?.trim()
    || url.searchParams.get("id")?.trim()
    || "";
  if (!cmid) {
    throw new Error("Worksheet URL is missing cmid");
  }
  return {
    origin: url.origin,
    cmid,
    editUrl: `${url.origin}/mod/moeworksheets/edit.php?cmid=${cmid}`,
    restUrl: `${url.origin}/mod/moeworksheets/edit_rest.php`,
  };
}

function extractRestConfig(doc, html) {
  const sesskey =
    doc.querySelector("input[name='sesskey']")?.getAttribute("value")?.trim()
    || html.match(/"sesskey":"([^"]+)"/u)?.[1]
    || "";
  const moeworksheetsId = html.match(/"moeworksheetsid":"(\d+)"/u)?.[1]
    || new URL(
      doc.querySelector("a[data-action='addpagebreak']")?.getAttribute("href") ?? "",
      "https://artzi.lms.education.gov.il",
    ).searchParams.get("moeworksheetsid")
    || "";
  const courseId = html.match(/"courseid":"(\d+)"/u)?.[1]
    || html.match(/courseid=(\d+)/u)?.[1]
    || "";

  if (!sesskey || !moeworksheetsId || !courseId) {
    throw new Error("Failed to extract Moodle worksheet REST config");
  }

  return { sesskey, moeworksheetsId, courseId };
}

function extractWorksheetState(doc) {
  const maxGradeInput = doc.querySelector("form.moeworksheetssavegradesform input[name='maxgrade']");
  const maxGrade = maxGradeInput?.getAttribute("value")?.trim() ?? "";
  const slots = Array.from(doc.querySelectorAll(".slot")).map((slotNode, index) => {
    const slotIdRaw = slotNode.getAttribute("id")?.trim() ?? "";
    const slotIdMatch = slotIdRaw.match(/^slot-(\d+)$/u);
    const editLink = slotNode.querySelector(".activityinstance a[href*='/question/bank/editquestion/question.php']");
    const previewLink = slotNode.querySelector("a.preview[href*='maxmark=']");
    const questionName = slotNode.querySelector(".questionname")?.textContent?.trim() ?? "";
    const visibleMaxMark = slotNode.querySelector(".instancemaxmark")?.textContent?.trim() ?? "";
    const previewUrl = previewLink?.getAttribute("href")?.trim() ?? "";
    const previewMaxMark = previewUrl
      ? new URL(previewUrl, "https://artzi.lms.education.gov.il").searchParams.get("maxmark") ?? ""
      : "";
    return {
      order: index + 1,
      slotId: slotIdMatch ? ensureNumber(slotIdMatch[1], "slotId") : null,
      questionId: editLink
        ? ensureNumber(
          new URL(editLink.getAttribute("href"), "https://artzi.lms.education.gov.il")
            .searchParams.get("id"),
          "questionId",
        )
        : null,
      questionName,
      visibleMaxMark,
      previewMaxMark,
      previewUrl,
    };
  });

  return {
    maxGrade,
    slots,
  };
}

function formatTargetMark(questionCount) {
  return (100 / questionCount).toFixed(7);
}

function marksNeedUpdate(currentValue, targetValue) {
  const current = Number(currentValue);
  const target = Number(targetValue);
  if (!Number.isFinite(current)) {
    return true;
  }
  return Math.abs(current - target) > 0.0000005;
}

async function fetchEditPage(context, editUrl) {
  const response = await context.get(editUrl, { failOnStatusCode: false });
  const html = await response.text();
  if (!response.ok()) {
    throw new Error(`Failed to load worksheet edit page: HTTP ${response.status()}`);
  }
  if (/\/login\//iu.test(response.url())) {
    throw new Error("Authentication failed while loading worksheet edit page");
  }
  return {
    url: response.url(),
    html,
    doc: parseHtml(html),
  };
}

async function updateSlotMaxMark(context, restUrl, restConfig, slotId, targetMark) {
  const response = await context.post(restUrl, {
    failOnStatusCode: false,
    form: {
      class: "resource",
      field: "updatemaxmark",
      maxmark: targetMark,
      id: String(slotId),
      sesskey: restConfig.sesskey,
      courseid: restConfig.courseId,
      moeworksheetsid: restConfig.moeworksheetsId,
    },
  });
  const body = await response.text();
  if (!response.ok()) {
    throw new Error(`Failed to update slot ${slotId}: HTTP ${response.status()}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`Failed to parse slot ${slotId} update response: ${body}`);
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, "instancemaxmark")) {
    throw new Error(`Unexpected slot ${slotId} update response: ${body}`);
  }
  return parsed;
}

function determineTargetTotal(maxGradeRaw) {
  const parsed = Number(maxGradeRaw);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 100;
}

function isApproximatelyEqual(a, b, epsilon = 0.0000005) {
  return Math.abs(a - b) <= epsilon;
}

async function runWorksheetFix(context, worksheetUrl) {
  const urls = parseEditUrl(worksheetUrl);
  const beforePage = await fetchEditPage(context, urls.editUrl);
  const restConfig = extractRestConfig(beforePage.doc, beforePage.html);
  const before = extractWorksheetState(beforePage.doc);
  const questionCount = before.slots.length;
  if (questionCount === 0) {
    throw new Error("Worksheet does not contain questions");
  }

  const targetTotal = determineTargetTotal(before.maxGrade);
  const targetMark = (targetTotal / questionCount).toFixed(7);
  const updates = [];

  for (const slot of before.slots) {
    if (!slot.slotId) {
      throw new Error(`Question ${slot.order} is missing slotId`);
    }
    if (!marksNeedUpdate(slot.previewMaxMark, targetMark)) {
      continue;
    }
    const response = await updateSlotMaxMark(
      context,
      urls.restUrl,
      restConfig,
      slot.slotId,
      targetMark,
    );
    updates.push({
      order: slot.order,
      slotId: slot.slotId,
      questionId: slot.questionId,
      questionName: slot.questionName,
      previousPreviewMaxMark: slot.previewMaxMark,
      responseInstancemaxmark: response.instancemaxmark ?? null,
      responseNewsummarks: response.newsummarks ?? null,
    });
  }

  const afterPage = await fetchEditPage(context, urls.editUrl);
  const after = extractWorksheetState(afterPage.doc);
  const targetMarkNumber = Number(targetMark);
  const equalSlots = after.slots.filter((slot) =>
    isApproximatelyEqual(Number(slot.previewMaxMark), targetMarkNumber)
  );
  const failedSlots = after.slots.filter((slot) =>
    !isApproximatelyEqual(Number(slot.previewMaxMark), targetMarkNumber)
  );
  const totalAssigned = after.slots.reduce(
    (sum, slot) => sum + (Number.isFinite(Number(slot.previewMaxMark)) ? Number(slot.previewMaxMark) : 0),
    0,
  );
  const report = {
    worksheetUrl: urls.editUrl,
    cmid: urls.cmid,
    targetTotal,
    targetMark,
    questionCount,
    updatedCount: updates.length,
    unchangedCount: questionCount - updates.length,
    before,
    after,
    updates,
    verification: {
      maxGrade: after.maxGrade,
      expectedMaxGrade: String(targetTotal),
      totalAssigned,
      expectedTotalAssigned: targetTotal,
      allQuestionsHavePositiveMark: after.slots.every((slot) => Number(slot.previewMaxMark) > 0),
      allQuestionsEqual: equalSlots.length === questionCount && failedSlots.length === 0,
      totalAssignedMatches: isApproximatelyEqual(totalAssigned, targetTotal, 0.0005),
      failedSlots,
    },
  };

  if (
    !report.verification.allQuestionsEqual
    || !report.verification.allQuestionsHavePositiveMark
    || !report.verification.totalAssignedMatches
  ) {
    throw new Error("Verification failed after maxmark update");
  }

  return report;
}

async function loadBatchTargets(reportPath, limit) {
  const raw = await fs.readFile(reportPath, "utf8");
  const parsed = JSON.parse(raw);
  const targets = Array.isArray(parsed.targets) ? parsed.targets : [];
  const sliced = Number.isInteger(limit) && limit > 0 ? targets.slice(0, limit) : targets;
  return {
    includedClusters: parsed.includedClusters ?? [],
    excludedWorks: parsed.excludedWorks ?? [],
    startedAt: parsed.startedAt ?? null,
    targets: sliced,
  };
}

async function writeJson(filePath, value) {
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function runSingle(args) {
  const worksheetUrl = args["worksheet-url"]?.trim()
    || "https://artzi.lms.education.gov.il/mod/moeworksheets/edit.php?cmid=1822057";
  const storageStatePath = path.resolve(
    args["storage-state"]?.trim() || "output/qa/live/moodle-storage-state.json",
  );
  const urls = parseEditUrl(worksheetUrl);
  const outputDir = path.resolve(
    args["output-dir"]?.trim()
      || `output/qa/live/fix-moodle-worksheet-equal-question-marks-${urls.cmid}-2026-04-28`,
  );

  await fs.mkdir(outputDir, { recursive: true });

  const context = await request.newContext({
    baseURL: urls.origin,
    storageState: storageStatePath,
  });

  try {
    const report = await runWorksheetFix(context, worksheetUrl);
    await writeJson(path.join(outputDir, "report.json"), report);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await context.dispose();
  }
}

async function runBatch(args) {
  const reportPath = path.resolve(args["report-path"]);
  const storageStatePath = path.resolve(
    args["storage-state"]?.trim() || "output/qa/live/moodle-storage-state.json",
  );
  const limitRaw = args.limit !== undefined ? Number(args.limit) : null;
  const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : null;
  const outputDir = path.resolve(
    args["output-dir"]?.trim()
      || "output/qa/live/fix-moodle-worksheet-equal-question-marks-2026-04-28-batch",
  );

  await fs.mkdir(outputDir, { recursive: true });

  const batch = await loadBatchTargets(reportPath, limit);
  const context = await request.newContext({
    baseURL: "https://artzi.lms.education.gov.il",
    storageState: storageStatePath,
  });

  try {
    const results = [];
    for (const target of batch.targets) {
      const resultBase = {
        cluster: target.cluster ?? null,
        unitId: target.unitId ?? null,
        unitName: target.unitName ?? null,
        lessonId: target.lessonId ?? null,
        lessonName: target.lessonName ?? null,
        numbering: target.numbering ?? null,
        worksheetUrl: target.worksheetUrl ?? null,
        cmid: String(target.cmid ?? ""),
      };

      try {
        const report = await runWorksheetFix(context, target.worksheetUrl);
        results.push({
          ...resultBase,
          status: "ok",
          action: report.updatedCount > 0 ? "updated_existing_marks" : "already_equal",
          report,
          error: null,
        });
      } catch (error) {
        results.push({
          ...resultBase,
          status: "error",
          action: "error",
          report: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const summary = {
      startedAt: new Date().toISOString(),
      sourceReportPath: reportPath,
      includedClusters: batch.includedClusters,
      excludedWorks: batch.excludedWorks,
      targetCount: batch.targets.length,
      okCount: results.filter((result) => result.status === "ok").length,
      errorCount: results.filter((result) => result.status === "error").length,
      updatedCount: results.filter((result) => result.action === "updated_existing_marks").length,
      alreadyEqualCount: results.filter((result) => result.action === "already_equal").length,
    };

    await writeJson(path.join(outputDir, "summary.json"), summary);
    await writeJson(path.join(outputDir, "report.json"), { ...summary, results });

    if (summary.errorCount > 0) {
      throw new Error(`Batch completed with ${summary.errorCount} errors`);
    }

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await context.dispose();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args["report-path"]?.trim()) {
    await runBatch(args);
    return;
  }
  await runSingle(args);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
