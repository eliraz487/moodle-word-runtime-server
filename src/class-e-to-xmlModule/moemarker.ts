import { cdata, num, xmlEscapeText } from "./quiz.js";

export type MoeMarkerQuestion = {
  kind: "moemarker";
  idnumber: string;
  name: string;
  promptHtml: string;
  defaultgrade?: number;
  penalty?: number;
  hidden?: 0 | 1;
  generalfeedbackHtml?: string;
  toXml: (categoryPath: string) => string;
};

/**
 * Builds the Moodle XML representation of the Ministry's MOE Marker question.
 * The installed question type uses only Moodle's common question fields.
 */
export function createMoeMarkerQuestion(
  idnumber: string,
  name: string,
  promptHtml: string,
  opts?: {
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;
    generalfeedbackHtml?: string;
  },
): MoeMarkerQuestion {
  if (!promptHtml.trim()) {
    throw new Error("MOE Marker promptHtml is required");
  }

  const question: MoeMarkerQuestion = {
    kind: "moemarker",
    idnumber,
    name,
    promptHtml,
    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,
    generalfeedbackHtml: opts?.generalfeedbackHtml ?? "",

    toXml(categoryPath: string) {
      return [
        `  <question type="moemarker">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <name><text>${xmlEscapeText(question.name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(question.promptHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text>${cdata(question.generalfeedbackHtml ?? "")}</text></generalfeedback>`,
        `    <defaultgrade>${num(question.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(question.penalty!)}</penalty>`,
        `    <hidden>${question.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(question.idnumber)}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        `  </question>`,
      ].join("\n");
    },
  };

  return question;
}
