export type TemplateDesignProfile = "literature" | "bible" | "toshba";
export type TemplateContentKey =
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
export type TemplateQuestionKey = "american" | "survey" | "open" | "fill" | "fit" | "marker";
export type TemplateWorksheetKey = "examinerInstructions";
export type TemplateGroupKey = "content" | "questions" | "worksheet";
export interface TemplateComponentDefinition<TKey extends string> {
  description: string;
  enabled: boolean;
  key: TKey;
  keywords: string[];
  label: string;
  required?: boolean;
}
export interface TemplateComponentCatalog {
  content: Array<TemplateComponentDefinition<TemplateContentKey>>;
  questions: Array<TemplateComponentDefinition<TemplateQuestionKey>>;
}
export type TemplateSectionPath =
  | "content"
  | "content.pageTitle"
  | "content.segmentTitle"
  | "content.sectionTitle"
  | "content.pageBody"
  | "content.styledText"
  | "content.instructions"
  | "content.gather"
  | "content.practiceExam"
  | "content.thought"
  | "content.deepening"
  | "content.concept"
  | "content.scripture"
  | "content.mishnaSource"
  | "content.commentary"
  | "content.mishnaCommentary"
  | "content.earlyCommentary"
  | "content.lateCommentary"
  | "content.summary"
  | "content.pageSummary"
  | "content.video"
  | "content.audio"
  | "content.table"
  | "content.link"
  | "questions"
  | "questions.american"
  | "questions.survey"
  | "questions.open"
  | "questions.fill"
  | "questions.fit"
  | "questions.marker"
  | "worksheet"
  | "worksheet.examinerInstructions";

export interface TemplateSection {
  shellHtml: string;
  promptHtml: string;
  supplementaryHtml: string;
  itemHtml: string;
  iframeHtml: string;
  imageHtml: string;
  linkCardHtml: string;
}

export interface TemplateSettings {
  version: number;
  updatedAt: string;
  stylePolicy?: "default" | "configured-only";
  gradingPolicy?: "profile-default" | "equal-all-questions";
  tableStyles?: { table: string; header: string; cell: string; alternateCell: string };
  profile?: TemplateDesignProfile;
  components: TemplateComponentCatalog;
  templates: {
    content: Record<TemplateContentKey, TemplateSection>;
    questions: Record<TemplateQuestionKey, TemplateSection>;
    worksheet: Record<TemplateWorksheetKey, TemplateSection>;
  };
}

export interface TemplateValidationError {
  path: string;
  message: string;
  code: "required" | "unknown_token" | "unsafe_html" | "invalid_type";
}

export interface TemplatePreviewContext {
  meta: {
    unitName: string | null;
    cluster: string | null;
    pair: string | null;
    lessonNumber: string | null;
    lessonName: string | null;
    lessonType: string | null;
    description?: string | null;
    mishnaReference: string | null;
  };
  page: {
    number: number;
    title: string | null;
  };
  question?: {
    number: number;
    type: string | null;
    sourceLink: string | null;
    promptHtml: string;
  };
  content?: {
    kind: string;
    textHtml: string;
    mediaHtml: string;
    videoUrl: string;
    videoEmbedUrl: string;
    linkUrl: string;
    imageUrl: string;
  };
  answers?: {
    count: number;
    itemsHtml: string;
  };
  item?: {
    index: number;
    textHtml: string;
    leftHtml: string;
    rightHtml: string;
    isCorrect: boolean;
    bracketedText: string;
  };
  media?: {
    kind: "image" | "iframe" | "link";
    url: string;
    displayUrl: string;
    hostLabel: string;
    title: string;
    description: string;
  };
  worksheet?: {
    clusterPairLabel: string;
    description: string;
    imageUrl: string;
    lessonBadge: string;
    lessonTitle: string;
    numbering: string;
    reference: string;
    workName: string;
  };
  promptHtml?: string;
  supplementaryHtml?: string;
}

export const TEMPLATE_CONTENT_KEYS: TemplateContentKey[] = [
  "pageTitle",
  "segmentTitle",
  "sectionTitle",
  "pageBody",
  "styledText",
  "instructions",
  "gather",
  "practiceExam",
  "thought",
  "deepening",
  "concept",
  "scripture",
  "mishnaSource",
  "commentary",
  "mishnaCommentary",
  "earlyCommentary",
  "lateCommentary",
  "summary",
  "pageSummary",
  "video",
  "audio",
  "table",
  "link",
];
export const TEMPLATE_QUESTION_KEYS: TemplateQuestionKey[] = [
  "american",
  "survey",
  "open",
  "fill",
  "fit",
  "marker",
];
export const TEMPLATE_WORKSHEET_KEYS: TemplateWorksheetKey[] = [
  "examinerInstructions",
];
export const TEMPLATE_SECTION_PATHS: TemplateSectionPath[] = [
  "content",
  "content.pageTitle",
  "content.segmentTitle",
  "content.sectionTitle",
  "content.pageBody",
  "content.styledText",
  "content.instructions",
  "content.gather",
  "content.practiceExam",
  "content.thought",
  "content.deepening",
  "content.concept",
  "content.scripture",
  "content.mishnaSource",
  "content.commentary",
  "content.mishnaCommentary",
  "content.earlyCommentary",
  "content.lateCommentary",
  "content.summary",
  "content.pageSummary",
  "content.video",
  "content.audio",
  "content.table",
  "content.link",
  "questions",
  "questions.american",
  "questions.survey",
  "questions.open",
  "questions.fill",
  "questions.fit",
  "questions.marker",
  "worksheet",
  "worksheet.examinerInstructions",
];
