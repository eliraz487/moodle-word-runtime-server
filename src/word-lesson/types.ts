export type ContentBlockKind = "title" | "body" | "instructions" | "source" | "unknown";

export type ContentBlockPresentation =
  | "pageTitle"
  | "segmentTitle"
  | "sectionTitle"
  | "pageBody"
  | "styledText"
  | "instructions"
  | "gather"
  | "practiceExam"
  | "thought"
  | "deepening"
  | "concept"
  | "scripture"
  | "mishnaSource"
  | "commentary"
  | "mishnaCommentary"
  | "earlyCommentary"
  | "lateCommentary"
  | "summary"
  | "pageSummary"
  | "video"
  | "audio"
  | "table"
  | "link";

export type ContentBlockMergeBehavior = "auto" | "separate" | "merge";

export interface ContentTooltip {
  text: string;
  tooltip: string;
}

export interface LessonMeta {
  unitName: string | null;
  cluster: string | null;
  pair: string | null;
  lessonNumber: string | null;
  lessonName: string | null;
  lessonType: string | null;
  description?: string | null;
  mishnaReference?: string | null;
}

export interface LessonCompanionSource {
  enabled: boolean;
  kind: "modularTalmud";
  reference: string | null;
  title: string;
  url: string;
}

export interface ContentBlock {
  kind: ContentBlockKind;
  presentation?: ContentBlockPresentation;
  mergeBehavior?: ContentBlockMergeBehavior;
  text: string;
  /** Semantic formatting preserved from Word without carrying source colors or fonts. */
  formattedHtml?: string;
  /** Render fixed template chrome even when the source marker has no body text. */
  renderWhenEmpty?: boolean;
  tooltips?: ContentTooltip[];
  embeddedImages?: EmbeddedImageInfo[];
}

export interface EmbeddedImageInfo {
  relationshipId: string;
  fileName: string;
  mimeType: string;
  base64: string;
  altText?: string | null;
}

export interface ParsedQuestionData {
  activityKind?: "wordCloud" | "stickyNotes" | "forum" | "survey";
  options?: string[];
  correctOptionIndexes?: number[];
  missingWords?: string[];
  missingWordDistractors?: string[];
  markedWords?: string[];
  pairs?: Array<{ right: string; left: string }>;
  matchingDistractors?: string[];
  items?: string[];
}

export interface ParsedQuestionRaw {
  cellsText: string[];
  tableIndex: number;
  rowIndex: number;
  paragraphs?: ParsedRawParagraph[];
  promptHtml?: string;
  responseTemplateHtml?: string;
  teacherAnswerHtml?: string;
  embeddedImages?: EmbeddedImageInfo[];
  optionMetadata?: Array<{
    index: number;
    marker: string | null;
    originalText: string;
    normalizedText: string;
  }>;
}

export interface ParsedQuestion {
  questionNumber: number;
  questionType: string | null;
  sourceLink: string | null;
  questionText: string | null;
  parsed: ParsedQuestionData;
  raw: ParsedQuestionRaw;
}

export interface ParsedPage {
  pageNumber: number;
  pageTitle: string | null;
  contentBlocks: ContentBlock[];
  questions: ParsedQuestion[];
}

export interface ParsedLessonFile {
  lessonIndex: number;
  fileName: string;
  meta: LessonMeta;
  pages: ParsedPage[];
  sourceFormat?: ParsedLessonSourceFormat;
}

export type ParsedLessonSourceFormat = "color-coded" | "bracket" | "freeform";

export interface ParsedLesson {
  meta: LessonMeta;
  pages: ParsedPage[];
  lessons?: ParsedLessonFile[];
  sourceFormat?: ParsedLessonSourceFormat;
}

export interface RunStyle {
  highlight: string | null;
  color: string | null;
  underline: string | null;
  bold: boolean;
  shading: string | null;
  italic: boolean;
  strike: boolean;
  rtl: boolean;
  font: string | null;
  size: string | null;
}

export interface RunInfo {
  text: string;
  style: RunStyle;
  linkUrl?: string | null;
  tooltip?: string | null;
}

export interface ParsedRawParagraph {
  text: string;
  isListItem: boolean;
  runs: RunInfo[];
  hyperlinkUrls?: string[];
  embeddedImages?: EmbeddedImageInfo[];
}

export interface ParagraphInfo {
  text: string;
  runs: RunInfo[];
  isListItem: boolean;
  hyperlinkUrls?: string[];
  embeddedImages?: EmbeddedImageInfo[];
}

export interface CellBlockParagraph {
  kind: "paragraph";
  paragraph: ParagraphInfo;
}

export interface CellBlockTable {
  kind: "table";
  table: TableInfo;
}

export type CellBlock = CellBlockParagraph | CellBlockTable;

export interface CellInfo {
  text: string;
  paragraphs: ParagraphInfo[];
  blocks: CellBlock[];
}

export interface RowInfo {
  rowIndex: number;
  cells: CellInfo[];
}

export interface TableInfo {
  tableIndex: number;
  isNested: boolean;
  element: Element;
  rows: RowInfo[];
}
