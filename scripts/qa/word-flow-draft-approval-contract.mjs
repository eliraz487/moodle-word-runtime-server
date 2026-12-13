import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const outputDirectory = await mkdtemp(path.join(tmpdir(), "word-flow-draft-approval-"));
process.env.WORD_FLOW_DRAFT_DIR = outputDirectory;

try {
  const { WordFlowDraftService } = await import("../../src/render/word-flow-draft.service.ts");
  const service = new WordFlowDraftService();
  const saved = await service.save({
    approved: false,
    draftKey: "qa:approval-contract",
    fileName: "qa-approval-contract.docx",
    parsedLesson: {
      meta: {},
      pages: [{ pageNumber: 1, pageTitle: "QA", contentBlocks: [], questions: [] }],
    },
    revision: 4,
    sourceLessonId: "qa-lesson",
    sourceOrigin: "drive",
  });
  const before = (
    await service.query({ includeParsedLesson: false, sourceLessonIds: ["qa-lesson"] })
  ).drafts[0];

  assert.equal(before.approved, false);
  const approved = await service.setApproval(saved.draftId, {
    approved: true,
    expectedRevision: 4,
    expectedSavedAt: before.savedAt,
  });
  assert.equal(approved.approved, true);
  await assert.rejects(
    service.setApproval(saved.draftId, {
      approved: false,
      expectedRevision: 4,
      expectedSavedAt: before.savedAt,
    }),
    /changed since it was loaded/,
  );

  console.log("word-flow draft approval contract passed");
} finally {
  await rm(outputDirectory, { recursive: true, force: true });
}
