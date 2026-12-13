// description.ts
import { cdata, num, xmlEscapeText } from "./quiz.js";

export type DescriptionQuestion = {
  kind: "description";
  idnumber: string;
  name: string; // text only (שם השאלה בבנק)
  html: string; // HTML מלא (נכנס ל-CDATA)
  hidden?: 0 | 1; // default 0

  toXml: (categoryPath: string) => string;
};

/**
 * Creates a description item used for static instructional content inside the quiz export.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable item name in the Moodle bank.
 * @param html HTML content rendered as the description body.
 * @param opts Optional visibility settings for the description item.
 * @returns A `DescriptionQuestion` object with a `toXml` renderer.
 */
export function createDescriptionQuestion(
  idnumber: string,
  name: string,
  html: string,
  opts?: {
    hidden?: 0 | 1;
  },
): DescriptionQuestion {
  if (!html?.trim()) {
    throw new Error("description html is required");
  }

  const q: DescriptionQuestion = {
    kind: "description",
    idnumber,
    name,
    html,
    hidden: opts?.hidden ?? 0,

    toXml(categoryPath: string) {
      return [
        `  <question type="description">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <idnumber>${xmlEscapeText(idnumber)}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        `    <name><text>${xmlEscapeText(name)}</text></name>`,
        `    <questiontext format="html">`,
        `      <text>${cdata(html)}</text>`,
        `    </questiontext>`,
        `    <defaultgrade>${num(0)}</defaultgrade>`,
        `    <penalty>${num(0)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
