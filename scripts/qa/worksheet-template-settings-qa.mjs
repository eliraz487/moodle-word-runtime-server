import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMoodleStudenthoodAssignmentFormOverrides,
  extractMoodleModuleTemplateSnapshotFromHtml,
  extractMoodleStudenthoodAssignmentFromHtml,
  extractMoodleWorksheetTemplateSnapshotFromHtml,
} from "../../src/render/moodle-question-sync.service.ts";
import { TemplateSettingsService } from "../../src/render/template-settings.service.ts";

const settingsHtml = `<!doctype html>
<html><body class="course-16861 cmid-1900001">
  <form action="https://artzi.lms.education.gov.il/course/modedit.php" method="post">
    <input type="hidden" name="course" value="16861">
    <input type="hidden" name="sesskey" value="must-not-leak">
    <fieldset>
      <legend>הגדרות כלליות</legend>
      <div class="fitem"><label for="id_name">שם</label><input id="id_name" name="name" value="דף עבודה לדוגמה"></div>
      <div class="fitem"><label for="id_introeditor">הנחיה לבוחן</label><textarea id="id_introeditor" name="introeditor[text]"><p>קראו וענו על השאלות.</p></textarea></div>
    </fieldset>
    <fieldset>
      <legend>התנהגות השאלה</legend>
      <div class="fitem">
        <div class="col-form-label">ערבוב תשובות</div>
        <input id="id_shuffle_0" type="radio" name="shuffleanswers" value="0">
        <label for="id_shuffle_0">לא</label>
        <input id="id_shuffle_1" type="radio" name="shuffleanswers" value="1" checked>
        <label for="id_shuffle_1">כן</label>
      </div>
      <div class="fitem"><label for="id_attempts">מספר ניסיונות</label><select id="id_attempts" name="attempts"><option value="0">ללא הגבלה</option><option value="1" selected>ניסיון אחד</option></select></div>
    </fieldset>
    <fieldset>
      <legend>הגבלות נוספות על נסיונות המענה</legend>
      <div class="fitem"><label for="id_password">דרוש סיסמה</label><input id="id_password" type="password" name="moeworksheetspassword" value="private-value"></div>
    </fieldset>
    <button type="submit" name="submitbutton" value="1">שמירה</button>
  </form>
</body></html>`;

const editHtml = `<!doctype html><html><body>
  <form method="post" action="edit.php" class="moeworksheetssavegradesform">
    <input type="hidden" name="sesskey" value="must-not-leak">
    <label for="inputmaxgrade">ציון מירבי</label>
    <input type="text" id="inputmaxgrade" name="maxgrade" value="100">
    <input type="submit" name="savechanges" value="שמירה">
  </form>
</body></html>`;

const snapshot = extractMoodleWorksheetTemplateSnapshotFromHtml({
  editHtml,
  inspectedAt: "2026-07-21T00:00:00.000Z",
  settingsHtml,
  worksheetUrl: "https://artzi.lms.education.gov.il/mod/moeworksheets/view.php?id=1900001",
});

const fields = snapshot.sections.flatMap((section) => section.fields);

assert.equal(snapshot.cmid, "1900001");
assert.equal(snapshot.courseId, "16861");
assert.equal(snapshot.name, "דף עבודה לדוגמה");
assert.equal(snapshot.maxGrade, "100");
assert.equal(snapshot.fieldCount, 6);
assert.equal(fields.find((field) => field.name === "introeditor[text]")?.displayValue, "קראו וענו על השאלות.");
assert.equal(fields.find((field) => field.name === "shuffleanswers")?.label, "ערבוב תשובות");
assert.equal(fields.find((field) => field.name === "shuffleanswers")?.displayValue, "כן");
assert.equal(fields.find((field) => field.name === "attempts")?.displayValue, "ניסיון אחד");
assert.equal(fields.find((field) => field.name === "attempts")?.value, "1");
assert.deepEqual(fields.find((field) => field.name === "attempts")?.options, [
  { label: "ללא הגבלה", value: "0" },
  { label: "ניסיון אחד", value: "1" },
]);
assert.equal(fields.find((field) => field.name === "shuffleanswers")?.value, "1");
assert.equal(fields.find((field) => field.name === "moeworksheetspassword")?.displayValue, "מוגדרת (הערך מוסתר)");
assert.equal(fields.find((field) => field.name === "name")?.dynamicValue?.key, "worksheet.name");
assert.equal(
  fields.find((field) => field.name === "introeditor[text]")?.dynamicValue?.key,
  "worksheet.instructionsHtml",
);
assert.deepEqual(
  snapshot.dynamicValues.map((value) => value.key),
  [
    "worksheet.name",
    "worksheet.instructionsHtml",
    "work.gradeCategory",
    "worksheet.contentPages",
    "worksheet.questions",
  ],
);
const worksheetNameDynamicValue = snapshot.dynamicValues.find(
  (value) => value.key === "worksheet.name",
);
assert.equal(
  worksheetNameDynamicValue?.defaultValueTemplate,
  "{{lesson.number}}. {{lesson.name}} ({{work.name}})",
);
assert.equal(
  worksheetNameDynamicValue?.valueTemplate,
  "{{lesson.number}}. {{lesson.name}} ({{work.name}})",
);
assert.deepEqual(
  worksheetNameDynamicValue?.variables.map(({ label, sample, token }) => ({
    label,
    sample,
    token,
  })),
  [
    { label: "מספר השיעור", sample: "3", token: "{{lesson.number}}" },
    { label: "שם השיעור", sample: "פגישות ראשונות", token: "{{lesson.name}}" },
    { label: "שם היצירה", sample: "תהילה", token: "{{work.name}}" },
  ],
);
assert.equal(fields.some((field) => field.name === "sesskey"), false);
assert.equal(JSON.stringify(snapshot).includes("private-value"), false);
assert.equal(JSON.stringify(snapshot).includes("must-not-leak"), false);

