import assert from "node:assert/strict";
import { MoodleWorksheetPublishJobService } from "../../src/render/moodle-worksheet-publish-job.service.ts";

const recordedPublications = [];
let batchCallCount = 0;
const fakeSyncService = {
  async syncWorksheetBatch(input, options = {}) {
    batchCallCount += 1;
    const results = [];
    for (const [index, worksheet] of input.worksheets.entries()) {
      const item = {
        clientId: worksheet.clientId,
        result: {
          cmid: String(9000 + index),
          finalContentCount: index + 1,
          finalQuestionCount: index + 2,
          worksheetCreatedName: `Worksheet ${index + 1}`,
          worksheetCreatedUrl: `https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=${9000 + index}`,
          worksheetSettingsUrl: `https://artzi.lms.education.gov.il/course/modedit.php?update=${9000 + index}`,
        },
        status: "success",
      };
      results.push(item);
      await options.onProgress?.({
        completedCount: results.length,
        item,
        totalCount: input.worksheets.length,
      });
    }

    return {
      results,
      target: {
        beforeModuleId: null,
        courseId: "16861",
        origin: "https://artzi.lms.education.gov.il",
        sectionNumber: "45",
      },
    };
  },
};
const fakeDraftService = {
  async recordPublication(draftId, publication) {
    recordedPublications.push({ draftId, publication });
  },
};

const service = new MoodleWorksheetPublishJobService(fakeSyncService, fakeDraftService);
const created = service.create({
  credentials: { password: "secret-value", username: "author" },
  targetCreateUrl:
    "https://artzi.lms.education.gov.il/course/modedit.php?add=moeworksheets&type&course=16861&section=45&return=0&beforemod=0",
  worksheets: [
    { clientId: "lesson-1", draftId: "draft-1", moduleXml: "<quiz />" },
    { clientId: "lesson-2", draftId: "draft-2", moduleXml: "<quiz />" },
    { clientId: "lesson-3", draftId: "draft-3", moduleXml: "<quiz />" },
    { clientId: "lesson-4", draftId: "draft-4", moduleXml: "<quiz />" },
    { clientId: "lesson-5", draftId: "draft-5", moduleXml: "<quiz />" },
    { clientId: "lesson-6", draftId: "draft-6", moduleXml: "<quiz />" },
  ],
});

assert.equal(created.status, "queued");
assert.equal(created.completedCount, 0);
assert.equal(JSON.stringify(created).includes("secret-value"), false);

let finished = service.get(created.jobId);
for (let attempt = 0; attempt < 100 && finished?.status !== "succeeded"; attempt += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  finished = service.get(created.jobId);
}

assert.ok(finished);
assert.equal(finished.status, "succeeded");
assert.equal(batchCallCount, 1);
assert.equal(finished.completedCount, 6);
assert.equal(finished.totalCount, 6);
assert.equal(finished.results.length, 6);
assert.equal(finished.target.courseId, "16861");
assert.equal(typeof finished.durationMs, "number");
assert.ok(finished.startedAt);
assert.ok(finished.finishedAt);
assert.equal(JSON.stringify(finished).includes("secret-value"), false);
assert.deepEqual(
  recordedPublications.map((entry) => entry.draftId),
  ["draft-1", "draft-2", "draft-3", "draft-4", "draft-5", "draft-6"],
);

console.log("Moodle asynchronous publish job contract QA passed.");
