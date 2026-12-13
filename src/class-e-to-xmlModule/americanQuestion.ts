// americanQuestion.ts
import type { HtmlAnswerOption } from "../class-e-shared/questionDataTypes";
import { cdata, num, xmlEscapeText } from "./quiz";

export type AmericanAnswer = HtmlAnswerOption;

export type AmericanQuestion = {
  kind: "multichoice";
  idnumber: string;
  name: string; // text only
  questionHtml: string; // HTML
  single?: boolean; // default true
  shuffleanswers?: boolean; // default true
  answernumbering?: "123" | "ABCD" | "abc" | "none"; // default 123
  defaultgrade?: number; // default 1
  penalty?: number; // default 0
  hidden?: 0 | 1; // default 0

  answers: AmericanAnswer[];

  toXml: (categoryPath: string) => string;
};

/**
 * Validates that an answer fraction is inside Moodle's supported 0-100 range.
 * @param x Fraction value to validate before serializing the answer.
 * @returns Nothing. Throws when the fraction is outside the valid range.
 */
function assertFraction(x: number): void {
  if (!Number.isFinite(x) || x < 0 || x > 100) {
    throw new Error(`fraction must be 0..100, got: ${x}`);
  }
}

/**
 * Builds a multichoice question model that can later be rendered to Moodle XML.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name shown in the question bank.
 * @param questionHtml HTML body of the question stem.
 * @param answers Answer options with their HTML and grading fraction.
 * @param opts Optional Moodle settings such as single choice and shuffling behavior.
 * @returns A normalized `AmericanQuestion` object with a `toXml` renderer.
 */
export function createAmericanQuestion(
  idnumber: string,
  name: string,
  questionHtml: string,
  answers: AmericanAnswer[],
  opts?: Omit<
    AmericanQuestion,
    "kind" | "idnumber" | "name" | "questionHtml" | "answers" | "toXml"
  >,
): AmericanQuestion {
  if (!questionHtml?.trim()) throw new Error("questionHtml is required");
  if (!Array.isArray(answers) || answers.length < 2)
    throw new Error("answers must contain at least 2 items");
  for (const a of answers) {
    if (!a?.html?.trim()) throw new Error("answer.html is required");
    assertFraction(a.fraction);
  }

  const q: AmericanQuestion = {
    kind: "multichoice",
    idnumber,
    name,
    questionHtml,
    answers,

    single: opts?.single ?? true,
    shuffleanswers: opts?.shuffleanswers ?? true,
    answernumbering: opts?.answernumbering ?? "123",
    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0,
    hidden: opts?.hidden ?? 0,

    toXml(categoryPath: string) {
      const answersXml = answers
        .map((a) =>
          [
            `    <answer fraction="${a.fraction}">`,
            `      <text>${cdata(a.html)}</text>`,
            `    </answer>`,
          ].join("\n"),
        )
        .join("\n");

      return [
        `  <question type="multichoice">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <idnumber>${xmlEscapeText(idnumber)}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        `    <name><text>${xmlEscapeText(name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(questionHtml)}</text></questiontext>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <single>${q.single ? "true" : "false"}</single>`,
        `    <shuffleanswers>${q.shuffleanswers ? "true" : "false"}</shuffleanswers>`,
        `    <answernumbering>none</answernumbering>`,
        `    <hidden>${q.hidden}</hidden>`,
        answersXml,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
