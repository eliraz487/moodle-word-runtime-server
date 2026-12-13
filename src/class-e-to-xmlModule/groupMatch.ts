// ddwtos.ts
import type { DragItem, DropZone } from "../class-e-shared/ddwtosTypes";
import { cdata, num, xmlEscapeText } from "./quiz";

/**
 * Drag & Drop into Text (qtype_ddwtos)
 * We simulate "groups as boxes" by building HTML boxes with inline CSS + gaps [[n]] inside.
 * - Each group box contains as many gaps as there are items assigned to that group
 * - dragitem carries <group> so Moodle restricts what can be dropped where
 * - dropzone also carries <group>
 *
 * Payload expected:
 * {
 *   groups: string[] (HTML titles),
 *   listSelect: { text: string }[] (HTML drags),
 *   answer: Array<[itemIndex1Based, groupIndex0Based]>
 * }
 */

export type DdwtosGroupsPayload = {
  groups: string[]; // HTML title per group
  listSelect: { text: string }[]; // draggable items (HTML)
  /**
   * Pairs: [itemIndex (1-based), groupIndex (0-based)]
   * Example: [4,1] => item #4 belongs to group #2
   */
  answer: Array<[number, number]>;
};

export type DdwtosQuestion = {
  kind: "ddwtos";
  idnumber: string;
  name: string;

  questionHtml: string;
  introductionHtml?: string;

  defaultgrade?: number; // default 1
  penalty?: number; // default 0.3333333
  hidden?: 0 | 1; // default 0

  generalfeedbackHtml?: string;
  correctfeedbackHtml?: string;
  partiallycorrectfeedbackHtml?: string;
  incorrectfeedbackHtml?: string;

  /** ddwtos parts (already built) */
  dragitems: DragItem[];

  toXml: (categoryPath: string) => string;
};

export type { DragItem, DropZone } from "../class-e-shared/ddwtosTypes";

// -------------------- helpers --------------------

/**
 * Converts an unknown value to an integer and throws when the value is not a valid integer.
 * @param n Raw value that should represent an integer.
 * @param label Field name used in the error message.
 * @returns The parsed integer value.
 */
function assertInt(n: unknown, label: string): number {
  const x = Number(n);
  if (!Number.isInteger(x))
    throw new Error(`${label} must be int, got: ${String(n)}`);
  return x;
}

/**
 * Converts a zero-based group index into Moodle's one-based group numbering.
 * @param groupIdx0 Zero-based group index from the payload.
 * @param groupsCount Total number of available groups.
 * @returns The one-based group number expected by Moodle.
 */
function group0To1(groupIdx0: number, groupsCount: number): number {
  if (groupIdx0 < 0 || groupIdx0 >= groupsCount) {
    throw new Error(
      `groupIndex out of range: ${groupIdx0} (groups=${groupsCount})`,
    );
  }
  return groupIdx0 + 1;
}

/**
 * Normalizes arbitrary HTML/text input into a trimmed string.
 * @param s Raw value taken from the payload.
 * @returns A trimmed string representation of the input.
 */
function normalizeHtml(s: unknown): string {
  return String(s ?? "").trim();
}

/**
 * Builds a lookup map from draggable item number to its target group index.
 * @param payload Original drag-and-drop payload received from the renderer.
 * @returns Map of item numbers to zero-based group indexes.
 */
function buildAnswerMap(payload: DdwtosGroupsPayload): Map<number, number> {
  const m = new Map<number, number>();
  const nItems = payload.listSelect.length;

  for (const pair of payload.answer ?? []) {
    const itemNo = assertInt(pair?.[0], "answer item index");
    const groupIdx0 = assertInt(pair?.[1], "answer group index");

    if (itemNo < 1 || itemNo > nItems) {
      throw new Error(
        `answer item index out of range: ${itemNo} (listSelect=${nItems})`,
      );
    }

    // allow overwriting (last one wins) but usually you want each item once
    m.set(itemNo, groupIdx0);
  }

  return m;
}

type BoxStyles = {
  wrapper?: string;
  title?: string;
  gapsRow?: string;
};
type AnswerPair = [number, number];

