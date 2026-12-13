import assert from "node:assert/strict";
import { createTemplateSettings } from "../../src/word-lesson/template-settings/defaults.ts";
import {
  normalizeTemplateSettings,
  validateTemplateSettings,
} from "../../src/word-lesson/template-settings/validator.ts";
import {
  contentPresentationTag,
  inferParsedLessonDesignProfile,
  normalizeContentPresentationForProfile,
} from "../../src/word-lesson/contentPresentation.ts";
import { applyTemplateComponentKeywords } from "../../src/word-lesson/lessonModuleArtifacts.ts";

const profiles = ["literature", "bible", "toshba"];

for (const profile of profiles) {
  const settings = createTemplateSettings(profile);
  for (const group of ["content", "questions"]) {
    const keywords = settings.components[group].flatMap((component) => component.keywords);
    assert.ok(settings.components[group].some((component) => component.enabled));
    assert.equal(new Set(keywords).size, keywords.length, `${profile}/${group} has duplicate keywords`);
    for (const keyword of keywords) {
      assert.match(keyword, /^\[[^\[\]]+\]$/u, `${profile}/${group} keyword must be bracketed`);
    }
  }

  const componentErrors = validateTemplateSettings(settings, settings)
    .filter((error) => error.path.startsWith("components."));
  assert.deepEqual(componentErrors, [], `${profile} default component catalog must be valid`);
}

const literature = createTemplateSettings("literature");
const bible = createTemplateSettings("bible");
const toshba = createTemplateSettings("toshba");

const contentKeys = (settings) => new Set(settings.components.content.map((component) => component.key));
for (const forbidden of [
  "styledText", "scripture", "mishnaSource", "mishnaCommentary", "earlyCommentary",
  "lateCommentary", "pageSummary", "audio", "table",
]) {
  assert.equal(contentKeys(literature).has(forbidden), false, `literature must not expose ${forbidden}`);
}
assert.deepEqual(
  [...contentKeys(bible)],
  [
    "pageTitle", "sectionTitle", "pageBody", "styledText", "thought", "summary", "video",
    "audio", "scripture", "deepening", "table",
  ],
  "bible must expose only the Bible design components",
);
assert.deepEqual(
  bible.components.content.find((component) => component.key === "scripture")?.keywords,
  ["[פסוק]", "[פסוקים]"],
  "bible must not expose the Mishna source keyword",
);
assert.equal(contentKeys(bible).has("gather"), false, "Bible must not expose the Toshba gather component");
assert.equal(
  bible.components.content.some((component) => component.keywords.includes("[אסיף]")),
  false,
  "Bible must not expose the Toshba gather keyword",
);
assert.deepEqual(
  [...contentKeys(toshba)],
  [
    "pageTitle", "pageBody", "segmentTitle", "sectionTitle", "instructions", "gather",
    "practiceExam", "concept", "summary", "earlyCommentary", "lateCommentary", "mishnaSource",
    "mishnaCommentary", "deepening", "pageSummary",
  ],
  "Toshba must expose only the Toshba design components",
);
assert.deepEqual(
  toshba.components.content.find((component) => component.key === "mishnaSource")?.keywords,
  ["[מקור משנה]"],
  "Toshba must expose only the Mishna source keyword",
);
assert.equal(contentKeys(toshba).has("scripture"), false, "Toshba must not expose Bible scripture");
assert.equal(contentKeys(toshba).has("commentary"), false, "toshba must not expose generic bible commentary");
assert.match(bible.templates.content.scripture.shellHtml, /word-bible-scripture/u);
assert.doesNotMatch(bible.templates.content.scripture.shellHtml, /word-toshba/u);
assert.match(toshba.templates.content.mishnaSource.shellHtml, /word-toshba-mishna/u);
assert.doesNotMatch(toshba.templates.content.mishnaSource.shellHtml, /word-bible/u);

assert.equal(contentPresentationTag("scripture", "bible"), "[פסוק]");
assert.equal(contentPresentationTag("mishnaSource", "toshba"), "[מקור משנה]");
assert.equal(normalizeContentPresentationForProfile("mishnaSource", "bible"), "styledText");
assert.equal(normalizeContentPresentationForProfile("scripture", "toshba"), "mishnaSource");
assert.equal(normalizeContentPresentationForProfile("commentary", "bible"), "styledText");

const customizedToshba = structuredClone(toshba);
const customizedGather = customizedToshba.components.content.find((component) => component.key === "gather");
customizedGather.label = "אסיף מותאם";
customizedGather.description = "תיאור מותאם לפרופיל תושב״ע בלבד";
customizedGather.keywords = ["[אסיף מותאם]", "[איסוף]"];
const normalizedCustomizedToshba = normalizeTemplateSettings(customizedToshba, toshba);
assert.deepEqual(
  normalizedCustomizedToshba.components.content.find((component) => component.key === "gather"),
  customizedGather,
  "edited component labels, descriptions and keywords must survive normalization",
);
assert.equal(
  bible.components.content.some((component) => component.label === "אסיף מותאם"),
  false,
  "editing a Toshba component must not leak into Bible",
);
const customKeywordLesson = {
  meta: { unitName: null, lessonName: null, lessonNumber: null, lessonType: null, cluster: null, pair: null },
  pages: [{
    pageNumber: 1,
    pageTitle: null,
    questions: [],
    contentBlocks: [
      { kind: "body", presentation: "pageBody", text: "[איסוף]" },
      { kind: "body", presentation: "pageBody", text: "כתבו מה התחדש לכם בשיעור." },
    ],
  }],
};
const keywordAwareLesson = applyTemplateComponentKeywords(
  customKeywordLesson,
  normalizedCustomizedToshba,
);
assert.equal(keywordAwareLesson.pages[0].contentBlocks.length, 1);
assert.equal(keywordAwareLesson.pages[0].contentBlocks[0].presentation, "gather");
assert.equal(keywordAwareLesson.pages[0].contentBlocks[0].text, "כתבו מה התחדש לכם בשיעור.");

const lessonWithOnlyMishnaComponents = {
  meta: { unitName: null, lessonName: null, lessonNumber: null, lessonType: null, cluster: null, pair: null },
  pages: [{
    pageNumber: 1,
    pageTitle: null,
    questions: [],
    contentBlocks: [{ kind: "source", presentation: "mishnaSource", text: "מאימתי קורין את שמע" }],
  }],
};
assert.equal(
  inferParsedLessonDesignProfile(lessonWithOnlyMishnaComponents),
  "toshba",
  "Mishna components must never select the Bible profile",
);

const disabledBible = structuredClone(bible);
disabledBible.components.content.find((component) => component.key === "video").enabled = false;
disabledBible.components.content.push({
  key: "mishnaSource",
  label: "רכיב לא תואם",
  description: "אסור שיופיע בתנך",
  enabled: true,
  keywords: ["[מקור משנה]"],
});
const normalizedBible = normalizeTemplateSettings(disabledBible, bible);
assert.equal(
  normalizedBible.components.content.find((component) => component.key === "video")?.enabled,
  false,
  "enabled state must survive normalization",
);
assert.equal(
  normalizedBible.components.content.some((component) => component.key === "mishnaSource"),
  false,
  "an incompatible injected component must not survive normalization",
);

const invalidRequired = structuredClone(bible);
invalidRequired.components.content.find((component) => component.key === "pageBody").enabled = false;
assert.ok(
  validateTemplateSettings(invalidRequired, bible).some(
    (error) => error.path === "components.content.pageBody.enabled",
  ),
  "required components cannot be disabled",
);

console.log("template component catalog contract passed");
