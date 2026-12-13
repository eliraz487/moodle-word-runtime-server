import assert from "node:assert/strict";
import { mergeAdjacentContentBlocks } from "../../src/word-lesson/helpers.ts";

function block(text, overrides = {}) {
  return {
    kind: "body",
    presentation: "pageBody",
    text,
    ...overrides,
  };
}

const automatic = mergeAdjacentContentBlocks([
  block("פסקה ראשונה"),
  block("פסקה שנייה"),
]);
assert.equal(automatic.length, 1, "auto mode should preserve the existing same-design composition");
assert.match(automatic[0].text, /פסקה ראשונה[\s\S]*פסקה שנייה/u);

const separated = mergeAdjacentContentBlocks([
  block("פסקה ראשונה"),
  block("פסקה שנייה", { mergeBehavior: "separate" }),
]);
assert.equal(separated.length, 2, "separate mode must preserve the content boundary");

const mixedDesignMerge = mergeAdjacentContentBlocks([
  block("פתיח רגיל"),
  block("מקור מעוצב", {
    kind: "source",
    presentation: "commentary",
    mergeBehavior: "merge",
  }),
]);
assert.equal(mixedDesignMerge.length, 1, "merge mode should compose different source fragments explicitly");
assert.equal(mixedDesignMerge[0].presentation, "pageBody", "the first block owns the shared design");
assert.match(mixedDesignMerge[0].text, /פתיח רגיל[\s\S]*מקור מעוצב/u);

const duplicateAutomatic = mergeAdjacentContentBlocks([
  block("טקסט שחזר בטעות"),
  block("טקסט שחזר בטעות"),
]);
assert.equal(duplicateAutomatic.length, 1);
assert.equal(duplicateAutomatic[0].text, "טקסט שחזר בטעות", "automatic dedupe must not repeat text");

const duplicateSeparated = mergeAdjacentContentBlocks([
  block("חזרה מכוונת"),
  block("חזרה מכוונת", { mergeBehavior: "separate" }),
]);
assert.equal(duplicateSeparated.length, 2, "an explicit boundary must preserve intentional repetition");

const repeatedLinesInsideBlock = mergeAdjacentContentBlocks([
  block("שורה חוזרת\nשורה חוזרת"),
]);
assert.equal(
  repeatedLinesInsideBlock[0].text,
  "שורה חוזרת\nשורה חוזרת",
  "repeated lines inside one source block must never be removed",
);

const blankBoundary = mergeAdjacentContentBlocks([
  block("לפני הגבול"),
  block(""),
  block("אחרי הגבול", { mergeBehavior: "merge" }),
]);
assert.equal(blankBoundary.length, 2, "an omitted or empty block must not create a hidden bridge");

const image = {
  relationshipId: "rId7",
  fileName: "source.png",
  mimeType: "image/png",
  base64: "AA==",
};
const mediaComposition = mergeAdjacentContentBlocks([
  block("הסבר", { embeddedImages: [image] }),
  block("המשך", {
    mergeBehavior: "merge",
    tooltips: [{ text: "מונח", tooltip: "פירוש" }],
  }),
]);
assert.equal(mediaComposition.length, 1);
assert.equal(mediaComposition[0].embeddedImages?.length, 1, "embedded media must survive composition");
assert.equal(mediaComposition[0].tooltips?.length, 1, "tooltips must survive composition");

console.log("content block composition contract passed");