const bookSettingsHtml = `<!doctype html>
<html><body class="course-16861 cmid-1900002">
  <form action="https://artzi.lms.education.gov.il/course/modedit.php" method="post">
    <input type="hidden" name="course" value="16861">
    <input type="hidden" name="coursemodule" value="1900002">
    <input type="hidden" name="modulename" value="book">
    <input type="hidden" name="sesskey" value="must-not-leak">
    <fieldset>
      <legend>הגדרות כלליות</legend>
      <div class="fitem"><label for="id_name">שם</label><input id="id_name" name="name" value="מדריך למורה - גאווה"></div>
      <div class="fitem"><label for="id_numbering">עיצוב פרקים</label><select id="id_numbering" name="numbering"><option value="0">ללא</option><option value="1" selected>מספרים</option></select></div>
    </fieldset>
    <fieldset>
      <legend>השלמת פעילות</legend>
      <div class="fitem"><label for="id_completion">מעקב השלמה</label><select id="id_completion" name="completion"><option value="0">ללא</option><option value="1" selected>ידני</option></select></div>
    </fieldset>
    <button type="submit" name="submitbutton" value="1">שמירה</button>
  </form>
</body></html>`;

const bookSnapshot = extractMoodleModuleTemplateSnapshotFromHtml({
  inspectedAt: "2026-08-18T00:00:00.000Z",
  moduleKind: "book",
  moduleUrl: "https://artzi.lms.education.gov.il/mod/book/view.php?id=1900002",
  settingsHtml: bookSettingsHtml,
});

assert.equal(bookSnapshot.moduleKind, "book");
assert.equal(bookSnapshot.moduleName, "book");
assert.equal(bookSnapshot.moduleLabel, "ספר");
assert.equal(bookSnapshot.name, "מדריך למורה - גאווה");
assert.equal(bookSnapshot.fieldCount, 3);
assert.equal(
  bookSnapshot.sections.flatMap((section) => section.fields)
    .find((field) => field.name === "name")?.dynamicValue?.key,
  "teacherGuide.name",
);
assert.equal(
  bookSnapshot.dynamicValues.some((value) => value.key === "teacherGuide.chapters"),
  true,
);
assert.equal(JSON.stringify(bookSnapshot).includes("must-not-leak"), false);

const activityModules = [
  { kind: "wordcloud", label: "ענן מילים", name: "ענן מילים מסכם" },
  { kind: "stickynotes", label: "לוח פתקים", name: "לוח תגובות" },
  { kind: "forum", label: "פורום", name: "דיון מסכם" },
  { kind: "choice", label: "סקר בחירה", name: "סקר כיתתי" },
  { kind: "quiz", label: "בוחן", name: "בוחן מסכם" },
];