/**
 * Groups answer pairs by target group and shuffles the order inside each group.
 * @param answer Raw answer pairs from the incoming payload.
 * @returns A map from group number to the shuffled list of question numbers.
 */
function groupAndShuffleAnswers(answer: AnswerPair[]) {
  const map = new Map<number, number[]>();

  // קיבוץ לפי group
  for (const [questionNo, groupNo] of answer) {
    if (!map.has(groupNo)) map.set(groupNo, []);
    map.get(groupNo)!.push(questionNo);
  }

  // ערבוב (Fisher–Yates)
  for (const nums of map.values()) {
    for (let i = nums.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [nums[i], nums[j]] = [nums[j], nums[i]];
    }
  }

  return map; // Map<groupNo, shuffled questionNos[]>
}

/**
 * Builds the visible HTML boxes and the drop-zone metadata for a grouped ddwtos question.
 * @param groupTitlesHtml Rendered titles for each group box.
 * @param gapsPerGroup Number of gaps that should be created in each group.
 * @param styles Inline style overrides for the generated markup.
 * @param answer Original answer payload used to align gaps with groups.
 * @returns Generated HTML plus the list of matching drop zones.
 */
function buildBoxesHtmlAndZones(
  groupTitlesHtml: string[],
  gapsPerGroup: number[],
  styles: Required<BoxStyles>,
  answer: DdwtosGroupsPayload,
): { html: string; dropzones: DropZone[] } {
  let gapNo = 1;
  const dropzones: DropZone[] = [];
  const grouped = groupAndShuffleAnswers(answer.answer);

  const boxesHtml = groupTitlesHtml
    .map((titleHtml, groupIdx0) => {
      const group1 = group0To1(groupIdx0, groupTitlesHtml.length);
      const nGaps = gapsPerGroup[groupIdx0] ?? 0;

      const questions = grouped.get(groupIdx0) ?? [];
      const gaps2 = questions.map((qNo) => `[[${qNo}]]`).join(" ");
      const gaps = Array.from({ length: nGaps }, () => {
        const current = gapNo++;
        dropzones.push({ no: current, group: group1 });
        return `[[${current}]]`;
      }).join(" ");

      return [
        `<div style="border: 2px solid #4A90E2; border-radius: 10px; padding: 12px; margin-bottom: 12px; background: #f7fbff;">`,
        `  <h3 style="margin-top: 0;">${titleHtml}</h3>`,
        `  <p>${gaps2}</p>`,
        `</div>`,
      ].join("\n");
    })
    .join("\n\n");

  return { html: boxesHtml, dropzones };
}

// -------------------- public factory --------------------
export type DdwtosInlinePayload = {
  questionHtml: string; // כולל [[1]] [[2]] בתוך הטקסט
  dragitems: DragItem[];
};

/**
 * Creates a ddwtos question when the text already contains Moodle placeholders.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name in the bank.
 * @param payload Inline question HTML together with its draggable items.
 * @param opts Optional introduction, grading and feedback settings.
 * @returns A `DdwtosQuestion` object with XML serialization logic.
 */
