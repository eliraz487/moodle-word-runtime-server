// essay.ts
import { cdata, num, xmlEscapeText } from "./quiz.js";

function serializeEssayNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : num(value);
}

export type EssayQuestion = {
  kind: "essay";
  idnumber: string;
  name: string; // text only
  promptHtml: string; // HTML (CDATA)

  defaultgrade?: number; // default 1
  penalty?: number; // default 0.3333333
  hidden?: 0 | 1; // default 0
  generalfeedback?: string; // default ""
  responsetemplate?: string; // default ""
  responsesample?: string; // default ""
  graderinfo?: string; // default ""
  aiassistant?: string; // default ""
  aipercent?: number; // default 0
  allowsimilarity?: number; // default 10
  minwordlimit?: number; // default 0
  maxwordlimit?: number; // default 0
  maxbytes?: number; // default 0
  filetypeslist?: string; // default ""
  enableautograde?: 0 | 1; // default 1
  itemtype?: number; // qtype_essayautograde item type, default 2
  itemcount?: number; // qtype_essayautograde item count, minimum/default 5
  showfeedback?: 0 | 1; // default 0
  showcalculation?: 0 | 1; // default 0
  showtextstats?: 0 | 1; // default 0
  textstatitems?: string; // default ""
  showgradebands?: 0 | 1; // default 0
  addpartialgrades?: 0 | 1; // default 0
  showtargetphrases?: 0 | 1; // default 0
  errorcmid?: string; // default ""
  errorpercent?: number; // default 0
  errorfullmatch?: 0 | 1; // default 0
  errorcasesensitive?: 0 | 1; // default 0
  errorignorebreaks?: 0 | 1; // default 0
  correctfeedback?: string; // default Moodle standard text
  incorrectfeedback?: string; // default Moodle standard text
  partiallycorrectfeedback?: string; // default Moodle standard text

  // Moodle essay settings (אפשר להרחיב בהמשך)
  responseformat?: "editor" | "editorfilepicker" | "plain" | "monospaced"; // default editor
  responserequired?: boolean; // default true
  responsefieldlines?: number; // default 10
  attachments?: number; // default 0
  attachmentsrequired?: number; // default 0

  toXml: (categoryPath: string) => string;
};

/**
 * Creates an essay-question model with the Moodle settings needed for export.
 * The runtime model stays `kind: "essay"` because preview/render paths depend on it,
 * but the exported Moodle XML targets the `essayautograde` question type.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name for the question bank.
 * @param promptHtml HTML prompt shown to the learner.
 * @param opts Optional essay settings such as response lines, template and attachments.
 * @returns A configured `EssayQuestion` object with an XML serializer.
 */
