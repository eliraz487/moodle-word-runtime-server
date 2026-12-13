// matching.ts
import { htmlToText } from "../class-e-shared/htmlUtils";
import type { HtmlMatchPair } from "../class-e-shared/questionDataTypes";
import { cdata, num, xmlEscapeText } from "./quiz";

export type MatchingPair = HtmlMatchPair;

export type MatchingQuestion = {
  kind: "matching";
  idnumber: string;
  name: string;
  promptHtml: string;
  pairs: MatchingPair[];
  defaultgrade?: number;
  penalty?: number;
  hidden?: 0 | 1;
  shuffleanswers?: boolean;
  toXml: (categoryPath: string) => string;
};

type OrderingDirection = "left" | "right";

function parseNumericLabel(value: string): number | null {
  const textValue = htmlToText(value).replace(/\s+/g, " ").trim();
  if (!textValue) {
    return null;
  }

  const parsed = Number(textValue);
  if (!Number.isInteger(parsed)) {
    return null;
  }

  return parsed;
}

function resolveOrderingDirection(
  pairs: MatchingPair[],
): OrderingDirection | null {
  if (pairs.length === 0) {
    return null;
  }

  const directions: OrderingDirection[] = ["left", "right"];

  for (const direction of directions) {
    const numericValues = pairs.map((pair) =>
      parseNumericLabel(direction === "left" ? pair.leftHtml : pair.rightHtml),
    );

    if (numericValues.some((value) => value === null)) {
      continue;
    }

    const normalizedValues = numericValues as number[];
    const uniqueValues = new Set(normalizedValues);
    if (uniqueValues.size !== pairs.length) {
      continue;
    }

    const min = Math.min(...normalizedValues);
    const max = Math.max(...normalizedValues);
    if (min !== 1 || max !== pairs.length) {
      continue;
    }

    return direction;
  }

  return null;
}

export function isOrderingMatchingPairs(pairs: MatchingPair[]): boolean {
  return resolveOrderingDirection(pairs) !== null;
}

/**
 * Serializes a matching question as Moodle ordering XML when the data is numeric.
 * @param q Matching question model that should be rendered as ordering.
 * @param orderedAnswerTexts Ordered answer texts from first to last.
 * @returns The ordering question XML string.
 */
function orderingToXml(
  q: MatchingQuestion,
  orderedAnswerTexts: string[],
): string {
  const answers = orderedAnswerTexts
    .map((answerText, i) =>
      [
        `    <answer fraction="${i + 1}" format="moodle_auto_format">`,
        `      <text>${xmlEscapeText(answerText)}</text>`,
        `    </answer>`,
      ].join("\n")
    )
    .join("\n");

  return [
    `  <question type="ordering">`,
    `    <idnumber>${xmlEscapeText(q.idnumber)}</idnumber>`,
    `    <name><text>${xmlEscapeText(q.name)}</text></name>`,
    `    <questiontext format="html"><text>${cdata(q.promptHtml)}</text></questiontext>`,
    `    <defaultgrade>${num(q.defaultgrade ?? 1)}</defaultgrade>`,
    `    <penalty>${num(q.penalty ?? 0)}</penalty>`,
    `    <hidden>${q.hidden}</hidden>`,
    `    <layouttype>VERTICAL</layouttype>`,
    `    <selecttype>ALL</selecttype>`,
    `    <shownumcorrect>1</shownumcorrect>`,
    `    <selectcount>${q.pairs.length}</selectcount>`,
    `    <gradingtype>ABSOLUTE_POSITION</gradingtype>`,
    `    <showgrading>SHOW</showgrading>`,
    `    <numberingstyle>none</numberingstyle>`,
    answers,
    `  </question>`,
  ].join("\n");
}

function resolveOrderingAnswerTexts(
  pairs: MatchingPair[],
): string[] | null {
  const direction = resolveOrderingDirection(pairs);
  if (!direction) {
    return null;
  }

  const orderedPairs = [...pairs].sort((left, right) => {
    const leftValue = parseNumericLabel(
      direction === "left" ? left.leftHtml : left.rightHtml,
    ) ?? 0;
    const rightValue = parseNumericLabel(
      direction === "left" ? right.leftHtml : right.rightHtml,
    ) ?? 0;
    return leftValue - rightValue;
  });

  const answerTexts = orderedPairs
    .map((pair) =>
      htmlToText(direction === "left" ? pair.rightHtml : pair.leftHtml)
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);

  return answerTexts.length === pairs.length ? answerTexts : null;
}