const activitySnapshots = activityModules.map((activity, index) => {
  const cmid = String(1900003 + index);
  const settingsHtml = bookSettingsHtml
    .replaceAll("1900002", cmid)
    .replace('value="book"', `value="${activity.kind}"`)
    .replace("מדריך למורה - גאווה", activity.name)
    .replace("עיצוב פרקים", "הגדרת פעילות")
    .replace('name="numbering"', 'name="type"');
  const activitySnapshot = extractMoodleModuleTemplateSnapshotFromHtml({
    moduleKind: activity.kind,
    moduleUrl: `https://artzi.lms.education.gov.il/course/modedit.php?update=${cmid}&return=1`,
    settingsHtml,
  });

  assert.equal(activitySnapshot.moduleKind, activity.kind);
  assert.equal(activitySnapshot.moduleName, activity.kind);
  assert.equal(activitySnapshot.moduleLabel, activity.label);
  assert.equal(activitySnapshot.name, activity.name);
  assert.equal(
    activitySnapshot.sections.flatMap((section) => section.fields)
      .find((field) => field.name === "name")?.dynamicValue?.key,
    activity.kind === "quiz" ? "quiz.name" : "activity.name",
  );
  return activitySnapshot;
});

assert.equal(
  activitySnapshots.find((entry) => entry.moduleKind === "choice")
    ?.dynamicValues.some((value) => value.key === "choice.options"),
  true,
);
assert.equal(
  activitySnapshots.find((entry) => entry.moduleKind === "forum")
    ?.dynamicValues.some((value) => value.key === "forum.discussion"),
  true,
);

const forumSettingsHtml = bookSettingsHtml
  .replaceAll("1900002", "1900003")
  .replace('value="book"', 'value="forum"');

assert.throws(
  () => extractMoodleModuleTemplateSnapshotFromHtml({
    moduleKind: "book",
    moduleUrl: "https://artzi.lms.education.gov.il/course/modedit.php?update=1900003",
    settingsHtml: forumSettingsHtml,
  }),
  /נדרשת תבנית ספר/u,
);

const studenthoodAssignment = extractMoodleStudenthoodAssignmentFromHtml({
  html: `<!doctype html><html><body><ul>
    <li class="activity-wrapper modtype_assign" data-activityname="תלמידאות">
      <a href="/mod/assign/view.php?id=1900010"><span class="instancename">תלמידאות</span></a>
    </li>
  </ul></body></html>`,
  origin: "https://artzi.lms.education.gov.il",
});
assert.deepEqual(studenthoodAssignment, {
  assignmentCmid: "1900010",
  assignmentName: "תלמידאות",
  assignmentUrl: "https://artzi.lms.education.gov.il/mod/assign/view.php?id=1900010",
});
assert.equal(extractMoodleStudenthoodAssignmentFromHtml({
  html: `<!doctype html><html><body>
    <a href="/mod/assign/view.php?id=1900011"><span class="instancename">מטלה אחרת</span></a>
  </body></html>`,
  origin: "https://artzi.lms.education.gov.il",
}), null);
const studenthoodOverrides = buildMoodleStudenthoodAssignmentFormOverrides("יצירה לדוגמה");
assert.equal(studenthoodOverrides.name, "תלמידאות");
assert.equal(studenthoodOverrides.markingworkflow, "1");
assert.equal(studenthoodOverrides.markingallocation, "1");
assert.match(studenthoodOverrides["introeditor[text]"], /יצירה לדוגמה/u);