export function createDdwtosQuestionFromInlineText(
  idnumber: string,
  name: string,
  payload: DdwtosInlinePayload,
  opts?: {
    introductionHtml?: string;
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;
    generalfeedbackHtml?: string;
    correctfeedbackHtml?: string;
    partiallycorrectfeedbackHtml?: string;
    incorrectfeedbackHtml?: string;
  },
): DdwtosQuestion {
  if (!payload?.questionHtml?.trim())
    throw new Error("ddwtos-inline: payload.questionHtml is required");
  if (!payload?.dragitems?.length)
    throw new Error("ddwtos-inline: payload.dragitems must be non-empty");

  const q: DdwtosQuestion = {
    kind: "ddwtos",
    idnumber,
    name,
    questionHtml: payload.questionHtml,

    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,
    introductionHtml: opts?.introductionHtml,

    generalfeedbackHtml: opts?.generalfeedbackHtml ?? "",
    correctfeedbackHtml: opts?.correctfeedbackHtml ?? "<p>תשובתך נכונה.</p>",
    partiallycorrectfeedbackHtml:
      opts?.partiallycorrectfeedbackHtml ?? "<p>תשובתך נכונה חלקית.</p>",
    incorrectfeedbackHtml:
      opts?.incorrectfeedbackHtml ?? "<p>תשובתך אינה נכונה.</p>",

    dragitems: payload.dragitems,

    toXml(categoryPath: string) {
      const dragXml = q.dragitems
        .map((d) =>
          [
            `    <dragbox>`,
            `      <text>${cdata(d.html)}</text>`,
            `      <group>${d.group}</group>`,
            `    </dragbox>`,
          ].join("\n"),
        )
        .join("\n");

      const introXml =
        q.introductionHtml !== undefined
          ? `    <introduction>${cdata(q.introductionHtml)}</introduction>`
          : `    <introduction></introduction>`;
      return [
        `  <question type="ddwtos">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <name><text>${xmlEscapeText(q.name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(q.questionHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text>${q.generalfeedbackHtml?.trim() ? cdata(q.generalfeedbackHtml) : ""}</text></generalfeedback>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(q.idnumber ?? "")}</idnumber>`,
        introXml,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        dragXml,
        `    <correctfeedback format="html"><text>${cdata(q.correctfeedbackHtml ?? "")}</text></correctfeedback>`,
        `    <partiallycorrectfeedback format="html"><text>${cdata(q.partiallycorrectfeedbackHtml ?? "")}</text></partiallycorrectfeedback>`,
        `    <incorrectfeedback format="html"><text>${cdata(q.incorrectfeedbackHtml ?? "")}</text></incorrectfeedback>`,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}

/**
 * Creates a ddwtos question from grouped payload data and generates the final box layout.
 * @param idnumber Stable identifier written into the exported XML.
 * @param name Human-readable question name in the bank.
 * @param payload Group definitions, draggable items and answer mapping.
 * @param opts Optional grading, styling and feedback settings.
 * @returns A `DdwtosQuestion` object ready to serialize to Moodle XML.
 */
export function createDdwtosQuestionFromPayload(
  idnumber: string,
  name: string,
  payload: DdwtosGroupsPayload,
  opts?: {
    defaultgrade?: number;
    penalty?: number;
    hidden?: 0 | 1;

    /** style overrides for the HTML boxes */
    styles?: BoxStyles;

    /** feedback blocks */
    generalfeedbackHtml?: string;
    correctfeedbackHtml?: string;
    partiallycorrectfeedbackHtml?: string;
    incorrectfeedbackHtml?: string;
  },
): DdwtosQuestion {
  if (!idnumber?.trim()) throw new Error("ddwtos: idnumber is required");
  if (!name?.trim()) throw new Error("ddwtos: name is required");

  if (!payload || !Array.isArray(payload.groups) || payload.groups.length < 1) {
    throw new Error("ddwtos: payload.groups must be a non-empty array");
  }
  if (!Array.isArray(payload.listSelect) || payload.listSelect.length < 1) {
    throw new Error("ddwtos: payload.listSelect must be a non-empty array");
  }
  if (!Array.isArray(payload.answer) || payload.answer.length < 1) {
    throw new Error("ddwtos: payload.answer must be a non-empty array");
  }

  const groupsCount = payload.groups.length;
  const answerMap = buildAnswerMap(payload);

  // Count gaps per group based on answer[]
  const gapsPerGroup = new Array(groupsCount).fill(0);
  for (const [itemNoRaw, groupIdx0Raw] of payload.answer) {
    const itemNo = assertInt(itemNoRaw, "answer item index");
    const groupIdx0 = assertInt(groupIdx0Raw, "answer group index");
    group0To1(groupIdx0, groupsCount);
    if (!answerMap.has(itemNo)) continue;
    gapsPerGroup[groupIdx0] += 1;
  }

  // Basic styles (inline CSS)
  const styles: Required<BoxStyles> = {
    wrapper:
      opts?.styles?.wrapper ??
      "border:2px solid #cfd8e3;border-radius:12px;padding:12px;margin:10px 0;background:#f7f9fc;",
    title: opts?.styles?.title ?? "margin:0 0 8px 0;font-weight:700;",
    gapsRow:
      opts?.styles?.gapsRow ??
      "margin:0;display:flex;gap:10px;flex-wrap:wrap;align-items:center;",
  };

  const groupTitlesHtml = payload.groups.map((g) => normalizeHtml(g));
  const { html: boxesHtml, dropzones } = buildBoxesHtmlAndZones(
    groupTitlesHtml,
    gapsPerGroup,
    styles,
    payload,
  );

  if (!dropzones.length) {
    throw new Error(
      "ddwtos: no dropzones generated. Check payload.answer mapping.",
    );
  }

  // Build dragitems, each assigned to its group (1-based)
  // NOTE: if an item is NOT in answerMap, we can either:
  // - exclude it (not draggable)
  // - include it as a distractor by assigning it to some group
  // Here: include all items; if missing mapping => assign to group 1 (distractor inside group 1).
  const groupsCountMap: Map<number, number> = new Map();
  let currentCount = 0;
  const dragitems: DragItem[] = payload.listSelect.map((it, idx0) => {
    const itemNo = idx0 + 1;

    const groupIdx0 = answerMap.has(itemNo)
      ? (answerMap.get(itemNo) as number)
      : 0;
    if (groupsCountMap.has(groupIdx0)) {
      currentCount = groupsCountMap.get(groupIdx0) as number;
      groupsCountMap.set(groupIdx0, currentCount + 1);
    } else {
      groupsCountMap.set(groupIdx0, 1);
    }

    const group1 = currentCount;

    return {
      no: itemNo,
      html: normalizeHtml(it?.text),
      group: group1,
    };
  });

  const q: DdwtosQuestion = {
    kind: "ddwtos",
    idnumber,
    name,
    questionHtml: boxesHtml,

    defaultgrade: opts?.defaultgrade ?? 1,
    penalty: opts?.penalty ?? 0.3333333,
    hidden: opts?.hidden ?? 0,

    generalfeedbackHtml: opts?.generalfeedbackHtml ?? "",
    correctfeedbackHtml: opts?.correctfeedbackHtml ?? "<p>תשובתך נכונה.</p>",
    partiallycorrectfeedbackHtml:
      opts?.partiallycorrectfeedbackHtml ?? "<p>תשובתך נכונה חלקית.</p>",
    incorrectfeedbackHtml:
      opts?.incorrectfeedbackHtml ?? "<p>תשובתך אינה נכונה.</p>",

    dragitems,

    toXml(categoryPath: string) {
      const dragXml = q.dragitems
        .map((d) => {
          // ddwtos accepts only limited formatting in drag text on some installs;
          // but you said Moodle accepts basic tags, so we keep HTML inside CDATA.
          return [
            `    <dragbox>`,
            `      <text>${cdata(d.html)}</text>`,
            `      <group>${d.group}</group>`,
            `    </dragbox>`,
          ].join("\n");
        })
        .join("\n");

      return [
        `  <question type="ddwtos">`,
        `    <category><text>${xmlEscapeText(categoryPath)}</text></category>`,
        `    <name><text>${xmlEscapeText(q.name)}</text></name>`,
        `    <questiontext format="html"><text>${cdata(q.questionHtml)}</text></questiontext>`,
        `    <generalfeedback format="html"><text>${
          q.generalfeedbackHtml?.trim() ? cdata(q.generalfeedbackHtml) : ""
        }</text></generalfeedback>`,
        `    <defaultgrade>${num(q.defaultgrade!)}</defaultgrade>`,
        `    <penalty>${num(q.penalty!)}</penalty>`,
        `    <hidden>${q.hidden}</hidden>`,
        `    <idnumber>${xmlEscapeText(q.idnumber ?? "")}</idnumber>`,
        `    <showstandardinstruction>0</showstandardinstruction>`,
        dragXml,
        `    <correctfeedback format="html"><text>${cdata(
          q.correctfeedbackHtml ?? "",
        )}</text></correctfeedback>`,
        `    <partiallycorrectfeedback format="html"><text>${cdata(
          q.partiallycorrectfeedbackHtml ?? "",
        )}</text></partiallycorrectfeedback>`,
        `    <incorrectfeedback format="html"><text>${cdata(
          q.incorrectfeedbackHtml ?? "",
        )}</text></incorrectfeedback>`,
        `  </question>`,
      ].join("\n");
    },
  };

  return q;
}