/**
 * Normalizes answer HTML into a comparable text key.
 * @param value Raw HTML or text stored on the right side of a pair.
 * @returns Lowercased plain text used for duplicate-answer detection.
 */
function normalizeAnswerKey(value: string): string {
  return htmlToText(value).replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Counts how many unique answer choices exist across the matching pairs.
 * @param pairs Prompt-answer pairs to inspect.
 * @returns Number of unique normalized answers.
 */
function countAvailableAnswers(pairs: MatchingPair[]): number {
  const uniqueAnswers = new Set<string>();

  for (const pair of pairs) {
    const answerKey = normalizeAnswerKey(pair.rightHtml);
    if (!answerKey) {
      continue;
    }
    uniqueAnswers.add(answerKey);
  }

  return uniqueAnswers.size;
}

/**
 * Counts how many non-empty prompts the question contains.
 * @param pairs Prompt-answer pairs to inspect.
 * @returns Number of prompt rows that should be answered.
 */
function countQuestionPrompts(pairs: MatchingPair[]): number {
  const prompts = pairs.filter(
    (pair) => htmlToText(pair.leftHtml).replace(/\s+/g, " ").trim() !== "",
  );
  return prompts.length > 0 ? prompts.length : pairs.length;
}

/**
 * Creates a matching-question model and chooses the Moodle subtype during XML rendering.
 * @param ddmatch Whether drag-and-drop matching is allowed when enough answers exist.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name for the bank.
 * @param promptHtml HTML prompt shown above the matching pairs.
 * @param pairs Prompt-answer mappings for the question.
 * @param opts Optional grading, visibility and shuffle settings.
 * @returns A `MatchingQuestion` object with an XML serializer.
 */
export function createMatchingQuestion(
  ddmatch: boolean,
  idnumber: string,
  name: string,
  promptHtml: string,
  pairs: MatchingPair[],
  opts?: Partial<Omit<MatchingQuestion, "kind" | "idnumber" | "name" | "promptHtml" | "pairs" | "toXml">>
): MatchingQuestion {
  const q: MatchingQuestion = {
    kind: "matching",
    idnumber,
    name,
    promptHtml,
    pairs,
    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0,
    hidden: opts?.hidden ?? 0,
    shuffleanswers: opts?.shuffleanswers ?? false,

    toXml(categoryPath: string) {
      // 1. קטגוריה (אופציונלי, תלוי אם המערכת שלך מוסיפה את זה בנפרד)
      // const cat = categoryXml(categoryPath);

      // 2. זיהוי אוטומטי של שאלת סידור
      const orderingAnswerTexts = resolveOrderingAnswerTexts(pairs);
      if (orderingAnswerTexts) {
        return orderingToXml(q, orderingAnswerTexts);
      }

      // 3. שאלת התאמה רגילה
      const questionCount = countQuestionPrompts(pairs);
      const answersCount = countAvailableAnswers(pairs);
      const useDdmatchType = ddmatch && answersCount >= questionCount;
      const serializedPairs = [...pairs];
      if (!useDdmatchType && questionCount >= 2 && pairs.length === 2 && answersCount > 0) {
        // The editor requires three answer rows. Moodle deduplicates this answer-only row,
        // preserving the visible prompts and choices without inventing a distractor.
        serializedPairs.push({ leftHtml: "", rightHtml: pairs[0].rightHtml });
      }
      const subs = serializedPairs
        .map((p) => {
          const answerText = htmlToText(p.rightHtml).replace(/\s+/g, " ").trim();
          return [
            `    <subquestion format="html">`,
            `      <text>${cdata(p.leftHtml)}</text>`,
            `      <answer><text>${cdata(answerText)}</text></answer>`,
            `    </subquestion>`,
          ].join("\n");
        })
        .join("\n");

      const questionType = useDdmatchType ? "ddmatch" : "matching";

      return [
        `  <question type="${questionType}">`,
        `    <idnumber>${xmlEscapeText(idnumber)}</idnumber>`,
        `    <name><text>${xmlEscapeText(name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(promptHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text></text></generalfeedback>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <shuffleanswers>${q.shuffleanswers ? "1" : "0"}</shuffleanswers>`,
        `    <correctfeedback format="html"><text></text></correctfeedback>`,
        `    <partiallycorrectfeedback format="html"><text></text></partiallycorrectfeedback>`,
        `    <incorrectfeedback format="html"><text></text></incorrectfeedback>`,
        `    <hidden>${q.hidden}</hidden>`,
        subs,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