const migrationDirectory = await mkdtemp(join(tmpdir(), "moodle-template-settings-"));
const migrationPath = join(migrationDirectory, "template-settings.json");
const previousStoragePath = process.env.TEMPLATE_SETTINGS_PATH;
try {
  await writeFile(migrationPath, JSON.stringify({
    version: 4,
    profiles: {},
    metadata: {},
    moodleModuleTemplates: {
      literature: {
        activity: {
          ...activitySnapshots.find((entry) => entry.moduleName === "forum"),
          moduleKind: "activity",
        },
      },
    },
    worksheetTemplates: {},
  }), "utf8");
  process.env.TEMPLATE_SETTINGS_PATH = migrationPath;
  const migratedState = await new TemplateSettingsService().get("literature");
  assert.equal(migratedState.moodleTemplates.forum?.moduleKind, "forum");
  assert.equal(migratedState.moodleTemplates.forum?.moduleName, "forum");
  assert.equal(migratedState.moodleTemplates.wordcloud?.moduleName, "wordcloud");
  assert.equal(migratedState.moodleTemplates.worksheet?.courseId, "16861");

  const templateSettings = new TemplateSettingsService();
  const profileList = await templateSettings.list();
  const hemedProfile = profileList.profiles.find((profile) => profile.profile === "hemed");
  assert.ok(hemedProfile);
  assert.equal(hemedProfile.baseProfile, "literature");
  assert.equal(hemedProfile.builtIn, true);
  assert.equal(hemedProfile.moodleTemplates.worksheet?.courseId, "16829");
  assert.equal(hemedProfile.moodleTemplates.book?.moduleName, "book");
  assert.equal(hemedProfile.moodleTemplates.choice?.moduleName, "choice");
  assert.equal(hemedProfile.moodleTemplates.quiz, null);

  await templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
    dynamicValues: [{
      enabled: true,
      key: "worksheet.instructionsHtml",
      valueTemplate: "<div class=\"custom-instructions\">{{worksheet.instructionsHtml}}</div>",
    }],
    fixedOverrides: {
      attempts: "0",
    },
  });
  const hemedAfterConfiguration = await templateSettings.get("hemed");
  const configuredWorksheet = hemedAfterConfiguration.moodleTemplates.worksheet;
  assert.equal(
    configuredWorksheet?.dynamicValues.find(
      (value) => value.key === "worksheet.instructionsHtml",
    )?.valueTemplate,
    "<div class=\"custom-instructions\">{{worksheet.instructionsHtml}}</div>",
  );
  assert.equal(
    configuredWorksheet?.sections.flatMap((section) => section.fields)
      .find((field) => field.name === "attempts")?.overrideValue,
    "0",
  );
  const hemedSettingsWithCustomWorksheetInstructions = structuredClone(
    hemedAfterConfiguration.settings,
  );
  hemedSettingsWithCustomWorksheetInstructions.templates.worksheet
    .examinerInstructions.shellHtml = [
      "<section dir=\"rtl\">",
      "<strong>[[worksheet.numbering]]</strong>",
      "<span>[[worksheet.lessonTitle]]</span>",
      "<small>[[worksheet.workName]]</small>",
      "</section>",
    ].join("");
  const hemedAfterDesignSave = await templateSettings.save(
    "hemed",
    hemedSettingsWithCustomWorksheetInstructions,
  );
  assert.match(
    hemedAfterDesignSave.settings.templates.worksheet.examinerInstructions.shellHtml,
    /\[\[worksheet\.lessonTitle\]\]/u,
  );
  assert.equal(
    hemedAfterDesignSave.moodleTemplates.worksheet?.sections
      .flatMap((section) => section.fields)
      .find((field) => field.name === "attempts")?.overrideValue,
    "0",
  );
  await assert.rejects(
    () => templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
      fixedOverrides: { moeworksheetspassword: "must-not-be-stored" },
    }),
    /Sensitive Moodle setting cannot be stored/u,
  );
  await assert.rejects(
    () => templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
      dynamicValues: [{ enabled: false, key: "worksheet.name" }],
    }),
    /Required dynamic Moodle setting cannot be disabled/u,
  );
  await assert.rejects(
    () => templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
      dynamicValues: [{
        key: "work.gradeCategory",
        valueTemplate: "קטגוריה אחרת",
      }],
    }),
    /Target-controlled Moodle setting cannot be edited/u,
  );
  await assert.rejects(
    () => templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
      dynamicValues: [{
        key: "worksheet.name",
        valueTemplate: "שם קבוע ללא משתנה",
      }],
    }),
    /Dynamic Moodle setting must include its token/u,
  );
  await assert.rejects(
    () => templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
      dynamicValues: [{
        key: "worksheet.name",
        valueTemplate: "{{lesson.number}}. {{lesson.name}}",
      }],
    }),
    /Dynamic Moodle setting must include its token/u,
  );
  await templateSettings.updateMoodleModuleTemplateConfiguration("hemed", "worksheet", {
    dynamicValues: [{ enabled: false, key: "worksheet.contentPages" }],
  });
  const hemedWithDisabledContent = await templateSettings.get("hemed");
  assert.equal(
    hemedWithDisabledContent.moodleTemplates.worksheet?.dynamicValues.find(
      (value) => value.key === "worksheet.contentPages",
    )?.enabled,
    false,
  );

  await templateSettings.removeMoodleModuleTemplate("hemed", "wordcloud");
  const hemedAfterRemoval = await templateSettings.get("hemed");
  assert.equal(hemedAfterRemoval.moodleTemplates.wordcloud, null);
} finally {
  if (previousStoragePath === undefined) {
    delete process.env.TEMPLATE_SETTINGS_PATH;
  } else {
    process.env.TEMPLATE_SETTINGS_PATH = previousStoragePath;
  }
  await rm(migrationDirectory, { recursive: true, force: true });
}

console.log(
  `Moodle template settings QA passed (${snapshot.fieldCount} worksheet, ${bookSnapshot.fieldCount} book, ${activitySnapshots.length} separate activity modules).`,
);
