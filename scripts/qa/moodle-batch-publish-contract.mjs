import assert from "node:assert/strict";
import {
  MoodleQuestionSyncService,
  parseMoodleWorksheetBatchTarget,
} from "../../src/render/moodle-question-sync.service.ts";
import { isSecureCredentialRequest } from "../../src/render/render.controller.ts";

const validUrl =
  "https://artzi.lms.education.gov.il/course/modedit.php?add=moeworksheets&type&course=16861&section=3&return=0&beforemod=1835984";

assert.deepEqual(parseMoodleWorksheetBatchTarget(validUrl), {
  beforeModuleId: "1835984",
  courseId: "16861",
  origin: "https://artzi.lms.education.gov.il",
  sectionNumber: "3",
});

for (const invalidUrl of [
  "https://artzi.lms.education.gov.il/course/modedit.php?add=moeworksheets&type&course=16861",
  "https://artzi.lms.education.gov.il/course/modedit.php?add=page&type&course=16861&section=3",
  "https://example.com/course/modedit.php?add=moeworksheets&type&course=16861&section=3",
]) {
  assert.throws(() => parseMoodleWorksheetBatchTarget(invalidUrl));
}

assert.equal(
  isSecureCredentialRequest({
    headers: {},
    hostname: "127.0.0.1",
    protocol: "http",
  }),
  true,
);
assert.equal(
  isSecureCredentialRequest({
    headers: { "x-forwarded-proto": "https" },
    hostname: "automation.example.org",
    protocol: "http",
  }),
  true,
);
assert.equal(
  isSecureCredentialRequest({
    headers: {},
    hostname: "automation.example.org",
    protocol: "http",
  }),
  false,
);

const service = new MoodleQuestionSyncService({});
await assert.rejects(
  service.syncWorksheetBatch({
    credentials: { password: "", username: "" },
    targetCreateUrl: validUrl,
    worksheets: [{ clientId: "lesson-1", moduleXml: "<quiz />" }],
  }),
  /username and password are required/u,
);
await assert.rejects(
  service.syncWorksheetBatch({
    credentials: { password: "not-a-real-password", username: "test-user" },
    targetCreateUrl: validUrl,
    worksheets: [
      { clientId: "duplicate", moduleXml: "<quiz />" },
      { clientId: "duplicate", moduleXml: "<quiz />" },
    ],
  }),
  /unique clientId/u,
);

console.log("Moodle batch publish contract QA passed.");