export function createEssayQuestion(
  idnumber: string,
  name: string,
  promptHtml: string,

  opts?: Omit<
    EssayQuestion,
    "kind" | "idnumber" | "name" | "promptHtml" | "toXml"
  >,
): EssayQuestion {
  if (!promptHtml?.trim()) throw new Error("promptHtml is required");

  const normalizedItemCount =
    typeof opts?.itemcount === "number" && Number.isFinite(opts.itemcount)
      ? Math.max(5, Math.trunc(opts.itemcount))
      : 5;

  const q: EssayQuestion = {
    kind: "essay",
    idnumber,
    name,
    promptHtml,

    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,
    generalfeedback: opts?.generalfeedback ?? "",
    responsetemplate: opts?.responsetemplate ?? "",
    responsesample: opts?.responsesample ?? "",
    graderinfo: opts?.graderinfo ?? "",
    aiassistant: opts?.aiassistant ?? "",
    aipercent: opts?.aipercent ?? 0,
    allowsimilarity: opts?.allowsimilarity ?? 10,
    minwordlimit: opts?.minwordlimit ?? 0,
    maxwordlimit: opts?.maxwordlimit ?? 0,
    maxbytes: opts?.maxbytes ?? 0,
    filetypeslist: opts?.filetypeslist ?? "",
    enableautograde: opts?.enableautograde ?? 1,
    itemtype: opts?.itemtype ?? 2,
    itemcount: normalizedItemCount,
    showfeedback: opts?.showfeedback ?? 0,
    showcalculation: opts?.showcalculation ?? 0,
    showtextstats: opts?.showtextstats ?? 0,
    textstatitems: opts?.textstatitems ?? "",
    showgradebands: opts?.showgradebands ?? 0,
    addpartialgrades: opts?.addpartialgrades ?? 0,
    showtargetphrases: opts?.showtargetphrases ?? 0,
    errorcmid: opts?.errorcmid ?? "",
    errorpercent: opts?.errorpercent ?? 0,
    errorfullmatch: opts?.errorfullmatch ?? 0,
    errorcasesensitive: opts?.errorcasesensitive ?? 0,
    errorignorebreaks: opts?.errorignorebreaks ?? 0,
    correctfeedback: opts?.correctfeedback ?? "<p>תשובתך נכונה.</p>",
    incorrectfeedback: opts?.incorrectfeedback ?? "<p>תשובתך אינה נכונה.</p>",
    partiallycorrectfeedback:
      opts?.partiallycorrectfeedback ?? "<p>תשובתך נכונה חלקית.</p>",

    responseformat: opts?.responseformat ?? "editor",
    responserequired: opts?.responserequired ?? true,
    responsefieldlines: opts?.responsefieldlines ?? 10,
    attachments: opts?.attachments ?? 0,
    attachmentsrequired: opts?.attachmentsrequired ?? 0,

    toXml(categoryPath: string) {
      return [
        `  <question type="essayautograde">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        `    <name><text>${xmlEscapeText(name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(promptHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text>${cdata(q.generalfeedback ?? "")}</text></generalfeedback>`,
        `    <defaultgrade>${serializeEssayNumber(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${serializeEssayNumber(q.penalty!)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(idnumber)}</idnumber>`,
        `    <responseformat>${q.responseformat}</responseformat>`,
        `    <responserequired>${q.responserequired ? "1" : "0"}</responserequired>`,
        `    <responsefieldlines>${q.responsefieldlines}</responsefieldlines>`,
        `    <attachments>${q.attachments}</attachments>`,
        `    <attachmentsrequired>${q.attachmentsrequired}</attachmentsrequired>`,
        `    <graderinfo format="html"><text>${cdata(q.graderinfo ?? "")}</text></graderinfo>`,
        `    <aiassistant>${xmlEscapeText(q.aiassistant ?? "")}</aiassistant>`,
        `    <aipercent>${serializeEssayNumber(q.aipercent ?? 0)}</aipercent>`,
        `    <responsetemplate format="html"><text>${cdata(q.responsetemplate ?? "")}</text></responsetemplate>`,
        `    <responsesample format="html"><text>${cdata(q.responsesample ?? "")}</text></responsesample>`,
        `    <allowsimilarity>${serializeEssayNumber(q.allowsimilarity ?? 10)}</allowsimilarity>`,
        `    <minwordlimit>${q.minwordlimit}</minwordlimit>`,
        `    <maxwordlimit>${q.maxwordlimit}</maxwordlimit>`,
        `    <maxbytes>${q.maxbytes}</maxbytes>`,
        `    <filetypeslist>${xmlEscapeText(q.filetypeslist ?? "")}</filetypeslist>`,
        `    <enableautograde>${q.enableautograde}</enableautograde>`,
        `    <itemtype>${q.itemtype}</itemtype>`,
        `    <itemcount>${q.itemcount}</itemcount>`,
        `    <showfeedback>${q.showfeedback}</showfeedback>`,
        `    <showcalculation>${q.showcalculation}</showcalculation>`,
        `    <showtextstats>${q.showtextstats}</showtextstats>`,
        `    <textstatitems>${xmlEscapeText(q.textstatitems ?? "")}</textstatitems>`,
        `    <showgradebands>${q.showgradebands}</showgradebands>`,
        `    <addpartialgrades>${q.addpartialgrades}</addpartialgrades>`,
        `    <showtargetphrases>${q.showtargetphrases}</showtargetphrases>`,
        `    <errorcmid>${xmlEscapeText(q.errorcmid ?? "")}</errorcmid>`,
        `    <errorpercent>${serializeEssayNumber(q.errorpercent ?? 0)}</errorpercent>`,
        `    <errorfullmatch>${q.errorfullmatch}</errorfullmatch>`,
        `    <errorcasesensitive>${q.errorcasesensitive}</errorcasesensitive>`,
        `    <errorignorebreaks>${q.errorignorebreaks}</errorignorebreaks>`,
        `    <correctfeedback format="html"><text>${cdata(q.correctfeedback ?? "")}</text></correctfeedback>`,
        `    <incorrectfeedback format="html"><text>${cdata(q.incorrectfeedback ?? "")}</text></incorrectfeedback>`,
        `    <partiallycorrectfeedback format="html"><text>${cdata(q.partiallycorrectfeedback ?? "")}</text></partiallycorrectfeedback>`,
        `    <answers>`,
        `        <gradeband percent="100">${q.itemcount}</gradeband>`,
        `    </answers>`,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
