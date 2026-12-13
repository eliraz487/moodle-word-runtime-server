import type {
  DragItemImage,
  DropZoneImage,
} from "../class-e-shared/ddmarkerTypes";
import { cdata, num, xmlEscapeText } from "./quiz";

/**
 * Drag & Drop Markers (qtype_ddmarker)
 * Updated to align with the manual XML structure provided.
 */

export type { DragItemImage, DropZoneImage } from "../class-e-shared/ddmarkerTypes";

export type DdmarkerPayload = {
  questionHtml: string;
  backgroundBase64: string; // The raw base64 string
  backgroundFileName: string; // The filename (e.g., "image.jpg")
  drags: DragItemImage[];
  dropZones: DropZoneImage[];
};

export type DdmarkerQuestion = {
  kind: "ddmarker";
  idnumber: string;
  name: string;
  questionHtml: string;
  backgroundBase64: string;
  backgroundFileName: string;
  dragitems: DragItemImage[];
  dropzones: DropZoneImage[];
  defaultgrade?: number;
  penalty?: number;
  hidden?: 0 | 1;
  generalfeedbackHtml?: string;
  correctfeedbackHtml?: string;
  partiallycorrectfeedbackHtml?: string;
  incorrectfeedbackHtml?: string;
  toXml: (categoryPath: string) => string;
};

// -------------------- factory --------------------

/**
 * Creates a drag-marker question model that embeds the configured image and drop zones.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name for the Moodle question bank.
 * @param payload Question content, background image, drag items and drop zones.
 * @param opts Optional grading and feedback values for the exported question.
 * @returns A `DdmarkerQuestion` object that knows how to serialize itself to XML.
 */
export function createDdmarkerQuestion(
  idnumber: string,
  name: string,
  payload: DdmarkerPayload,
  opts?: {
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;
    generalfeedbackHtml?: string;
    correctfeedbackHtml?: string;
    partiallycorrectfeedbackHtml?: string;
    incorrectfeedbackHtml?: string;
  },
): DdmarkerQuestion {
  const q: DdmarkerQuestion = {
    kind: "ddmarker",
    idnumber: idnumber ?? "",
    name: name ?? "Drag Marker Question",
    questionHtml: payload.questionHtml ?? "",
    backgroundBase64: payload.backgroundBase64,
    backgroundFileName: payload.backgroundFileName || "background_image.jpg",
    dragitems: payload.drags || [],
    dropzones: payload.dropZones || [],

    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,

    generalfeedbackHtml: opts?.generalfeedbackHtml ?? "ד",
    correctfeedbackHtml: opts?.correctfeedbackHtml ?? "<p>תשובתך נכונה.</p>",
    partiallycorrectfeedbackHtml:
      opts?.partiallycorrectfeedbackHtml ?? "<p>תשובתך נכונה חלקית.</p>",
    incorrectfeedbackHtml:
      opts?.incorrectfeedbackHtml ?? "<p>תשובתך אינה נכונה.</p>",

    toXml(categoryPath: string) {
      const dragXml = q.dragitems
        .map((d) =>
          [
            `    <drag>`,
            `      <no>${d.no}</no>`,
            `      <text>${cdata(d.html)}</text>`,
            `      <infinite>${d.infinite ? 1 : 0}</infinite>`,
            `      <noofdrags>${d.infinite ? 0 : 1}</noofdrags>`,
            `    </drag>`,
          ].join("\n"),
        )
        .join("\n");

      const dropXml = q.dropzones
        .map((z) =>
          [
            `    <drop>`,
            `      <no>${z.no}</no>`,
            `      <shape>${z.shape}</shape>`,
            `      <coords>${z.coords}</coords>`,
            `      <choice>${z.choice}</choice>`,
            `      <xleft>${z.xleft}</xleft>`,
            `      <ytop>${z.ytop}</ytop>`,
            `    </drop>`,
          ].join("\n"),
        )
        .join("\n");

      return [
        `  <question type="ddimageortext">`,
        `    <name><text>${xmlEscapeText(q.name)}</text></name>`,
        `    <questiontext format="html">`,
        `      <text>${cdata(q.questionHtml)}</text>`,
        `    </questiontext>`,
        `    <generalfeedback format="html"><text>${
          q.generalfeedbackHtml?.trim() ? cdata(q.generalfeedbackHtml) : ""
        }</text></generalfeedback>`,
        `      <file name="${q.backgroundFileName}" encoding="base64">${q.backgroundBase64}</file>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(q.idnumber)}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        `    <correctfeedback format="html"><text>${cdata(q.correctfeedbackHtml!)}</text></correctfeedback>`,
        `    <partiallycorrectfeedback format="html"><text>${cdata(q.partiallycorrectfeedbackHtml!)}</text></partiallycorrectfeedback>`,
        `    <incorrectfeedback format="html"><text>${cdata(q.incorrectfeedbackHtml!)}</text></incorrectfeedback>`,
        `    <shownumcorrect/>`,
        `    <backgroundimage><text>${q.backgroundFileName}</text></backgroundimage>`,
        dragXml,
        dropXml,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
