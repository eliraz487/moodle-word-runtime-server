import { Inject, Injectable, Logger } from "@nestjs/common";
import { JSDOM } from "jsdom";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, request, type APIRequestContext, type APIResponse, type Page } from "playwright";
import type { TemplatePreviewContext } from "../word-lesson/template-settings/types";
import {
  buildTeacherGuideBookChapters,
  type MoodleTeacherGuideDesignProfile,
  type MoodleTeacherGuideLesson,
} from "./moodle-teacher-guide-book";
import {
  isMoodleTemplateDynamicFormField,
  withMoodleTemplateDynamicValues,
  type MoodleTemplateDynamicValue,
} from "./moodle-template-dynamics";
import { TemplateSettingsService } from "./template-settings.service";
import { planLessonFirstSectionOrder } from "./moodle-section-order";
import { choiceAllowsMultiple } from "./moodle-choice-selection";

type SyncMoodleQuestionsInput = {
  clearWorksheetQuestionBankCategory?: boolean;
  editUrl: string;
  moduleXml: string;
  categoryValue?: string;
  clearExisting?: boolean;
  cookieHeader?: string;
  normalizePageNumbers?: boolean;
  questionPageNumbers?: Record<string, number>;
  relaxedMatching?: boolean;
  respectPageNumbers?: boolean;
  reuseImportedCategory?: string;
  skipQuestionBankMove?: boolean;
};

type ListMoodleWorksheetQuestionsInput = {
  cookieHeader?: string;
  worksheetUrl: string;
};

type DeleteMoodleWorksheetQuestionsInput = {
  cookieHeader?: string;
  deleteAll?: boolean;
  removeIndices?: number[];
  slotIds?: number[];
  worksheetUrl: string;
};

type DeleteMoodleQuestionBankQuestionsInput = {
  categoryValue?: string;
  cookieHeader?: string;
  qids: number[];
  worksheetUrl: string;
};

type ListMoodleWorksheetContentPagesInput = {
  cookieHeader?: string;
  worksheetUrl: string;
};

type DeleteMoodleWorksheetContentPagesInput = {
  contentIds?: number[];
  cookieHeader?: string;
  deleteAll?: boolean;
  worksheetUrl: string;
};

type UpdateMoodleWorksheetExaminerInstructionsInput = {
  cookieHeader?: string;
  templateProfile?: string;
  worksheetExaminerInstructions?: SyncMoodleWorksheetExaminerInstructionsInput;
  worksheetName?: string;
  worksheetUrl: string;
};

type UpdateMoodlePageContentInput = {
  cookieHeader?: string;
  pageAutomationMeta?: SyncMoodleWorksheetExaminerInstructionsInput;
  pageContentHtml: string;
  pageName?: string;
  pageUrl: string;
};

type UpdateMoodleLabelContentInput = {
  cookieHeader?: string;
  labelAutomationMeta?: SyncMoodleWorksheetExaminerInstructionsInput;
  labelContentHtml?: string;
  labelName?: string;
  labelUrl: string;
};

type CreateMoodleTopicInput = {
  clusterUrl: string;
  cookieHeader?: string;
  topicName: string;
  topicSummaryHtml?: string;
};

type CreateMoodleWorksheetContentPageInput = {
  contentHtml: string;
  contentName: string;
  contentType?: string;
  cookieHeader?: string;
  pageNumber?: number;
  worksheetUrl: string;
};

type UpdateMoodleWorksheetContentPageInput = {
  contentHtml: string;
  contentId: number;
  contentName?: string;
  contentType?: string;
  cookieHeader?: string;
  worksheetUrl: string;
};

type UpdateMoodleWorksheetContentPagesInput = {
  contentPages: Array<{
    contentHtml: string;
    contentId: number;
    contentName?: string;
    contentType?: string;
  }>;
  cookieHeader?: string;
  worksheetUrl: string;
};

type SyncMoodleWorksheetContentPageInput = {
  contentHtml: string;
  contentName: string;
  contentType?: string;
  pageNumber?: number;
};

type SyncMoodleWorksheetInput = {
  authStorageState?: PlaywrightStorageState;
  categoryValue?: string;
  clearWorksheetQuestionBankCategory?: boolean;
  contentPages?: SyncMoodleWorksheetContentPageInput[];
  cookieHeader?: string;
  credentials?: MoodleCredentials;
  moduleXml?: string;
  normalizePageNumbers?: boolean;
  persistStorageState?: boolean;
  prepareExternalActivities?: boolean;
  relaxedMatching?: boolean;
  respectPageNumbers?: boolean;
  templateProfile?: string;
  templateWorksheetUrl?: string;
  worksheetExaminerInstructions?: SyncMoodleWorksheetExaminerInstructionsInput;
  worksheetName?: string;
  worksheetUrl: string;
};

type SyncMoodleWorksheetExaminerInstructionsInput = {
  cluster?: string | null;
  description?: string | null;
  lessonType?: string | null;
  numbering?: string | null;
  pair?: string | null;
  imageUrl?: string | null;
  mishnaReference?: string | null;
  unitName?: string | null;
  workTitle?: string | null;
};

type CreateMoodleWorksheetFromTemplateInput = {
  cookieHeader?: string;
  createWorksheetUrl: string;
  sourceWorksheetUrl?: string;
  templateProfile?: string;
};

type InspectMoodleWorksheetTemplateInput = {
  cookieHeader?: string;
  worksheetUrl: string;
};

type InspectMoodleModuleTemplateInput = {
  cookieHeader?: string;
  moduleKind: MoodleModuleTemplateKind;
  moduleUrl: string;
};

export type MoodleCredentials = {
  password: string;
  username: string;
};

export type SyncMoodleWorksheetBatchItem = Omit<
  SyncMoodleWorksheetInput,
  "authStorageState" | "cookieHeader" | "credentials" | "persistStorageState" | "worksheetUrl"
> & {
  clientId: string;
  draftId?: string;
};

export type SyncMoodleWorksheetBatchInput = {
  credentials: MoodleCredentials;
  targetCreateUrl: string;
  worksheets: SyncMoodleWorksheetBatchItem[];
};

export type SyncMoodleWorksheetBatchItemResult =
  | {
      clientId: string;
      result: SyncMoodleWorksheetResult;
      status: "success";
      warning?: string;
    }
  | {
      clientId: string;
      error: string;
      status: "error";
    };

export type SyncMoodleWorksheetBatchProgress = {
  completedCount: number;
  item: SyncMoodleWorksheetBatchItemResult;
  totalCount: number;
};

export type SyncMoodleWorksheetBatchOptions = {
  onProgress?: (
    progress: SyncMoodleWorksheetBatchProgress,
  ) => Promise<void> | void;
};

function omitWorksheetBatchMetadata(
  {
    clientId: _clientId,
    draftId: _draftId,
    ...worksheet
  }: SyncMoodleWorksheetBatchItem,
): Omit<SyncMoodleWorksheetBatchItem, "clientId" | "draftId"> {
  return worksheet;
}

export type PublishMoodleTeacherGuideBookInput = {
  beforeModuleId?: string | null;
  credentials: MoodleCredentials;
  designProfile?: MoodleTeacherGuideDesignProfile;
  guideContentHtml?: string;
  lessons: MoodleTeacherGuideLesson[];
  targetCreateUrl: string;
  workTitle: string;
};

export type EnsureMoodleStudenthoodAssignmentInput = {
  credentials: MoodleCredentials;
  targetCreateUrl: string;
  workTitle: string;
};

export type MoodleWorksheetBatchTarget = {
  beforeModuleId: string | null;
  courseId: string;
  origin: string;
  sectionNumber: string;
};

export type MoodleWorksheetTemplateField = {
  displayValue: string;
  dynamicValue?: MoodleTemplateDynamicValue;
  kind: "boolean" | "date" | "editor" | "number" | "password" | "select" | "text";
  label: string;
  name: string;
  options?: Array<{
    label: string;
    value: string;
  }>;
  overrideValue?: string;
  value?: string;
};

export type MoodleWorksheetTemplateSection = {
  fields: MoodleWorksheetTemplateField[];
  title: string;
};

export type MoodleWorksheetTemplateSnapshot = {
  cmid: string;
  courseId: string | null;
  dynamicValues: MoodleTemplateDynamicValue[];
  fieldCount: number;
  inspectedAt: string;
  maxGrade: string | null;
  name: string;
  sections: MoodleWorksheetTemplateSection[];
  settingsUrl: string;
  sourceUrl: string;
};

export const MOODLE_MODULE_TEMPLATE_KINDS = [
  "worksheet",
  "book",
  "wordcloud",
  "stickynotes",
  "forum",
  "choice",
  "quiz",
] as const;

export type MoodleModuleTemplateKind = typeof MOODLE_MODULE_TEMPLATE_KINDS[number];

export type MoodleModuleTemplateSnapshot = MoodleWorksheetTemplateSnapshot & {
  moduleKind: MoodleModuleTemplateKind;
  moduleLabel: string;
  moduleName: string;
};

type CreateMoodleWorksheetQuestionFieldValue = boolean | number | string | null;

type CreateMoodleWorksheetQuestionInput = {
  addonPage?: number;
  cookieHeader?: string;
  defaultMark?: number;
  fieldValues?: Record<string, CreateMoodleWorksheetQuestionFieldValue>;
  questionName: string;
  questionText?: string;
  questionType: string;
  worksheetUrl: string;
};

type ParsedModuleQuestion = {
  defaultMark: number;
  idnumber: string;
  normalizedName: string;
  pageNumber: number | null;
  questionText: string;
  rawName: string;
  type: string;
};

const DIRECT_CREATE_QUESTION_TYPES = new Set(["moemarker"]);

type DerivedUrls = {
  cmid: string;
  contentListUrl: string;
  editUrl: string;
  importUrl: string;
  origin: string;
  questionBankUrl: string;
  settingsUrl: string;
};

type MoodleExternalActivityType = "choice" | "forum" | "stickynotes" | "wordcloud";

type MoodleExternalActivityPlacement = {
  courseId: string;
  origin: string;
  sectionNumber: string;
};

type MoodleExternalActivityPlaceholder = {
  activityKind: string;
  activityLabel: string;
  activityName: string;
  activityType: MoodleExternalActivityType;
  choiceOptions: string[];
  placeholder: string;
  promptHtml: string;
  questionName: string;
  sourceItemId: string;
};

type MoodleExternalActivityTemplateConfig = {
  fixedFieldOverrides: Record<string, string>;
  sourceUrl: string | null;
};

export type MoodleExternalActivitySummary = {
  activityKind: string;
  activityName: string;
  activityType: MoodleExternalActivityType;
  choiceOptions?: string[];
  created: boolean;
  sourceItemId: string;
  viewUrl: string;
};

type MoodlePageSettingsUrls = {
  cmid: string;
  origin: string;
  settingsUrl: string;
};

type MoodleLabelSettingsUrls = {
  cmid: string;
  origin: string;
  settingsUrl: string;
};

type MoodlePageCreateUrls = {
  createUrl: string;
  origin: string;
};

type MoodleLabelCreateUrls = {
  createUrl: string;
  origin: string;
};

type MoodleCourseSectionUrls = {
  courseId: string;
  editUrl: string;
  origin: string;
  sectionId: string;
  viewUrl: string;
};

type MoodleWorksheetCreateUrls = {
  createUrl: string;
  origin: string;
};

type CourseSectionSummary = {
  isPageSection: boolean;
  isTopicSection: boolean;
  sectionId: string;
  sectionNumber: string;
  title: string | null;
};

type WorksheetRestConfig = {
  ajaxUrl: string;
  courseId: string;
  moeworksheetsId: string;
};

type ContentPageSummary = {
  contentId: number;
  contentName: string;
  deleteUrl: string;
  editUrl: string;
  order: number;
};

type QuestionBankRow = {
  fieldName: string;
  normalizedName: string;
  qid: number;
  rowName: string;
};

type SelectedQuestion = {
  bankName: string;
  fieldName: string;
  pageNumber: number | null;
  qid: number;
  rawName: string;
};

type SelectedQuestionBatch = {
  pageNumber: number;
  questions: SelectedQuestion[];
};

type SlotSummary = {
  pageLabel: string;
  questionName: string;
  slotLabel: string;
};

export type MoodleWorksheetQuestion = {
  order: number;
  pageLabel: string;
  questionId: number | null;
  questionName: string;
  questionText: string;
  questionType: string | null;
  removeIndex: number | null;
  slotId: number | null;
  slotLabel: string;
};

export type MoodleWorksheetContentPage = {
  contentHtml: string;
  contentId: number;
  contentName: string;
  contentType: string | null;
  deleteUrl: string;
  editUrl: string;
  order: number;
};

type HtmlPage = {
  body: string;
  doc: Document;
  response: APIResponse;
  url: string;
};

type MoodleAjaxEnvelope<T> = {
  data: T;
  error: boolean;
  exception?: {
    message?: string;
  };
  message?: string;
};

type MoodleDynamicFormResponse = {
  data?: string;
  html?: string;
  submitted: boolean;
};

type WorksheetQuestionCategoryMetadata = {
  categoryId: string;
  categoryName: string;
  contextId: string;
  courseId: string;
  parentId: string;
  questionCount: string;
  sortOrder: string;
};

type ExtractedForm = {
  actionUrl: string;
  fields: Record<string, string>;
  fileFieldName: string | null;
  presentFieldNames: string[];
  submitButton: {
    name: string | null;
    value: string;
  } | null;
  toggleFieldNames: string[];
};

type MoodleFilePickerConfig = {
  areaMaxBytes: string;
  author: string;
  clientId: string;
  contextId: string;
  defaultLicense: string;
  env: string;
  itemId: string;
  maxBytes: string;
  uploadRepositoryId: string;
};

type PlaywrightStorageState = {
  cookies: Array<{
    domain: string;
    expires: number;
    httpOnly: boolean;
    name: string;
    path: string;
    sameSite: "Lax" | "None" | "Strict";
    secure: boolean;
    value: string;
  }>;
  origins: Array<{
    localStorage: Array<{
      name: string;
      value: string;
    }>;
    origin: string;
  }>;
};

export type SyncMoodleQuestionsResult = {
  clearedQuestions: number;
  cmid: string;
  editUrl: string;
  finalSlotCount: number;
  finalSlotSummaries: SlotSummary[];
  importedCategory: string;
  mappedQuestions: number;
  missingQuestionNames: string[];
  moduleQuestionCount: number;
  normalizedPageNumbers?: boolean;
  overriddenPageNumberCount?: number;
  questionBatchCount: number;
  respectPageNumbers: boolean;
  selectedQuestionIds: Array<{
    bankName: string;
    fieldName: string;
    moduleName: string;
    pageNumber: number | null;
    qid: number;
  }>;
};

export type ListMoodleWorksheetQuestionsResult = {
  cmid: string;
  editUrl: string;
  questionCount: number;
  questions: MoodleWorksheetQuestion[];
};

export type DeleteMoodleWorksheetQuestionsResult = {
  cmid: string;
  deletedCount: number;
  deletedQuestions: MoodleWorksheetQuestion[];
  editUrl: string;
  remainingQuestionCount: number;
  remainingQuestions: MoodleWorksheetQuestion[];
};

export type ListMoodleWorksheetContentPagesResult = {
  cmid: string;
  contentCount: number;
  contentListUrl: string;
  contentPages: MoodleWorksheetContentPage[];
};

export type DeleteMoodleWorksheetContentPagesResult = {
  cmid: string;
  contentListUrl: string;
  deletedContentPages: MoodleWorksheetContentPage[];
  deletedCount: number;
  remainingContentCount: number;
  remainingContentPages: MoodleWorksheetContentPage[];
};

export type UpdateMoodleWorksheetExaminerInstructionsResult = {
  cmid: string;
  updatedExaminerInstructions: true;
  worksheetExaminerInstructionsHtml: string;
  worksheetSettingsUrl: string;
};

export type UpdateMoodlePageContentResult = {
  cmid: string;
  createdPageName: string | null;
  createdPageUrl: string | null;
  pageContentHtml: string;
  pageCreatedFromTemplate: boolean;
  pageSettingsUrl: string;
  templateCopiedFieldCount: number | null;
  updatedPageContent: true;
};

export type UpdateMoodleLabelContentResult = {
  cmid: string;
  createdLabelName: string | null;
  createdLabelUrl: string | null;
  labelContentHtml: string;
  labelCreatedFromTemplate: boolean;
  labelSettingsUrl: string;
  templateCopiedFieldCount: number | null;
  updatedLabelContent: true;
};

export type CreateMoodleTopicResult = {
  courseId: string;
  createdTopicName: string;
  createdTopicSectionId: string;
  createdTopicSectionNumber: string;
  createdTopicUrl: string;
  labelCreateUrl: string;
  pageCreateUrl: string;
  topicEditUrl: string;
  topicSummaryHtml: string | null;
  worksheetCreateUrl: string;
};

export type CreateMoodlePageFromTemplateResult = {
  copiedFieldCount: number;
  createdPageCmid: string;
  createdPageName: string;
  createdPageSettingsUrl: string;
  createdPageUrl: string;
  sourcePageSettingsUrl: string;
};

export type CreateMoodleLabelFromTemplateResult = {
  copiedFieldCount: number;
  createdLabelCmid: string;
  createdLabelName: string;
  createdLabelSettingsUrl: string;
  createdLabelUrl: string;
  sourceLabelSettingsUrl: string;
};

export type CreateMoodleWorksheetFromTemplateResult = {
  copiedFieldCount: number;
  copiedMaxGrade: string | null;
  createdWorksheetCmid: string;
  createdWorksheetEditUrl: string;
  createdWorksheetSettingsUrl: string;
  createdWorksheetUrl: string;
  createdWorksheetName: string;
  sourceWorksheetSettingsUrl: string;
};

export type CreateMoodleWorksheetContentPageResult = {
  afterContentCount: number;
  beforeContentCount: number;
  cmid: string;
  connectedPageNumber: number | null;
  contentListUrl: string;
  contentPages: MoodleWorksheetContentPage[];
  createdContentPages: MoodleWorksheetContentPage[];
  editorUrl: string;
};

export type DeleteMoodleQuestionBankQuestionsResult = {
  categoryValue: string;
  cmid: string;
  deletedCount: number;
  deletedQuestionIds: number[];
  remainingQuestionCount: number;
};

export type UpdateMoodleWorksheetContentPageResult = {
  cmid: string;
  contentListUrl: string;
  updatedContentPage: MoodleWorksheetContentPage;
};

export type UpdateMoodleWorksheetContentPagesResult = {
  cmid: string;
  contentListUrl: string;
  updatedContentPages: MoodleWorksheetContentPage[];
};

export type CreateMoodleWorksheetQuestionResult = {
  afterQuestionCount: number;
  beforeQuestionCount: number;
  cmid: string;
  createdQuestions: MoodleWorksheetQuestion[];
  editUrl: string;
  editorUrl: string;
  questionType: string;
  questions: MoodleWorksheetQuestion[];
};

export type SyncMoodleWorksheetResult = {
  cmid: string;
  contentListUrl: string;
  createdExternalActivities: MoodleExternalActivitySummary[];
  createdContentPages: Array<{
    contentId: number;
    contentName: string;
    pageNumber: number | null;
  }>;
  deletedContentCount: number;
  deletedQuestionCount: number;
  editUrl: string;
  finalContentCount: number;
  finalQuestionCount: number;
  finalSlotSummaries: SlotSummary[];
  importedCategory: string | null;
  missingQuestionCount: number;
  missingQuestionNames: string[];
  moduleQuestionCount: number;
  questionBatchCount: number;
  respectPageNumbers: boolean;
  syncedQuestionCount: number;
  templateCopiedFieldCount: number | null;
  templateWorksheetUrl: string | null;
  worksheetCreatedName: string | null;
  worksheetCreatedUrl: string | null;
  worksheetCreatedFromTemplate: boolean;
  updatedExaminerInstructions: boolean;
  worksheetExaminerInstructionsHtml: string | null;
  worksheetSettingsUrl: string;
};

export type SyncMoodleWorksheetBatchResult = {
  results: SyncMoodleWorksheetBatchItemResult[];
  target: MoodleWorksheetBatchTarget;
};

export type PublishMoodleTeacherGuideBookResult = {
  bookCmid: string;
  bookName: string;
  bookUrl: string;
  chapters: Array<{
    questionCount: number;
    title: string;
  }>;
  target: MoodleWorksheetBatchTarget;
};

export type EnsureMoodleStudenthoodAssignmentResult = {
  assignmentCmid: string;
  assignmentName: "תלמידאות";
  assignmentUrl: string;
  created: boolean;
  target: MoodleWorksheetBatchTarget;
};

const CATEGORY_VALUE_ENV = (process.env.MOODLE_CATEGORY_VALUE ?? "").trim();
const STORAGE_STATE_PATH = (process.env.MOODLE_STORAGE_STATE_PATH ?? "").trim();
const COOKIE_HEADER_ENV = (process.env.MOODLE_COOKIE_HEADER ?? "").trim();
const MOODLE_USERNAME = (process.env.MOODLE_USERNAME ?? "").trim();
const MOODLE_PASSWORD = (process.env.MOODLE_PASSWORD ?? "").trim();
const HTTP_LOGIN_HEADLESS =
  String(process.env.MOODLE_HTTP_LOGIN_HEADLESS ?? "true").toLowerCase() !== "false";
const MOODLE_BROWSER_EXECUTABLE_PATH = (
  process.env.MOODLE_BROWSER_EXECUTABLE_PATH ?? ""
).trim();
const MOODLE_PROXY_SERVER = (process.env.MOODLE_PROXY_SERVER ?? "").trim();
const MOODLE_PROXY_USERNAME = (process.env.MOODLE_PROXY_USERNAME ?? "").trim();
const MOODLE_PROXY_PASSWORD = process.env.MOODLE_PROXY_PASSWORD ?? "";
const MOODLE_REQUEST_TIMEOUT_MS = Math.max(
  30_000,
  Number.parseInt(process.env.MOODLE_REQUEST_TIMEOUT_MS ?? "120000", 10) || 120_000,
);
const DEFAULT_CLEAR_EXISTING =
  String(process.env.MOODLE_CLEAR_EXISTING ?? "true").toLowerCase() === "true";
const DEFAULT_RELAXED_MATCHING =
  String(process.env.MOODLE_RELAXED_MATCHING ?? "false").toLowerCase() === "true";
const QUESTION_CATEGORY_EDIT_FORM_CLASS =
  "qbank_managecategories\\form\\question_category_edit_form";
const ARTIFACT_DIR = path.resolve(process.env.MOODLE_ARTIFACT_DIR ?? "output/qa/live");
const DEFAULT_STORAGE_STATE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../output/qa/live/moodle-storage-state.json",
);
const CWD_STORAGE_STATE_PATH = path.resolve(
  process.cwd(),
  "output/qa/live/moodle-storage-state.json",
);
const CWD_FALLBACK_STORAGE_STATE_PATH = path.resolve(
  process.cwd(),
  "output/qa/live/moodle-storage-state.json",
);
const DEFAULT_WORKSHEET_TEMPLATE_URL = (
  process.env.MOODLE_DEFAULT_WORKSHEET_TEMPLATE_URL
  ?? "https://artzi.lms.education.gov.il/course/modedit.php?update=1820286&return=1"
).trim();
const DEFAULT_MOODLE_ALLOWED_ORIGIN = "https://artzi.lms.education.gov.il";
const MOODLE_ALLOWED_ORIGINS = new Set(
  ((process.env.MOODLE_ALLOWED_ORIGINS ?? "").trim() || DEFAULT_MOODLE_ALLOWED_ORIGIN)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      try {
        return new URL(value).origin;
      } catch {
        throw new Error(`Invalid Moodle origin in MOODLE_ALLOWED_ORIGINS: ${value}`);
      }
    }),
);

function assertAllowedMoodleUrl(value: string): URL {
  const parsed = new URL(value);
  if (!MOODLE_ALLOWED_ORIGINS.has(parsed.origin)) {
    throw new Error(
      `Moodle URL origin is not allowed: ${parsed.origin}. Configure MOODLE_ALLOWED_ORIGINS to permit it.`,
    );
  }
  return parsed;
}

function resolveMoodleBrowserExecutablePath(): string | undefined {
  const candidates = [
    MOODLE_BROWSER_EXECUTABLE_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

function resolveMoodleProxy(): {
  password?: string;
  server: string;
  username?: string;
} | undefined {
  if (!MOODLE_PROXY_SERVER) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(MOODLE_PROXY_SERVER);
  } catch {
    throw new Error("Invalid MOODLE_PROXY_SERVER URL.");
  }
  if (!["http:", "https:", "socks5:"].includes(parsed.protocol)) {
    throw new Error("MOODLE_PROXY_SERVER must use http, https, or socks5.");
  }

  return {
    server: MOODLE_PROXY_SERVER,
    ...(MOODLE_PROXY_USERNAME ? { username: MOODLE_PROXY_USERNAME } : {}),
    ...(MOODLE_PROXY_PASSWORD ? { password: MOODLE_PROXY_PASSWORD } : {}),
  };
}
const DEFAULT_PAGE_TEMPLATE_URL = (
  process.env.MOODLE_DEFAULT_PAGE_TEMPLATE_URL
  ?? "https://artzi.lms.education.gov.il/course/modedit.php?update=1820284&return=1"
).trim();
const DEFAULT_LABEL_TEMPLATE_URL = (
  process.env.MOODLE_DEFAULT_LABEL_TEMPLATE_URL
  ?? "https://artzi.lms.education.gov.il/course/modedit.php?update=1820285&return=0&sr=36"
).trim();

function resolveWorksheetTemplateUrl(templateWorksheetUrl?: string | null): string {
  const normalized = templateWorksheetUrl?.trim() ?? "";
  const resolved = normalized || DEFAULT_WORKSHEET_TEMPLATE_URL;
  if (!resolved) {
    throw new Error("Missing default worksheet template URL.");
  }

  return resolved;
}

function resolvePageTemplateUrl(templatePageUrl?: string | null): string {
  const normalized = templatePageUrl?.trim() ?? "";
  const resolved = normalized || DEFAULT_PAGE_TEMPLATE_URL;
  if (!resolved) {
    throw new Error("Missing default page template URL.");
  }

  return resolved;
}

function resolveLabelTemplateUrl(templateLabelUrl?: string | null): string {
  const normalized = templateLabelUrl?.trim() ?? "";
  const resolved = normalized || DEFAULT_LABEL_TEMPLATE_URL;
  if (!resolved) {
    throw new Error("Missing default label template URL.");
  }

  return resolved;
}

function ensureDirectory(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

function writeHtmlArtifact(fileName: string, html: string): void {
  ensureDirectory(ARTIFACT_DIR);
  writeFileSync(path.join(ARTIFACT_DIR, fileName), html, "utf8");
}

function normalizeQuestionName(value: string): string {
  return String(value ?? "")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replace(/\s*"\s*/g, "\"")
    .replace(/\s*'\s*/g, "'")
    .replace(/\s+/g, " ")
    .replace(/\s+ID number\s+.*$/i, "")
    .trim();
}

function extractQuestionOrderPrefix(value: string): string | null {
  const normalized = normalizeQuestionName(value);
  const match = normalized.match(/^(Page\s+\d+\s*-\s*Question\s+\d+)/i);
  return match?.[1]?.replace(/\s+/g, " ").trim() ?? null;
}

function normalizeInlineText(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function normalizePositiveIntegerList(
  values: number[] | undefined,
  label: string,
): number[] {
  if (!Array.isArray(values)) {
    return [];
  }

  const normalized = Array.from(
    new Set(
      values
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0),
    ),
  );

  if (normalized.length !== values.length) {
    throw new Error(`${label} must contain only positive integers`);
  }

  return normalized;
}

function parsePageNumberFromName(questionName: string): number | null {
  const match = questionName.match(/(?:^|\s|\|)(?:Page|עמוד)\s+(\d+)(?=\s|\||$)/i);
  if (!match) {
    return null;
  }

  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseModuleXmlQuestions(moduleXml: string): ParsedModuleQuestion[] {
  const dom = new JSDOM(moduleXml, { contentType: "text/xml" });
  const doc = dom.window.document;
  const questionNodes = Array.from(doc.querySelectorAll("quiz > question"));
  const questions: ParsedModuleQuestion[] = [];

  for (const questionNode of questionNodes) {
    const type = (questionNode.getAttribute("type") ?? "").trim();
    if (type === "category") {
      continue;
    }

    const rawName =
      questionNode.querySelector("name > text")?.textContent?.trim() ?? "";
    if (!rawName) {
      continue;
    }

    questions.push({
      defaultMark: Number(questionNode.querySelector("defaultgrade")?.textContent ?? "1") || 1,
      idnumber: questionNode.querySelector("idnumber")?.textContent?.trim() ?? "",
      rawName,
      normalizedName: normalizeQuestionName(rawName),
      pageNumber: parsePageNumberFromName(rawName),
      questionText: questionNode.querySelector("questiontext > text")?.textContent ?? "",
      type,
    });
  }

  if (questions.length === 0) {
    throw new Error("No questions found in module XML");
  }

  return questions;
}

function removeDirectCreateQuestionsFromModuleXml(moduleXml: string): string {
  const dom = new JSDOM(moduleXml, { contentType: "text/xml" });
  const doc = dom.window.document;
  for (const questionNode of Array.from(doc.querySelectorAll("quiz > question"))) {
    const type = (questionNode.getAttribute("type") ?? "").trim().toLowerCase();
    if (DIRECT_CREATE_QUESTION_TYPES.has(type)) {
      questionNode.remove();
    }
  }
  return new dom.window.XMLSerializer().serializeToString(doc);
}

function buildSequentialModulePageNumberMap(
  moduleQuestions: ParsedModuleQuestion[],
): Map<number, number> {
  const pageNumberMap = new Map<number, number>();

  for (const question of moduleQuestions) {
    if (
      question.pageNumber === null
      || question.pageNumber === undefined
      || question.pageNumber < 1
      || pageNumberMap.has(question.pageNumber)
    ) {
      continue;
    }

    pageNumberMap.set(question.pageNumber, pageNumberMap.size + 1);
  }

  return pageNumberMap;
}

function applySequentialModulePageNumbers(
  selectedQuestions: SelectedQuestion[],
  moduleQuestions: ParsedModuleQuestion[],
): SelectedQuestion[] {
  const pageNumberMap = buildSequentialModulePageNumberMap(moduleQuestions);
  if (pageNumberMap.size === 0) {
    return selectedQuestions;
  }

  return selectedQuestions.map((question) => {
    if (
      question.pageNumber === null
      || question.pageNumber === undefined
      || question.pageNumber < 1
    ) {
      return question;
    }

    return {
      ...question,
      pageNumber: pageNumberMap.get(question.pageNumber) ?? question.pageNumber,
    };
  });
}

function applyQuestionPageNumberOverrides(
  selectedQuestions: SelectedQuestion[],
  overrides: Record<string, number> | undefined,
): { questions: SelectedQuestion[]; overrideCount: number } {
  const normalizedOverrides = new Map<string, number>();
  for (const [questionName, rawPageNumber] of Object.entries(overrides ?? {})) {
    const pageNumber = Number(rawPageNumber);
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
      throw new Error(`Invalid question page number override for ${questionName}`);
    }
    normalizedOverrides.set(normalizeQuestionName(questionName), pageNumber);
  }

  if (normalizedOverrides.size === 0) {
    return { questions: selectedQuestions, overrideCount: 0 };
  }

  let overrideCount = 0;
  const questions = selectedQuestions.map((question) => {
    const pageNumber = normalizedOverrides.get(normalizeQuestionName(question.rawName));
    if (pageNumber === undefined) {
      return question;
    }
    overrideCount += 1;
    return { ...question, pageNumber };
  });

  return { questions, overrideCount };
}

function applySequentialContentPageNumbers(
  contentPages: Array<{
    contentHtml: string;
    contentName: string;
    contentType: string;
    pageNumber: number | null;
  }>,
  moduleQuestions: ParsedModuleQuestion[],
): Array<{
  contentHtml: string;
  contentName: string;
  contentType: string;
  pageNumber: number | null;
}> {
  const pageNumberMap = buildSequentialModulePageNumberMap(moduleQuestions);
  if (pageNumberMap.size === 0) {
    return contentPages;
  }

  return contentPages.map((contentPage) => ({
    ...contentPage,
    pageNumber:
      contentPage.pageNumber === null
        ? null
        : pageNumberMap.get(contentPage.pageNumber) ?? contentPage.pageNumber,
  }));
}

function deriveUrls(worksheetUrl: string): DerivedUrls {
  const parsed = assertAllowedMoodleUrl(worksheetUrl);
  const cmid =
    parsed.searchParams.get("update")
    ?? parsed.searchParams.get("cmid")
    ?? parsed.searchParams.get("id");
  if (!cmid) {
    throw new Error("Worksheet URL must include ?update=<id>, ?cmid=<id>, or view.php?id=<id>");
  }

  return {
    cmid,
    origin: parsed.origin,
    editUrl: `${parsed.origin}/mod/moeworksheets/edit.php?cmid=${cmid}`,
    importUrl: `${parsed.origin}/question/bank/importquestions/import.php?cmid=${cmid}`,
    questionBankUrl: `${parsed.origin}/question/edit.php?cmid=${cmid}`,
    contentListUrl: `${parsed.origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${cmid}`,
    settingsUrl: `${parsed.origin}/course/modedit.php?update=${cmid}&return=1`,
  };
}

function deriveWorksheetCreateUrls(createWorksheetUrl: string): MoodleWorksheetCreateUrls {
  const parsed = assertAllowedMoodleUrl(createWorksheetUrl);
  const add = parsed.searchParams.get("add")?.trim() ?? "";

  if (!parsed.pathname.endsWith("/course/modedit.php") || add !== "moeworksheets") {
    throw new Error(
      "Worksheet create URL must be course/modedit.php?add=moeworksheets...",
    );
  }

  return {
    origin: parsed.origin,
    createUrl: parsed.toString(),
  };
}

function isWorksheetCreateUrl(worksheetUrl: string): boolean {
  try {
    const parsed = assertAllowedMoodleUrl(worksheetUrl);
    return (
      parsed.pathname.endsWith("/course/modedit.php")
      && (parsed.searchParams.get("add")?.trim() ?? "") === "moeworksheets"
    );
  } catch {
    return false;
  }
}

function derivePageCreateUrls(createPageUrl: string): MoodlePageCreateUrls {
  const parsed = assertAllowedMoodleUrl(createPageUrl);
  const add = parsed.searchParams.get("add")?.trim() ?? "";

  if (!parsed.pathname.endsWith("/course/modedit.php") || add !== "page") {
    throw new Error(
      "Page create URL must be course/modedit.php?add=page...",
    );
  }

  return {
    origin: parsed.origin,
    createUrl: parsed.toString(),
  };
}

function deriveLabelCreateUrls(createLabelUrl: string): MoodleLabelCreateUrls {
  const parsed = assertAllowedMoodleUrl(createLabelUrl);
  const add = parsed.searchParams.get("add")?.trim() ?? "";

  if (!parsed.pathname.endsWith("/course/modedit.php") || add !== "label") {
    throw new Error(
      "Label create URL must be course/modedit.php?add=label...",
    );
  }

  return {
    origin: parsed.origin,
    createUrl: parsed.toString(),
  };
}

function isPageCreateUrl(pageUrl: string): boolean {
  try {
    const parsed = assertAllowedMoodleUrl(pageUrl);
    return (
      parsed.pathname.endsWith("/course/modedit.php")
      && (parsed.searchParams.get("add")?.trim() ?? "") === "page"
    );
  } catch {
    return false;
  }
}

function isLabelCreateUrl(labelUrl: string): boolean {
  try {
    const parsed = assertAllowedMoodleUrl(labelUrl);
    return (
      parsed.pathname.endsWith("/course/modedit.php")
      && (parsed.searchParams.get("add")?.trim() ?? "") === "label"
    );
  } catch {
    return false;
  }
}

function derivePageSettingsUrls(pageUrl: string): MoodlePageSettingsUrls {
  const parsed = assertAllowedMoodleUrl(pageUrl);
  const cmid =
    parsed.searchParams.get("update")
    ?? parsed.searchParams.get("cmid")
    ?? parsed.searchParams.get("id");

  if (!cmid) {
    throw new Error("Page URL must include ?update=<id> or ?id=<id>");
  }

  const settingsUrl = parsed.pathname.endsWith("/course/modedit.php")
    ? (() => {
        const normalized = new URL(parsed.toString());
        normalized.searchParams.set("update", cmid);
        normalized.searchParams.set("return", "1");
        return normalized.toString();
      })()
    : `${parsed.origin}/course/modedit.php?update=${cmid}&return=1`;

  return {
    cmid,
    origin: parsed.origin,
    settingsUrl,
  };
}

function deriveLabelSettingsUrls(labelUrl: string): MoodleLabelSettingsUrls {
  const parsed = assertAllowedMoodleUrl(labelUrl);
  const cmid =
    parsed.searchParams.get("update")
    ?? parsed.searchParams.get("cmid")
    ?? parsed.searchParams.get("id");

  if (!cmid) {
    throw new Error("Label URL must include ?update=<id> or ?id=<id>");
  }

  const settingsUrl = parsed.pathname.endsWith("/course/modedit.php")
    ? (() => {
        const normalized = new URL(parsed.toString());
        normalized.searchParams.set("update", cmid);
        normalized.searchParams.set("return", "1");
        return normalized.toString();
      })()
    : `${parsed.origin}/course/modedit.php?update=${cmid}&return=1`;

  return {
    cmid,
    origin: parsed.origin,
    settingsUrl,
  };
}

function isCourseSectionUrl(sectionUrl: string): boolean {
  try {
    const parsed = assertAllowedMoodleUrl(sectionUrl);
    if (
      parsed.pathname.endsWith("/course/view.php")
      && (parsed.searchParams.get("id")?.trim() ?? "")
      && (parsed.searchParams.get("sectionid")?.trim() ?? "")
    ) {
      return true;
    }

    return (
      parsed.pathname.endsWith("/course/format/multitopicmoe/_course_editsection.php")
      && (parsed.searchParams.get("id")?.trim() ?? "") !== ""
    );
  } catch {
    return false;
  }
}

function buildCourseSectionViewUrl(origin: string, courseId: string, sectionId: string): string {
  return `${origin}/course/view.php?id=${courseId}&sectionid=${sectionId}`;
}

function buildCourseSectionEditUrl(origin: string, sectionId: string): string {
  return `${origin}/course/format/multitopicmoe/_course_editsection.php?id=${sectionId}`;
}

function buildMoodleActivityCreateUrl(
  origin: string,
  courseId: string,
  sectionNumber: string,
  activityType:
    | "choice"
    | "forum"
    | "label"
    | "moeworksheets"
    | "page"
    | "stickynotes"
    | "wordcloud",
): string {
  return `${origin}/course/modedit.php?add=${activityType}&type&course=${courseId}&section=${sectionNumber}&return=0`;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  return normalized ? normalized : null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function buildWorksheetDefaultQuestionCategoryName(worksheetName: string): string {
  return `בררת־מחדל של ${worksheetName}`;
}

function buildWorksheetDefaultQuestionCategoryDescription(worksheetName: string): string {
  return `<p>${escapeHtml(`קטגורית בררת־המחדל לשאלות משותפות בהקשר '${worksheetName}'.`)}</p>`;
}

function normalizeWorksheetExaminerInstructionsInput(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): SyncMoodleWorksheetExaminerInstructionsInput | null {
  if (!input) {
    return null;
  }

  const normalized: SyncMoodleWorksheetExaminerInstructionsInput = {
    cluster: normalizeOptionalString(input.cluster),
    description: normalizeOptionalString(input.description),
    imageUrl: normalizeOptionalString(input.imageUrl),
    lessonType: normalizeOptionalString(input.lessonType),
    mishnaReference: normalizeOptionalString(input.mishnaReference),
    numbering: normalizeOptionalString(input.numbering),
    pair: normalizeOptionalString(input.pair),
    unitName: normalizeOptionalString(input.unitName),
    workTitle: normalizeOptionalString(input.workTitle),
  };

  return normalized.cluster
    || normalized.description
    || normalized.imageUrl
    || normalized.lessonType
    || normalized.mishnaReference
    || normalized.numbering
    || normalized.pair
    || normalized.unitName
    || normalized.workTitle
    ? normalized
    : null;
}

function normalizeWorksheetClusterLabel(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  if (!normalized) {
    return null;
  }

  const extracted = normalized.match(
    /מקבץ\s*([^|,)\]]+?)(?=\s*צמד|$|\)|\]|,|\|)/u,
  );
  const clusterValue = (extracted?.[1] ?? normalized.replace(/^מקבץ\s*/u, ""))
    .replace(/\s+/gu, " ")
    .trim();

  return clusterValue ? `מקבץ ${clusterValue}` : null;
}

function normalizeWorksheetPairLabel(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  if (!normalized) {
    return null;
  }

  const extracted = normalized.match(/צמד\s*([^|,)\]]+?)(?=$|\)|\]|,|\|)/u);
  const pairValue = (extracted?.[1] ?? normalized.replace(/^צמד\s*/u, ""))
    .replace(/\s+/gu, " ")
    .trim();

  return pairValue ? `צמד ${pairValue}` : null;
}

function splitWorksheetUnitName(
  value: string | null | undefined,
): { creatorName: string | null; workName: string | null } {
  const normalized = normalizeOptionalString(value);
  if (!normalized) {
    return {
      creatorName: null,
      workName: null,
    };
  }

  const parts = normalized
    .split("/")
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    return {
      workName: parts[0] ?? null,
      creatorName: parts.slice(1).join(" / ") || null,
    };
  }

  return {
    creatorName: null,
    workName: normalized,
  };
}

function normalizeWorksheetLessonTitle(
  lessonTitle: string | null | undefined,
  creatorName: string | null | undefined,
): string | null {
  const normalizedTitle = normalizeOptionalString(lessonTitle);
  if (!normalizedTitle) {
    return null;
  }

  const normalizedCreator = normalizeOptionalString(creatorName);
  if (!normalizedCreator) {
    return normalizedTitle;
  }

  const escapedCreator = normalizedCreator.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const withoutCreatorPrefix = normalizedTitle
    .replace(new RegExp(`^${escapedCreator}\\s*[-–—:]\\s*`, "u"), "")
    .trim();

  return withoutCreatorPrefix || normalizedTitle;
}

function resolveWorksheetLessonBadge(
  lessonNumber: string | null | undefined,
  lessonType: string | null | undefined,
): string {
  const normalizedLessonType = normalizeOptionalString(lessonType);
  if (normalizedLessonType) {
    if (/פתיחה|מבוא/u.test(normalizedLessonType)) {
      return "🌱 פתיחה ומבוא";
    }

    if (/קריאה|עיון/u.test(normalizedLessonType)) {
      return "📖 קריאה ועיון";
    }

    if (/הרחבה|העמקה/u.test(normalizedLessonType)) {
      return "🔍 הרחבה והעמקה";
    }
  }

  const numericLessonNumber = Number.parseInt(normalizeOptionalString(lessonNumber) ?? "", 10);
  if (numericLessonNumber === 1 || numericLessonNumber === 2) {
    return "🌱 פתיחה ומבוא";
  }

  if (numericLessonNumber === 3) {
    return "📖 קריאה ועיון";
  }

  if (numericLessonNumber === 4 || numericLessonNumber === 5) {
    return "🔍 הרחבה והעמקה";
  }

  if (!normalizedLessonType) {
    return "🌱 פתיחה ומבוא";
  }

  return `🌱 ${normalizedLessonType}`;
}

function splitWorksheetLessonBadge(
  badge: string,
): { icon: string; text: string } {
  const normalizedBadge = normalizeOptionalString(badge) ?? "";
  const match = normalizedBadge.match(/^(\S+)\s+(.+)$/u);
  if (!match) {
    return {
      icon: "🌱",
      text: normalizedBadge || "פתיחה ומבוא",
    };
  }

  return {
    icon: match[1] ?? "🌱",
    text: match[2] ?? normalizedBadge,
  };
}

function buildWorksheetLessonSectionLabelHtml(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): string | null {
  const normalized = normalizeWorksheetExaminerInstructionsInput(input);
  if (!normalized?.numbering && !normalized?.lessonType) {
    return null;
  }

  const badge = resolveWorksheetLessonBadge(normalized?.numbering, normalized?.lessonType);
  const { icon, text } = splitWorksheetLessonBadge(badge);

  return [
    `<div style="text-align: right; width: 100%; direction: rtl;">`,
    `<div style="display: inline-flex; align-items: center; padding: 8px 16px; background-color: #ebf3f7; border-radius: 10px; font-family: 'Assistant', sans-serif; color: #385e7a; font-size: 18px; gap: 10px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); line-height: 1.2; text-align: right;">`,
    `<span style="font-size: 1.2em; display: flex; align-items: center; justify-content: center;">${escapeHtml(icon)}</span>`,
    `<span style="font-weight: 500;">${escapeHtml(text)}</span>`,
    `</div>`,
    `</div>`,
  ].join("");
}

function buildWorksheetLessonSectionLabelName(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): string | null {
  const normalized = normalizeWorksheetExaminerInstructionsInput(input);
  if (!normalized?.numbering && !normalized?.lessonType) {
    return null;
  }

  const badge = resolveWorksheetLessonBadge(normalized?.numbering, normalized?.lessonType);
  const { text } = splitWorksheetLessonBadge(badge);
  return text || null;
}

function buildWorksheetInstructionsTemplateContext(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): TemplatePreviewContext | null {
  const normalized = normalizeWorksheetExaminerInstructionsInput(input);
  if (!normalized) {
    return null;
  }

  const numbering = normalized.numbering;
  const cluster = normalizeWorksheetClusterLabel(normalized.cluster);
  const pair = normalizeWorksheetPairLabel(normalized.pair);
  const { creatorName, workName } = splitWorksheetUnitName(normalized.unitName);
  const clusterPairLabel = [cluster, pair].filter(Boolean).join(" | ");
  const lessonTitle = normalizeWorksheetLessonTitle(normalized.workTitle, creatorName);
  const lessonBadge = resolveWorksheetLessonBadge(numbering, normalized.lessonType);

  if (!numbering && !lessonTitle && !clusterPairLabel && !workName) {
    return null;
  }

  const escaped = (value: string | null | undefined): string =>
    value ? escapeHtml(value) : "";
  const numericPage = Number.parseInt(numbering ?? "", 10);

  return {
    meta: {
      unitName: escaped(normalized.unitName),
      cluster: escaped(cluster),
      pair: escaped(pair),
      lessonNumber: escaped(numbering),
      lessonName: escaped(lessonTitle),
      lessonType: escaped(normalized.lessonType),
      mishnaReference: escaped(normalized.mishnaReference),
    },
    page: {
      number: Number.isFinite(numericPage) && numericPage > 0 ? numericPage : 1,
      title: escaped(lessonTitle),
    },
    worksheet: {
      clusterPairLabel: escaped(clusterPairLabel),
      description: escaped(normalized.description ?? lessonBadge),
      imageUrl: escaped(
        normalized.imageUrl
        ?? "https://lomdot.education.gov.il/sulamot/toshba/1d.png",
      ),
      lessonBadge: escaped(lessonBadge),
      lessonTitle: escaped(lessonTitle),
      numbering: escaped(numbering),
      reference: escaped(normalized.mishnaReference),
      workName: escaped(workName),
    },
  };
}

function deriveMoodleModuleTemplateUrls(moduleUrl: string): {
  cmid: string;
  origin: string;
  settingsUrl: string;
} {
  const parsed = assertAllowedMoodleUrl(moduleUrl);
  const cmid =
    parsed.searchParams.get("update")
    ?? parsed.searchParams.get("cmid")
    ?? parsed.searchParams.get("id");
  if (!cmid?.trim()) {
    throw new Error("Moodle module URL must include ?update=<id>, ?cmid=<id>, or ?id=<id>.");
  }

  return {
    cmid: cmid.trim(),
    origin: parsed.origin,
    settingsUrl: `${parsed.origin}/course/modedit.php?update=${cmid.trim()}&return=1`,
  };
}

export function parseMoodleWorksheetBatchTarget(
  createWorksheetUrl: string,
): MoodleWorksheetBatchTarget {
  const urls = deriveWorksheetCreateUrls(createWorksheetUrl);
  const parsed = new URL(urls.createUrl);
  const courseId = parsed.searchParams.get("course")?.trim() ?? "";
  const sectionNumber = parsed.searchParams.get("section")?.trim() ?? "";
  const beforeModuleId = parsed.searchParams.get("beforemod")?.trim() || null;

  if (!/^\d+$/u.test(courseId)) {
    throw new Error("Worksheet create URL must include a numeric course parameter.");
  }
  if (!/^\d+$/u.test(sectionNumber)) {
    throw new Error("Worksheet create URL must include a numeric section parameter.");
  }
  if (beforeModuleId !== null && !/^\d+$/u.test(beforeModuleId)) {
    throw new Error("Worksheet create URL includes an invalid beforemod parameter.");
  }

  return {
    beforeModuleId,
    courseId,
    origin: urls.origin,
    sectionNumber,
  };
}

function buildMoodleBookCreateUrl(
  target: MoodleWorksheetBatchTarget,
  beforeModuleId?: string | null,
): string {
  const resolvedBeforeModuleId = beforeModuleId?.trim() || target.beforeModuleId;
  if (resolvedBeforeModuleId && !/^\d+$/u.test(resolvedBeforeModuleId)) {
    throw new Error("Teacher guide beforeModuleId must be numeric.");
  }

  const url = new URL("/course/modedit.php", target.origin);
  url.searchParams.set("add", "book");
  url.searchParams.set("type", "");
  url.searchParams.set("course", target.courseId);
  url.searchParams.set("section", target.sectionNumber);
  url.searchParams.set("return", "0");
  if (resolvedBeforeModuleId) {
    url.searchParams.set("beforemod", resolvedBeforeModuleId);
  }
  return url.toString();
}

const STUDENTHOOD_ASSIGNMENT_NAME = "תלמידאות" as const;

function buildMoodleStudenthoodAssignmentCreateUrl(
  target: MoodleWorksheetBatchTarget,
): string {
  const url = new URL("/course/modedit.php", target.origin);
  url.searchParams.set("add", "assign");
  url.searchParams.set("type", "");
  url.searchParams.set("course", target.courseId);
  url.searchParams.set("section", target.sectionNumber);
  url.searchParams.set("return", "0");
  if (target.beforeModuleId) {
    url.searchParams.set("beforemod", target.beforeModuleId);
  }
  return url.toString();
}

function buildMoodleCourseSectionNumberUrl(target: MoodleWorksheetBatchTarget): string {
  const url = new URL("/course/view.php", target.origin);
  url.searchParams.set("id", target.courseId);
  url.searchParams.set("section", target.sectionNumber);
  return url.toString();
}

function normalizeStudenthoodAssignmentName(value: string): string {
  return normalizeInlineText(value)
    .replace(/\s+(?:מטלה|assignment)$/iu, "")
    .trim();
}

export function extractMoodleStudenthoodAssignmentFromHtml(input: {
  html: string;
  origin: string;
}): { assignmentCmid: string; assignmentName: typeof STUDENTHOOD_ASSIGNMENT_NAME; assignmentUrl: string } | null {
  const doc = parseHtmlDocument(input.html);
  const links = Array.from(doc.querySelectorAll("a[href*='/mod/assign/view.php']"));
  for (const link of links) {
    if (!isAnchorElement(link)) {
      continue;
    }
    const activityNode = link.closest(
      "li.activity, li.activity-wrapper, [data-activityname], .activity-item",
    );
    const activityCard = activityNode?.querySelector("[data-activityname]");
    const activityName =
      activityNode?.getAttribute("data-activityname")
      ?? activityCard?.getAttribute("data-activityname")
      ?? link.querySelector(".instancename")?.textContent
      ?? link.textContent
      ?? "";
    if (normalizeStudenthoodAssignmentName(activityName) !== STUDENTHOOD_ASSIGNMENT_NAME) {
      continue;
    }
    const assignmentUrl = new URL(link.href, input.origin);
    const assignmentCmid = assignmentUrl.searchParams.get("id")?.trim() ?? "";
    if (!/^\d+$/u.test(assignmentCmid)) {
      continue;
    }
    return {
      assignmentCmid,
      assignmentName: STUDENTHOOD_ASSIGNMENT_NAME,
      assignmentUrl: `${assignmentUrl.origin}/mod/assign/view.php?id=${assignmentCmid}`,
    };
  }
  return null;
}

function extractCreatedMoodleModuleCmid(page: HtmlPage, moduleName: string): string | null {
  const parsed = new URL(page.url);
  if (new RegExp(`/mod/${moduleName}/(?:edit|view)\\.php$`, "u").test(parsed.pathname)) {
    const directId = parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id");
    if (directId && /^\d+$/u.test(directId)) {
      return directId;
    }
  }

  const bodyClassMatch = (page.doc.body?.className ?? "").match(/\bcmid-(\d+)\b/u);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }

  const moduleLink = page.doc.querySelector(`a[href*='/mod/${moduleName}/view.php?id=']`);
  return isAnchorElement(moduleLink)
    ? String(parseNumericQueryParam(moduleLink.href, "id") ?? "") || null
    : null;
}

export function buildMoodleStudenthoodAssignmentFormOverrides(
  workTitle: string,
): Record<string, string> {
  return {
    name: STUDENTHOOD_ASSIGNMENT_NAME,
    "introeditor[text]": `<p dir="rtl">מטלת תלמידאות עבור ${escapeHtml(workTitle)}.</p>`,
    "introeditor[format]": "1",
    markingallocation: "1",
    markingworkflow: "1",
    usemarkingallocation: "1",
  };
}

function findBookSettingsForm(doc: Document): HTMLFormElement | null {
  return Array.from(doc.querySelectorAll("form")).find(
    (form) =>
      isFormElement(form)
      && form.querySelector("input[name='name'], #id_name") !== null
      && form.querySelector("textarea[name='introeditor[text]'], #id_introeditor") !== null,
  ) ?? null;
}

function findBookChapterForm(doc: Document): HTMLFormElement | null {
  return Array.from(doc.querySelectorAll("form")).find(
    (form) =>
      isFormElement(form)
      && form.querySelector("input[name='title'], #id_title") !== null
      && form.querySelector("textarea[name='content_editor[text]']") !== null,
  ) ?? null;
}

function extractBookCmidFromPage(page: HtmlPage): string | null {
  const parsed = new URL(page.url);
  if (/\/mod\/book\/(?:edit|view)\.php$/u.test(parsed.pathname)) {
    const directId = parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id");
    if (directId && /^\d+$/u.test(directId)) {
      return directId;
    }
  }

  const bodyClass = page.doc.body?.className ?? "";
  const bodyClassMatch = bodyClass.match(/\bcmid-(\d+)\b/u);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }

  const bookLink = page.doc.querySelector("a[href*='/mod/book/view.php?id=']");
  if (isAnchorElement(bookLink)) {
    const linkedId = parseNumericQueryParam(bookLink.href, "id");
    if (linkedId) {
      return String(linkedId);
    }
  }
  return null;
}

async function submitMoodleUrlEncodedForm(
  context: APIRequestContext,
  page: HtmlPage,
  form: HTMLFormElement,
  overrides: Record<string, string>,
  label: string,
): Promise<HtmlPage> {
  const extracted = extractFormDefinition(form, page.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(form, extracted.submitButton);
  const fields: Record<string, string> = {
    ...extracted.fields,
    ...overrides,
    [submitButton.name]: submitButton.value || "1",
  };
  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: new URL(page.url).origin,
      referer: page.url,
    },
    data: new URLSearchParams(fields).toString(),
  });
  const submitPage = await readHtmlResponse(response, label);
  const formError = extractMoodleFormError(submitPage.doc);
  if (formError) {
    throw new Error(formError);
  }
  return submitPage;
}

async function ensureMoodleStudenthoodAssignmentActivity(
  context: APIRequestContext,
  target: MoodleWorksheetBatchTarget,
  workTitle: string,
): Promise<Omit<EnsureMoodleStudenthoodAssignmentResult, "target">> {
  const sectionUrl = buildMoodleCourseSectionNumberUrl(target);
  const sectionPage = await getHtmlPage(
    context,
    sectionUrl,
    "Studenthood assignment section check",
  );
  const existing = extractMoodleStudenthoodAssignmentFromHtml({
    html: sectionPage.body,
    origin: target.origin,
  });
  if (existing) {
    return { ...existing, created: false };
  }

  const createUrl = buildMoodleStudenthoodAssignmentCreateUrl(target);
  const createPage = await getHtmlPage(
    context,
    createUrl,
    "Studenthood assignment create page",
  );
  const form = findMoodleModuleSettingsForm(createPage.doc);
  if (!form) {
    throw new Error("Could not locate the Moodle assignment creation form.");
  }

  const submitPage = await submitMoodleUrlEncodedForm(
    context,
    createPage,
    form,
    buildMoodleStudenthoodAssignmentFormOverrides(workTitle),
    "Studenthood assignment create submit",
  );
  const assignmentCmid = extractCreatedMoodleModuleCmid(submitPage, "assign");
  if (!assignmentCmid) {
    throw new Error("Moodle created the assignment, but its activity id could not be determined.");
  }
  return {
    assignmentCmid,
    assignmentName: STUDENTHOOD_ASSIGNMENT_NAME,
    assignmentUrl: `${target.origin}/mod/assign/view.php?id=${assignmentCmid}`,
    created: true,
  };
}

async function createMoodleBookActivity(
  context: APIRequestContext,
  target: MoodleWorksheetBatchTarget,
  workTitle: string,
  beforeModuleId?: string | null,
): Promise<{ bookCmid: string; bookName: string; bookUrl: string }> {
  const bookName = `מדריך למורה - ${workTitle} (ספר)`;
  const createUrl = buildMoodleBookCreateUrl(target, beforeModuleId);
  const createPage = await getHtmlPage(context, createUrl, "Teacher guide book create page");
  const form = findBookSettingsForm(createPage.doc);
  if (!form) {
    throw new Error("Could not locate the Moodle book creation form.");
  }

  const submitPage = await submitMoodleUrlEncodedForm(
    context,
    createPage,
    form,
    {
      name: bookName,
      "introeditor[text]": `<p dir="rtl">מדריך למורה ותשובות עבור דפי העבודה של ${escapeHtml(workTitle)}.</p>`,
      "introeditor[format]": "1",
    },
    "Teacher guide book create submit",
  );
  const bookCmid = extractBookCmidFromPage(submitPage);
  if (!bookCmid) {
    throw new Error("Moodle created the book, but its activity id could not be determined.");
  }
  return {
    bookCmid,
    bookName,
    bookUrl: `${target.origin}/mod/book/view.php?id=${bookCmid}`,
  };
}

async function createMoodleBookChapter(
  context: APIRequestContext,
  origin: string,
  bookCmid: string,
  chapter: { contentHtml: string; title: string },
  chapterIndex: number,
): Promise<void> {
  const editUrl = new URL("/mod/book/edit.php", origin);
  editUrl.searchParams.set("cmid", bookCmid);
  if (chapterIndex > 0) {
    editUrl.searchParams.set("pagenum", String(chapterIndex + 1));
  }
  const editPage = await getHtmlPage(
    context,
    editUrl.toString(),
    `Teacher guide chapter ${chapterIndex + 1} editor`,
  );
  const form = findBookChapterForm(editPage.doc);
  if (!form) {
    throw new Error(`Could not locate the Moodle book chapter form for chapter ${chapterIndex + 1}.`);
  }
  const submitPage = await submitMoodleUrlEncodedForm(
    context,
    editPage,
    form,
    {
      title: chapter.title,
      "content_editor[text]": chapter.contentHtml,
      "content_editor[format]": "1",
      subchapter: "0",
    },
    `Teacher guide chapter ${chapterIndex + 1} submit`,
  );
  if (submitPage.url.includes("/mod/book/edit.php")) {
    throw new Error(`Moodle kept chapter ${chapterIndex + 1} open after submit.`);
  }
}

async function verifyMoodleBookChapters(
  context: APIRequestContext,
  bookUrl: string,
  expectedTitles: string[],
): Promise<void> {
  const viewPage = await getHtmlPage(context, bookUrl, "Teacher guide book verification");
  const actualTitles = Array.from(
    viewPage.doc.querySelectorAll(".book_toc li a[href*='chapterid='], .book_toc li strong"),
  )
    .map((node) => normalizeInlineText(node.getAttribute("title") || node.textContent))
    .map((title) => title.replace(/^\d+\.\s*/u, ""))
    .filter(Boolean);
  if (actualTitles.length === 0) {
    throw new Error("The created teacher guide book did not expose any chapters.");
  }
  const missingTitles = expectedTitles.filter(
    (expected) => !actualTitles.includes(expected.replace(/^\d+\.\s*/u, "")),
  );
  if (missingTitles.length > 0) {
    throw new Error(`Teacher guide book is missing chapters: ${missingTitles.join(", ")}`);
  }
}

function buildWorksheetExaminerInstructionsHtml(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): string | null {
  const normalized = normalizeWorksheetExaminerInstructionsInput(input);
  if (!normalized) {
    return null;
  }

  const numbering = normalized.numbering;
  const workTitle = normalized.workTitle ?? null;
  const lessonType = normalized.lessonType ?? null;
  const cluster = normalizeWorksheetClusterLabel(normalized.cluster);
  const pair = normalizeWorksheetPairLabel(normalized.pair);
  const { creatorName, workName } = splitWorksheetUnitName(normalized.unitName);
  const clusterPairLabel = [cluster, pair].filter(Boolean).join(" | ");
  const lessonTitle = normalizeWorksheetLessonTitle(workTitle, creatorName);
  const lessonBadge = resolveWorksheetLessonBadge(numbering, lessonType);

  if (!numbering && !lessonTitle && !clusterPairLabel && !workName) {
    return null;
  }

  return [
    `<p><img class="img-fluid" src="https://lomdot.education.gov.il/sulamot/tenlamilim/uploads/6533/FILE-20220901-1213HPWR9PYSUJNV.jpg" alt="שירה" width="1200" height="100"></p>`,
    `<div class="banner-container" style="width: 100%; max-width: 900px; height: 320px; background-color: #f4dada; border-radius: 0px 0px 40px 40px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.1); position: relative; display: flex; flex-direction: column;">`,
    `<div class="background-overlay" style="position: absolute; top: 0; right: 0; bottom: 0; left: 0; background-image: url('https://images.unsplash.com/photo-1519791883288-dc8bd696e667?auto=format&fit=crop&q=80&w=1000'); background-size: cover; background-position: left center; opacity: 0.35; z-index: 0; -webkit-mask-image: linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,0) 70%); mask-image: linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,0) 70%); pointer-events: none;"></div>`,
    `<div class="content" style="flex: 1; display: flex; align-items: center; justify-content: flex-start; padding: 0 60px; position: relative; z-index: 1;">`,
    `<div class="lesson-num" style="font-size: 150px; font-weight: bold; color: #a33535; margin-left: 30px; font-family: 'Times New Roman', serif; line-height: 1;">${escapeHtml(numbering ?? "")}</div>`,
    `<div class="text-group" style="display: flex; flex-direction: column; text-align: right;">`,
    clusterPairLabel
      ? `<div class="sub-title" style="font-size: 14pt;"><span style="color: #595959;"><strong>${escapeHtml(clusterPairLabel)}</strong></span></div>`
      : "",
    workName
      ? `<div class="sub-title" style="font-size: 34px; font-weight: 400; color: #a33535; margin-bottom: -5px;">${escapeHtml(workName)}</div>`
      : "",
    lessonTitle
      ? `<div class="main-title" style="font-size: 68px; font-weight: 800; color: #a33535; line-height: 1;">${escapeHtml(lessonTitle)}</div>`
      : "",
    `</div>`,
    `</div>`,
    `<div class="badge" style="position: absolute; bottom: 20px; right: 40px; background-color: #fff; border: 1px solid #ddd; padding: 5px 15px; border-radius: 5px; display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 600; color: #333; box-shadow: 0 2px 5px rgba(0,0,0,0.05); z-index: 2;"><strong>${escapeHtml(lessonBadge)}</strong></div>`,
    `</div>`,
    `<div dir="rtl" style="width: 100%; max-width: 850px; margin: 40px auto; font-family: 'Assistant', sans-serif; text-align: right; overflow: visible; position: relative; padding-top: 30px;">`,
    `<div style="display: block; margin-bottom: -28px; margin-right: 30px; position: relative; z-index: 10;"><div style="width: 56px; height: 56px; background-color: #ffffff; border-radius: 50%; box-shadow: 0 4px 10px rgba(0,0,0,0.12); border: 1px solid #e2e8f0; display: flex; align-items: center; justify-content: center;"><span style="font-size: 26px;" role="img" aria-label="נורה">💡</span></div></div>`,
    `<div style="padding: 2px; border-radius: 20px; background: linear-gradient(to left, #cbd5e1 0%, #f1f5f9 100%);">`,
    `<div style="background-color: #ffffff; padding: 45px 35px 35px 35px; border-radius: 18px; box-sizing: border-box;">`,
    `<h2 style="color: #0f172a; font-size: 24px; font-weight: 800; margin: 0 0 25px 0; border-bottom: 2px solid #f1f5f9; padding-bottom: 10px;">הנחיות לביצוע השיעור</h2>`,
    `<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 30px; margin-bottom: 30px;">`,
    `<div style="font-size: 17px; color: #1e293b; line-height: 1.6;">`,
    `<div style="font-weight: 800; color: #1d4ed8; margin-bottom: 12px; font-size: 19px; display: flex; align-items: center; gap: 8px;"><span aria-hidden="true">📓</span> תיעוד במחברת דיגיטלית</div>`,
    `<ul style="margin: 0; padding-right: 20px; list-style-type: none;">`,
    `<li style="margin-bottom: 12px; position: relative;"><span style="position: absolute; right: -15px; color: #1d4ed8;">•</span><strong>תיעוד:</strong> סכמו משימות ותובנות. הקפידו על כותרת ברורה: שם היצירה + שם השיעור.</li>`,
    `<li style="margin-bottom: 12px; position: relative;"><span style="position: absolute; right: -15px; color: #1d4ed8;">•</span><strong>מרחב אישי:</strong> רק אתם והמורה שותפים לכתיבה ולצפייה בתוצרים.</li>`,
    `<li style="margin-bottom: 12px; position: relative;"><span style="position: absolute; right: -15px; color: #1d4ed8;">•</span><strong>סיכום עצמאי:</strong> סכמו במילים שלכם. ניתן לצטט מהיצירה עצמה בעת הצורך.</li>`,
    `</ul>`,
    `</div>`,
    `<div style="font-size: 17px; color: #1e293b; line-height: 1.6;">`,
    `<div style="font-weight: 800; color: #15803d; margin-bottom: 12px; font-size: 19px; display: flex; align-items: center; gap: 8px;"><span aria-hidden="true">🎯</span> משימות וציונים</div>`,
    `<ul style="margin: 0; padding-right: 20px; list-style-type: none;">`,
    `<li style="margin-bottom: 12px; position: relative;"><span style="position: absolute; right: -15px; color: #15803d;">•</span><strong>סיום שיעור:</strong> ודאו שכל המשימות הושלמו לקבלת משוב מילולי כללי.</li>`,
    `<li style="margin-bottom: 12px; position: relative;"><span style="position: absolute; right: -15px; color: #15803d;">•</span><strong>שיפור תשובות:</strong> ניתן לתקן פעם אחת לאחר השליחה. הניסיון האחרון קובע.</li>`,
    `</ul>`,
    `</div>`,
    `</div>`,
    `<div style="border-top: 1px solid #f1f5f9; padding-top: 20px; font-size: 16px; color: #1e293b; line-height: 1.5; font-weight: bold; display: flex; align-items: flex-start; gap: 10px;"><span style="color: #92400e; font-size: 1.2em;">🔔</span> השיעור עשוי להיחסם לאחר מענה עליו, לכן מומלץ לתעד חלקים חשובים במחברת הדיגיטלית.</div>`,
    `</div>`,
    `</div>`,
    `</div>`,
  ].join("");
}

function buildWorksheetActivityName(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): string | null {
  const parts = buildWorksheetActivityNameParts(input);
  if (!parts) {
    return null;
  }

  const numberedTitle = parts.lessonNumber
    ? `${parts.lessonNumber}. ${parts.lessonName}`
    : parts.lessonName;
  return parts.workName && parts.workName !== parts.lessonName
    ? `${numberedTitle} (${parts.workName})`
    : numberedTitle;
}

function buildWorksheetActivityNameParts(
  input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
): {
  lessonName: string;
  lessonNumber: string;
  workName: string;
} | null {
  const normalized = normalizeWorksheetExaminerInstructionsInput(input);
  if (!normalized) {
    return null;
  }

  const numbering = normalized.numbering;
  const { creatorName, workName } = splitWorksheetUnitName(normalized.unitName);
  const lessonTitle =
    normalizeWorksheetLessonTitle(normalized.workTitle, creatorName)
    ?? normalizeOptionalString(normalized.workTitle);
  const lessonName =
    lessonTitle
    || workName
    || normalizeOptionalString(normalized.unitName);

  if (!lessonName && !numbering) {
    return null;
  }

  return {
    lessonName: lessonName ?? "דף עבודה",
    lessonNumber: numbering ?? "",
    workName: workName ?? "",
  };
}

function resolveOptionalStorageStatePath(rawPath: string): string | null {
  if (!rawPath) {
    return null;
  }

  const resolved = path.resolve(rawPath);
  return existsSync(resolved) ? resolved : null;
}

function resolvePersistedStorageStatePath(): string {
  if (STORAGE_STATE_PATH) {
    return path.resolve(STORAGE_STATE_PATH);
  }

  return resolveOptionalStorageStatePath(DEFAULT_STORAGE_STATE_PATH)
    ?? resolveOptionalStorageStatePath(CWD_STORAGE_STATE_PATH)
    ?? resolveOptionalStorageStatePath(CWD_FALLBACK_STORAGE_STATE_PATH)
    ?? DEFAULT_STORAGE_STATE_PATH;
}

function resolveExistingPersistedStorageStatePath(): string | null {
  return resolveOptionalStorageStatePath(STORAGE_STATE_PATH)
    ?? resolveOptionalStorageStatePath(DEFAULT_STORAGE_STATE_PATH)
    ?? resolveOptionalStorageStatePath(CWD_STORAGE_STATE_PATH)
    ?? resolveOptionalStorageStatePath(CWD_FALLBACK_STORAGE_STATE_PATH);
}

function parseCatValueFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const category = parsed.searchParams.get("category");
    if (category?.trim()) {
      return category.trim();
    }

    const cat = parsed.searchParams.get("cat");
    return cat?.trim() ? cat.trim() : null;
  } catch {
    return null;
  }
}

function parseHtmlDocument(html: string): Document {
  return new JSDOM(html).window.document;
}

function hasTagName(node: unknown, tagName: string): node is { tagName: string } {
  return (
    !!node &&
    typeof node === "object" &&
    "tagName" in node &&
    String((node as { tagName?: unknown }).tagName).toUpperCase() === tagName
  );
}

function isAnchorElement(node: unknown): node is HTMLAnchorElement {
  return hasTagName(node, "A");
}

function isButtonElement(node: unknown): node is HTMLButtonElement {
  return hasTagName(node, "BUTTON");
}

function isFormElement(node: unknown): node is HTMLFormElement {
  return hasTagName(node, "FORM");
}

function isInputElement(node: unknown): node is HTMLInputElement {
  return hasTagName(node, "INPUT");
}

function isSelectElement(node: unknown): node is HTMLSelectElement {
  return hasTagName(node, "SELECT");
}

function isTextAreaElement(node: unknown): node is HTMLTextAreaElement {
  return hasTagName(node, "TEXTAREA");
}

function isLoginResponse(url: string, body: string): boolean {
  return (
    url.includes("lgn.edu.gov.il/nidp/") ||
    body.includes("id=\"userName\"") ||
    body.includes("id='userName'") ||
    body.includes("idCardForm")
  );
}

function resolveConfiguredDynamicValue(
  snapshot: MoodleWorksheetTemplateSnapshot | null,
  key: string,
  fallbackValue: string | null,
  variables: Record<string, string | null | undefined> = {},
): string | null {
  const configuration = snapshot?.dynamicValues.find((value) => value.key === key);
  if (!configuration || configuration.enabled === false) {
    return configuration?.enabled === false ? null : fallbackValue;
  }
  if (fallbackValue === null) {
    return null;
  }
  let resolved = configuration.valueTemplate.replaceAll(configuration.token, fallbackValue);
  for (const [token, value] of Object.entries(variables)) {
    resolved = resolved.replaceAll(token, value ?? "");
  }
  return resolved;
}

function normalizeResolvedWorksheetName(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const normalized = value
    .replace(/\s*\(\s*\)\s*/gu, " ")
    .replace(/^\s*\.\s*/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  return normalized || null;
}

function isConfiguredDynamicCollectionEnabled(
  snapshot: MoodleWorksheetTemplateSnapshot | null,
  key: string,
): boolean {
  return snapshot?.dynamicValues.find((value) => value.key === key)?.enabled !== false;
}

function collectMoodleTemplateFixedOverrides(
  snapshot: MoodleWorksheetTemplateSnapshot | null,
): Record<string, string> {
  if (!snapshot) {
    return {};
  }
  return Object.fromEntries(
    snapshot.sections
      .flatMap((section) => section.fields)
      .filter(
        (field) =>
          !field.dynamicValue
          && field.kind !== "password"
          && typeof field.overrideValue === "string",
      )
      .map((field) => [field.name, field.overrideValue as string]),
  );
}

function isMoodleCloudErrorResponse(body: string): boolean {
  return (
    /<title>\s*שגיאה 404\s*<\/title>/iu.test(body)
    && (
      body.includes("apps.education.gov.il/MtbNet/Pages/SimpleStyle.css")
      || body.includes("אין באפשרותנו להציג עבורך את הדף המבוקש")
    )
  );
}

function isAuthenticatedMoodleHtml(url: string, body: string, expectedOrigin: string): boolean {
  let responseOrigin = "";
  try {
    responseOrigin = new URL(url).origin;
  } catch {
    return false;
  }

  return (
    responseOrigin === expectedOrigin
    && !isLoginResponse(url, body)
    && !isMoodleCloudErrorResponse(body)
    && (
      /<body[^>]+id=["']page-/iu.test(body)
      || /id=["']page-wrapper["']/iu.test(body)
    )
    && (
      /name=["']sesskey["']/iu.test(body)
      || /[?&]sesskey=/iu.test(body)
    )
  );
}

function isGeneralSsoErrorUrl(url: string): boolean {
  return url.includes("lgn.edu.gov.il/nidp/edu/index.html?page=GeneralError");
}

function resolveAutomatedMoodleCredentials(
  credentials?: MoodleCredentials,
  allowConfiguredFallback = true,
): MoodleCredentials | null {
  const username = credentials?.username.trim() ?? "";
  const password = credentials?.password ?? "";
  if (username && password) {
    return { password, username };
  }

  if (allowConfiguredFallback && MOODLE_USERNAME && MOODLE_PASSWORD) {
    return { password: MOODLE_PASSWORD, username: MOODLE_USERNAME };
  }

  return null;
}

function assertAuthenticatedResponse(url: string, body: string): void {
  if (isMoodleCloudErrorResponse(body)) {
    throw new Error(
      "Moodle is not reachable from this server egress. Configure MOODLE_PROXY_SERVER with an allowed network route.",
    );
  }
  if (!isLoginResponse(url, body)) {
    return;
  }

  throw new Error(
    "HTTP-only Moodle sync needs an authenticated session. Configure MOODLE_STORAGE_STATE_PATH or MOODLE_COOKIE_HEADER, or set MOODLE_USERNAME / MOODLE_PASSWORD for automatic session refresh.",
  );
}

async function readHtmlResponse(
  response: APIResponse,
  label: string,
  fileName?: string,
): Promise<HtmlPage> {
  const body = await response.text();
  const url = response.url();
  assertAuthenticatedResponse(url, body);

  if (!response.ok()) {
    throw new Error(`${label} failed (HTTP ${response.status()})`);
  }

  if (fileName) {
    writeHtmlArtifact(fileName, body);
  }

  return {
    body,
    url,
    response,
    doc: parseHtmlDocument(body),
  };
}

async function getHtmlPage(
  context: APIRequestContext,
  url: string,
  label: string,
  fileName?: string,
): Promise<HtmlPage> {
  const response = await context.get(url, { failOnStatusCode: false });
  return readHtmlResponse(response, label, fileName);
}

async function postMoodleAjaxRequest<T>(
  context: APIRequestContext,
  origin: string,
  sesskey: string,
  info: string,
  methodName: string,
  args: Record<string, string>,
): Promise<T> {
  const response = await context.post(
    `${origin}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(info)}`,
    {
      failOnStatusCode: false,
      headers: {
        "content-type": "application/json; charset=UTF-8",
        origin,
      },
      data: JSON.stringify([
        {
          index: 0,
          methodname: methodName,
          args,
        },
      ]),
    },
  );
  const body = await response.text();
  const url = response.url();
  assertAuthenticatedResponse(url, body);

  if (!response.ok()) {
    throw new Error(`Moodle ajax '${info}' failed (HTTP ${response.status()})`);
  }

  let parsed: MoodleAjaxEnvelope<T>[];
  try {
    parsed = JSON.parse(body) as MoodleAjaxEnvelope<T>[];
  } catch (error) {
    throw new Error(
      `Moodle ajax '${info}' returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const first = parsed[0];
  if (!first) {
    throw new Error(`Moodle ajax '${info}' returned an empty response.`);
  }

  if (first.error) {
    const message =
      first.exception?.message?.trim()
      || first.message?.trim()
      || `Moodle ajax '${info}' returned an error.`;
    throw new Error(message);
  }

  return first.data;
}

function extractCourseEditModeContext(doc: Document, html: string): string {
  const contextInput = doc.querySelector("form.editmode-switch-form input[name='context']");
  const inputValue = isInputElement(contextInput) ? contextInput.value?.trim() ?? "" : "";
  if (inputValue) {
    return inputValue;
  }

  const match = html.match(/"contextid":(\d+)/);
  if (match?.[1]) {
    return match[1];
  }

  throw new Error("Could not extract Moodle course edit-mode context.");
}

async function getCourseEditModePage(
  context: APIRequestContext,
  origin: string,
  courseId: string,
  sectionId?: string,
  fileName?: string,
): Promise<HtmlPage> {
  const courseViewUrl = sectionId
    ? buildCourseSectionViewUrl(origin, courseId, sectionId)
    : `${origin}/course/view.php?id=${courseId}`;
  const initialPage = await getHtmlPage(
    context,
    courseViewUrl,
    "Course page before enabling edit mode",
  );
  const sesskey = extractSesskey(initialPage.doc, initialPage.body);
  const editModeContext = extractCourseEditModeContext(initialPage.doc, initialPage.body);

  const enableResponse = await context.post(`${origin}/editmode.php`, {
    failOnStatusCode: false,
    form: {
      setmode: "1",
      sesskey,
      pageurl: courseViewUrl,
      context: editModeContext,
    },
  });
  await readHtmlResponse(enableResponse, "Enable course edit mode");

  return getHtmlPage(
    context,
    courseViewUrl,
    "Course page with edit mode enabled",
    fileName,
  );
}

function extractCourseSections(doc: Document): CourseSectionSummary[] {
  const sections = Array.from(doc.querySelectorAll("li.section[data-id][data-sectionid]"))
    .map((sectionNode) => {
      const sectionId = sectionNode.getAttribute("data-id")?.trim() ?? "";
      const sectionNumber = sectionNode.getAttribute("data-sectionid")?.trim() ?? "";
      if (!sectionId || !sectionNumber) {
        return null;
      }

      return {
        sectionId,
        sectionNumber,
        title: normalizeInlineText(sectionNode.querySelector(".sectionname")?.textContent),
        isPageSection: sectionNode.classList.contains("section-page"),
        isTopicSection: sectionNode.classList.contains("section-topic"),
      };
    })
    .filter((section): section is NonNullable<typeof section> => section !== null);

  return sections;
}

function findCourseSectionById(
  sections: CourseSectionSummary[],
  sectionId: string,
): CourseSectionSummary | null {
  return sections.find((section) => section.sectionId === sectionId) ?? null;
}

function extractCourseSectionCreateUrl(
  doc: Document,
  pageUrl: string,
  parentSectionId: string,
): string | null {
  const matchingLinks = Array.from(
    doc.querySelectorAll("a[href*='_course_changenumsections.php'][href*='insertparentid=']"),
  )
    .filter(isAnchorElement)
    .map((anchor) => new URL(anchor.href, pageUrl))
    .filter((url) => (url.searchParams.get("insertparentid")?.trim() ?? "") === parentSectionId)
    .sort((left, right) => {
      const leftLevel = Number.parseInt(left.searchParams.get("insertlevel") ?? "0", 10);
      const rightLevel = Number.parseInt(right.searchParams.get("insertlevel") ?? "0", 10);
      return rightLevel - leftLevel;
    });

  return matchingLinks[0]?.toString() ?? null;
}

function findMoodleCourseSectionForm(doc: Document): HTMLFormElement | null {
  return Array.from(doc.querySelectorAll("form"))
    .find((formNode) => {
      if (!isFormElement(formNode)) {
        return false;
      }

      return Boolean(
        formNode.querySelector("input[name='_qf__editsection_form']")
        && formNode.querySelector("input[name='name']")
        && formNode.querySelector("input[name='course']")
      );
    }) ?? null;
}

function extractCourseIdFromSectionForm(doc: Document, html: string): string {
  const courseInput = doc.querySelector("form input[name='course']");
  const courseId = isInputElement(courseInput) ? courseInput.value?.trim() ?? "" : "";
  if (courseId) {
    return courseId;
  }

  const match = html.match(/"courseId":(\d+)/);
  if (match?.[1]) {
    return match[1];
  }

  throw new Error("Could not extract course id from section form.");
}

async function resolveCourseSectionUrls(
  context: APIRequestContext,
  sectionUrl: string,
): Promise<MoodleCourseSectionUrls> {
  const parsed = new URL(sectionUrl);

  if (parsed.pathname.endsWith("/course/view.php")) {
    const courseId = parsed.searchParams.get("id")?.trim() ?? "";
    const sectionId = parsed.searchParams.get("sectionid")?.trim() ?? "";
    if (!courseId || !sectionId) {
      throw new Error("Course section URL must include ?id=<courseId>&sectionid=<sectionId>.");
    }

    return {
      origin: parsed.origin,
      courseId,
      sectionId,
      viewUrl: buildCourseSectionViewUrl(parsed.origin, courseId, sectionId),
      editUrl: buildCourseSectionEditUrl(parsed.origin, sectionId),
    };
  }

  if (parsed.pathname.endsWith("/course/format/multitopicmoe/_course_editsection.php")) {
    const sectionId = parsed.searchParams.get("id")?.trim() ?? "";
    if (!sectionId) {
      throw new Error("Course edit-section URL must include ?id=<sectionId>.");
    }

    const editPage = await getHtmlPage(
      context,
      buildCourseSectionEditUrl(parsed.origin, sectionId),
      "Course section settings page",
      "moodle-topic-parent-edit-section.html",
    );
    const courseId = extractCourseIdFromSectionForm(editPage.doc, editPage.body);

    return {
      origin: parsed.origin,
      courseId,
      sectionId,
      viewUrl: buildCourseSectionViewUrl(parsed.origin, courseId, sectionId),
      editUrl: buildCourseSectionEditUrl(parsed.origin, sectionId),
    };
  }

  throw new Error(
    "Cluster URL must be course/view.php?id=...&sectionid=... or course/format/multitopicmoe/_course_editsection.php?id=...",
  );
}

function extractMoodleCourseSectionNameValue(doc: Document): string | null {
  const nameInput = doc.querySelector("input[name='name']");
  if (!isInputElement(nameInput)) {
    return null;
  }

  return normalizeOptionalString(nameInput.value);
}

function extractMoodleCourseSectionSummaryValue(doc: Document): string | null {
  const summaryInput = doc.querySelector("textarea[name='summary_editor[text]']");
  if (!isTextAreaElement(summaryInput)) {
    return null;
  }

  return normalizeOptionalString(summaryInput.value);
}

function getInputValue(node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string {
  if (isTextAreaElement(node)) {
    return node.value ?? node.textContent ?? "";
  }

  if (isSelectElement(node)) {
    if ((node.value ?? "").trim()) {
      return node.value;
    }

    const selected = Array.from(node.selectedOptions)
      .map((option) => option.value)
      .find((value) => value !== undefined);
    return selected ?? "";
  }

  return node.value ?? "";
}

function extractFormDefinition(form: HTMLFormElement, pageUrl: string): ExtractedForm {
  const fields: Record<string, string> = {};
  let fileFieldName: string | null = null;
  let submitButton: ExtractedForm["submitButton"] = null;
  const presentFieldNames = new Set<string>();
  const toggleFieldNames = new Set<string>();

  const elements = Array.from(form.elements);
  for (const element of elements) {
    if (
      !(
        isInputElement(element) ||
        isTextAreaElement(element) ||
        isSelectElement(element) ||
        isButtonElement(element)
      )
    ) {
      continue;
    }

    const name = element.getAttribute("name")?.trim() ?? "";
    if (!name || element.hasAttribute("disabled")) {
      continue;
    }

    presentFieldNames.add(name);

    if (isInputElement(element)) {
      const type = (element.getAttribute("type") ?? "text").toLowerCase();
      if (type === "file") {
        fileFieldName = fileFieldName ?? name;
        continue;
      }

      if (type === "checkbox" || type === "radio") {
        toggleFieldNames.add(name);
      }

      if ((type === "checkbox" || type === "radio") && !element.checked) {
        continue;
      }

      if (type === "submit" || type === "button" || type === "image" || type === "reset") {
        if (!submitButton) {
          submitButton = {
            name,
            value: element.value || "1",
          };
        }
        continue;
      }
    }

    if (isButtonElement(element)) {
      const type = (element.getAttribute("type") ?? "submit").toLowerCase();
      if (type === "submit") {
        if (!submitButton) {
          submitButton = {
            name,
            value: element.getAttribute("value") ?? element.textContent?.trim() ?? "1",
          };
        }
        continue;
      }
    }

    if (isSelectElement(element) && element.multiple) {
      const selectedValues = Array.from(element.selectedOptions)
        .map((option) => option.value)
        .filter((value) => value !== undefined && value !== "");
      if (selectedValues.length === 0) {
        continue;
      }

      fields[name] = selectedValues[0] ?? "";
      continue;
    }

    fields[name] = getInputValue(
      element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    );
  }

  return {
    actionUrl: new URL(form.getAttribute("action") || pageUrl, pageUrl).toString(),
    fields,
    fileFieldName,
    presentFieldNames: Array.from(presentFieldNames),
    submitButton,
    toggleFieldNames: Array.from(toggleFieldNames),
  };
}

function findImportMainForm(doc: Document): HTMLFormElement | null {
  const forms = Array.from(doc.querySelectorAll("form"));

  return (
    forms.find((form) => form.querySelector("#id_format_xml")) ??
    forms.find((form) => form.querySelector("input[name='newfilechoose']")) ??
    forms.find(
      (form) =>
        form.querySelector("input[name='submitbutton'], button[type='submit']") !== null,
    ) ??
    null
  );
}

function findFilePickerUploadForm(doc: Document): HTMLFormElement | null {
  const fileInputs = Array.from(doc.querySelectorAll("input[type='file']"));
  for (const fileInput of fileInputs) {
    if (!isInputElement(fileInput)) {
      continue;
    }

    const name = (fileInput.getAttribute("name") ?? "").trim().toLowerCase();
    const form = fileInput.closest("form");
    if (!isFormElement(form)) {
      continue;
    }

    if (name.includes("repo_upload_file") || name.includes("upload")) {
      return form;
    }

    if (form.classList.contains("fp-upload-form")) {
      return form;
    }
  }

  const uploadRoot = doc.querySelector(".fp-upload-form");
  const form = uploadRoot?.closest("form");
  return isFormElement(form) ? form : null;
}

function findDirectImportFileInput(form: HTMLFormElement): HTMLInputElement | null {
  const fileInputs = Array.from(form.querySelectorAll("input[type='file']"));
  for (const fileInput of fileInputs) {
    if (!isInputElement(fileInput)) {
      continue;
    }

    const name = (fileInput.getAttribute("name") ?? "").trim().toLowerCase();
    if (!name.includes("repo_upload_file")) {
      return fileInput;
    }
  }

  return null;
}

function ensureXmlFormatSelected(form: HTMLFormElement, fields: Record<string, string>): void {
  const xmlRadio =
    form.querySelector("#id_format_xml") ??
    form.querySelector("input[name='format'][value='xml']") ??
    form.querySelector("input[value='xml']");

  if (isInputElement(xmlRadio)) {
    fields[xmlRadio.name] = xmlRadio.value || "xml";
    return;
  }

  if (!("format" in fields)) {
    fields.format = "xml";
  }
}

function appendSubmitButton(
  fields: Record<string, string>,
  submitButton: ExtractedForm["submitButton"],
): void {
  if (!submitButton?.name) {
    return;
  }

  fields[submitButton.name] = submitButton.value || "1";
}

function findMatchingJsonObjectEnd(source: string, startIndex: number): number {
  let depth = 0;
  let inString = false;
  let escaping = false;

  for (let index = startIndex; index < source.length; index += 1) {
    const character = source[index];

    if (inString) {
      if (escaping) {
        escaping = false;
        continue;
      }

      if (character === "\\") {
        escaping = true;
        continue;
      }

      if (character === "\"") {
        inString = false;
      }
      continue;
    }

    if (character === "\"") {
      inString = true;
      continue;
    }

    if (character === "{") {
      depth += 1;
      continue;
    }

    if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function extractFilePickerConfigs(html: string): Array<Record<string, unknown>> {
  const marker = "M.form_filepicker.init(Y, ";
  const configs: Array<Record<string, unknown>> = [];
  let searchIndex = 0;

  while (searchIndex < html.length) {
    const markerIndex = html.indexOf(marker, searchIndex);
    if (markerIndex < 0) {
      break;
    }

    const braceStart = html.indexOf("{", markerIndex + marker.length);
    if (braceStart < 0) {
      break;
    }

    const braceEnd = findMatchingJsonObjectEnd(html, braceStart);
    if (braceEnd < 0) {
      break;
    }

    try {
      const parsed = JSON.parse(html.slice(braceStart, braceEnd + 1)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        configs.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed init payloads and keep scanning.
    }

    searchIndex = braceEnd + 1;
  }

  return configs;
}

function normalizeFilePickerConfig(
  rawConfig: Record<string, unknown>,
): MoodleFilePickerConfig | null {
  const itemId = String(rawConfig.itemid ?? "").trim();
  const clientId = String(rawConfig.client_id ?? "").trim();
  const env = String(rawConfig.env ?? "filepicker").trim() || "filepicker";
  const maxBytes = String(rawConfig.maxbytes ?? "").trim();
  const areaMaxBytes = String(rawConfig.areamaxbytes ?? "-1").trim() || "-1";
  const author = String(rawConfig.author ?? "").trim();
  const defaultLicense =
    String(rawConfig.defaultlicense ?? "allrightsreserved").trim() || "allrightsreserved";
  const contextValue =
    rawConfig.context && typeof rawConfig.context === "object" && !Array.isArray(rawConfig.context)
      ? (rawConfig.context as Record<string, unknown>)
      : null;
  const contextId = String(contextValue?.id ?? "").trim();
  const repositoriesValue =
    rawConfig.repositories &&
    typeof rawConfig.repositories === "object" &&
    !Array.isArray(rawConfig.repositories)
      ? (rawConfig.repositories as Record<string, unknown>)
      : null;
  const uploadRepositoryId = Object.entries(repositoriesValue ?? {}).find(([, repository]) => {
    if (!repository || typeof repository !== "object" || Array.isArray(repository)) {
      return false;
    }

    return String((repository as Record<string, unknown>).type ?? "").trim() === "upload";
  })?.[0];

  if (
    !itemId ||
    !clientId ||
    !contextId ||
    !maxBytes ||
    !uploadRepositoryId
  ) {
    return null;
  }

  return {
    itemId,
    clientId,
    env,
    maxBytes,
    areaMaxBytes,
    contextId,
    author,
    defaultLicense,
    uploadRepositoryId,
  };
}

function extractImportFilePickerConfig(
  html: string,
  fieldName: string,
): MoodleFilePickerConfig | null {
  const expectedElementId = `id_${fieldName}`;
  const expectedButtonName = `${fieldName}choose`;
  const configs = extractFilePickerConfigs(html);

  for (const config of configs) {
    const elementId = String(config.elementid ?? "").trim();
    const buttonName = String(config.buttonname ?? "").trim();
    if (elementId !== expectedElementId && buttonName !== expectedButtonName) {
      continue;
    }

    const normalized = normalizeFilePickerConfig(config);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

function buildMultipartRequestBody(
  parts: Array<
    | { name: string; value: string }
    | {
        contentType: string;
        fileName: string;
        name: string;
        value: Buffer;
      }
  >,
  boundary: string,
): Buffer {
  const buffers: Buffer[] = [];

  for (const part of parts) {
    buffers.push(Buffer.from(`--${boundary}\r\n`, "utf8"));

    if ("fileName" in part) {
      buffers.push(
        Buffer.from(
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.fileName}"\r\n`,
          "utf8",
        ),
      );
      buffers.push(Buffer.from(`Content-Type: ${part.contentType}\r\n\r\n`, "utf8"));
      buffers.push(part.value);
      buffers.push(Buffer.from("\r\n", "utf8"));
      continue;
    }

    buffers.push(
      Buffer.from(
        `Content-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`,
        "utf8",
      ),
    );
  }

  buffers.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return Buffer.concat(buffers);
}

function extractSesskey(doc: Document, html: string): string {
  const input = doc.querySelector("input[name='sesskey']");
  const value = input?.getAttribute("value")?.trim() ?? "";
  if (value) {
    return value;
  }

  const inlineMatch = html.match(/[?&]sesskey=([a-zA-Z0-9]+)/);
  if (inlineMatch?.[1]) {
    return inlineMatch[1];
  }

  throw new Error("sesskey input not found on page");
}

function decodeMoodleJsString(value: string): string {
  return value.replaceAll("\\/", "/");
}

function extractWorksheetRestConfig(
  doc: Document,
  html: string,
  pageUrl: string,
): WorksheetRestConfig {
  const courseIdInput = doc.querySelector("#courseid");
  const courseIdFromInput = isInputElement(courseIdInput)
    ? courseIdInput.value?.trim() ?? ""
    : "";
  const courseIdMatch = html.match(/"courseid":"(\d+)"/);
  const moeworksheetsIdMatch = html.match(/"moeworksheetsid":"(\d+)"/);
  const ajaxUrlMatch = html.match(/"ajaxurl":"([^"]+)"/);

  const courseId = courseIdFromInput || courseIdMatch?.[1] || "";
  const moeworksheetsId = moeworksheetsIdMatch?.[1] ?? "";
  const ajaxUrlRaw = ajaxUrlMatch?.[1] ?? "";

  if (!courseId || !moeworksheetsId || !ajaxUrlRaw) {
    throw new Error("Could not extract Moodle worksheet REST config from edit page");
  }

  return {
    courseId,
    moeworksheetsId,
    ajaxUrl: new URL(decodeMoodleJsString(ajaxUrlRaw), pageUrl).toString(),
  };
}

function parseNumericQueryParam(url: string, paramName: string): number | null {
  try {
    const parsed = new URL(url);
    const rawValue = parsed.searchParams.get(paramName);
    const numericValue = Number(rawValue);
    return Number.isInteger(numericValue) ? numericValue : null;
  } catch {
    return null;
  }
}

function parseNumericSuffix(value: string | null | undefined, prefix: string): number | null {
  const normalized = String(value ?? "").trim();
  if (!normalized.startsWith(prefix)) {
    return null;
  }

  const numericValue = Number(normalized.slice(prefix.length));
  return Number.isInteger(numericValue) ? numericValue : null;
}

function findWorksheetPageLabel(slotNode: Element): string {
  let sibling: Element | null = slotNode.previousElementSibling;
  while (sibling) {
    const isPageMarker =
      sibling.classList.contains("page") || sibling.classList.contains("pagenumber");
    if (isPageMarker) {
      const pageLabel = normalizeInlineText(
        sibling.querySelector("h4, .page-title, .pagenumber")?.textContent,
      );
      if (pageLabel) {
        return pageLabel;
      }
    }

    sibling = sibling.previousElementSibling;
  }

  return normalizeInlineText(
    slotNode
      .closest("li.section")
      ?.querySelector(".sectionname, h3, .section-title")
      ?.textContent,
  );
}

function extractWorksheetQuestions(doc: Document, pageUrl: string): MoodleWorksheetQuestion[] {
  return Array.from(doc.querySelectorAll(".slot")).map((slotNode, index) => {
    const slotLabel = normalizeInlineText(slotNode.querySelector(".slotnumber")?.textContent);
    const pageLabel = findWorksheetPageLabel(slotNode);
    const questionName = normalizeInlineText(slotNode.querySelector(".questionname")?.textContent);
    const questionText = normalizeInlineText(slotNode.querySelector(".questiontext")?.textContent);
    const questionLinkNode = slotNode.querySelector(".activityinstance a[href]");
    const questionLink = isAnchorElement(questionLinkNode) ? questionLinkNode : null;
    const removeLinkNode = slotNode.querySelector("a[href*='remove='][href*='sesskey=']");
    const removeLink = isAnchorElement(removeLinkNode) ? removeLinkNode : null;
    const slotClass = Array.from(slotNode.classList).find((className) =>
      className.startsWith("qtype_"),
    );

    return {
      order: index + 1,
      slotLabel,
      slotId: parseNumericSuffix(slotNode.id, "slot-"),
      pageLabel,
      questionType: slotClass ?? null,
      questionId: questionLink ? parseNumericQueryParam(questionLink.href, "id") : null,
      questionName,
      questionText,
      removeIndex: removeLink
        ? parseNumericQueryParam(new URL(removeLink.href, pageUrl).toString(), "remove")
        : null,
    };
  });
}

function extractWorksheetQuestionCategory(doc: Document, pageUrl: string): string {
  const categoryInput = doc.querySelector(".addnewquestion input[name='category']");
  if (isInputElement(categoryInput)) {
    const category = categoryInput.value?.trim() ?? "";
    if (category) {
      return category;
    }
  }

  const addQuestionLink = doc.querySelector("a.addquestion[href*='category=']");
  if (isAnchorElement(addQuestionLink)) {
    const category =
      new URL(addQuestionLink.href, pageUrl).searchParams.get("category")?.trim() ?? "";
    if (category) {
      return category;
    }
  }

  throw new Error("Could not extract worksheet question category from edit page");
}

function extractQuestionBankCategoryValue(doc: Document, pageUrl: string): string | null {
  const catInput = doc.querySelector("input[name='cat']");
  if (isInputElement(catInput)) {
    const category = catInput.value?.trim() ?? "";
    if (category) {
      return category;
    }
  }

  const questionBankLink = doc.querySelector("a[href*='/question/edit.php'][href*='cat=']");
  if (isAnchorElement(questionBankLink)) {
    const category =
      new URL(questionBankLink.href, pageUrl).searchParams.get("cat")?.trim() ?? "";
    if (category) {
      return category;
    }
  }

  const filterNode = doc.querySelector("[data-filtercondition*='\\\"cat\\\"']");
  const rawFilterCondition = filterNode?.getAttribute("data-filtercondition")?.trim() ?? "";
  if (rawFilterCondition) {
    try {
      const parsed = JSON.parse(rawFilterCondition) as { cat?: string };
      const category = parsed.cat?.trim() ?? "";
      if (category) {
        return category;
      }
    } catch {
      // Ignore malformed filter config and continue with other extraction strategies.
    }
  }

  return null;
}

function extractWorksheetQuestionCategoryMetadata(
  doc: Document,
  categoryId: string,
): WorksheetQuestionCategoryMetadata {
  const categoryNode = doc.querySelector(`#category-${categoryId}`);
  if (!categoryNode) {
    throw new Error(`Could not locate question category node ${categoryId} on category management page.`);
  }

  const contextId = categoryNode.getAttribute("data-contextid")?.trim() ?? "";
  const categoryName = categoryNode.getAttribute("data-categoryname")?.trim() ?? "";
  const parentId = categoryNode.getAttribute("data-parent")?.trim() ?? "";
  const sortOrder = categoryNode.getAttribute("data-sortorder")?.trim() ?? "";
  const editLink = categoryNode.querySelector(
    "a[data-action='addeditcategory'][data-actiontype='edit']",
  );
  const questionCount =
    editLink?.getAttribute("data-questioncount")?.trim()
    ?? editLink?.getAttribute("data-count")?.trim()
    ?? "0";
  const courseId = editLink?.getAttribute("data-courseid")?.trim() ?? "0";

  if (!contextId || !parentId || !sortOrder) {
    throw new Error(`Question category ${categoryId} is missing required metadata.`);
  }

  return {
    categoryId,
    categoryName,
    contextId,
    courseId,
    parentId,
    questionCount,
    sortOrder,
  };
}

function extractContentPageSummaries(doc: Document, pageUrl: string): ContentPageSummary[] {
  return Array.from(
    doc.querySelectorAll(".content a[href*='action=delete'][href*='id=']"),
  ).map((deleteLinkNode, index) => {
    const deleteLink = isAnchorElement(deleteLinkNode) ? deleteLinkNode : null;
    if (!deleteLink) {
      throw new Error("Content delete link is not an anchor element");
    }

    const contentNode = deleteLink.closest(".content");
    const editLinkNode = contentNode?.querySelector("a[href*='editcontent.php'][href*='id=']");
    const editLink = isAnchorElement(editLinkNode) ? editLinkNode : null;
    const deleteUrl = new URL(deleteLink.href, pageUrl).toString();
    const contentId =
      parseNumericQueryParam(deleteUrl, "id") ??
      (editLink ? parseNumericQueryParam(new URL(editLink.href, pageUrl).toString(), "id") : null);

    if (!contentId) {
      throw new Error("Could not extract content page id from content list");
    }

    return {
      order: index + 1,
      contentId,
      contentName: normalizeInlineText(contentNode?.querySelector(".contentname")?.textContent),
      editUrl: editLink ? new URL(editLink.href, pageUrl).toString() : "",
      deleteUrl,
    };
  });
}

function extractContentPageCreateUrl(doc: Document, pageUrl: string): string {
  const addLink = doc.querySelector("a[href*='editcontent.php'][href*='action=edit']");
  if (!isAnchorElement(addLink)) {
    throw new Error("Add content link not found on content list page");
  }

  return new URL(addLink.href, pageUrl).toString();
}

function normalizeWorksheetPageNumber(value: number | undefined): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  const normalized = Number(value);
  if (!Number.isInteger(normalized) || normalized <= 0) {
    throw new Error("pageNumber must be a positive integer");
  }

  return normalized;
}

function buildContentConnectionUrl(urls: DerivedUrls, pageNumber: number): string {
  return `${urls.origin}/mod/moeworksheets/connect.php?cmid=${urls.cmid}&page=${pageNumber}`;
}

function findContentConnectForm(doc: Document): HTMLFormElement | null {
  const forms = Array.from(doc.querySelectorAll("form"));
  for (const form of forms) {
    if (!isFormElement(form)) {
      continue;
    }

    const marker = form.querySelector(
      "input[name='_qf__mod_moeworksheets_form_connectcontent']",
    );
    const select = form.querySelector("select[name='contents']");
    if (marker && isSelectElement(select)) {
      return form;
    }
  }

  return null;
}

function extractSelectedWorksheetContentId(doc: Document): number | null {
  const select = doc.querySelector("select[name='contents']");
  if (!isSelectElement(select)) {
    return null;
  }

  const value = Number(select.value || "0");
  return Number.isInteger(value) && value > 0 ? value : null;
}

function findContentEditForm(doc: Document): HTMLFormElement | null {
  const directMatch = doc.querySelector("form[action*='editcontent.php']");
  if (isFormElement(directMatch)) {
    return directMatch;
  }

  const fallback = Array.from(doc.querySelectorAll("form")).find(
    (form) => form.querySelector("input[name='additionalcontentname']") !== null,
  );
  return isFormElement(fallback) ? fallback : null;
}

function extractContentPageDetails(
  doc: Document,
  summary: ContentPageSummary,
): MoodleWorksheetContentPage {
  const form = findContentEditForm(doc);
  if (!form) {
    throw new Error(`Could not locate content edit form for contentId=${summary.contentId}`);
  }

  const nameInput = form.querySelector("input[name='additionalcontentname']");
  const htmlTextArea = form.querySelector("textarea[name='html_editor[text]']");
  const checkedContentType = Array.from(
    form.querySelectorAll("input[type='radio'][name='contenttype']"),
  ).find((node) => isInputElement(node) && node.checked);

  const contentName = isInputElement(nameInput)
    ? nameInput.value?.trim() ?? summary.contentName
    : summary.contentName;
  const contentHtml = isTextAreaElement(htmlTextArea)
    ? htmlTextArea.value ?? htmlTextArea.textContent ?? ""
    : "";
  const contentType = isInputElement(checkedContentType)
    ? checkedContentType.value?.trim() ?? null
    : null;

  return {
    ...summary,
    contentName,
    contentHtml,
    contentType,
  };
}

function getWorksheetSlotSummaries(doc: Document, pageUrl: string): SlotSummary[] {
  return extractWorksheetQuestions(doc, pageUrl).map((question) => ({
    slotLabel: question.slotLabel,
    pageLabel: question.pageLabel,
    questionName: [question.questionName, question.questionText].filter(Boolean).join(" "),
  }));
}

function buildQuestionRemoveUrl(editUrl: string, sesskey: string, removeIndex: number): string {
  const removeUrl = new URL(editUrl);
  removeUrl.searchParams.set("sesskey", sesskey);
  removeUrl.searchParams.set("remove", String(removeIndex));
  return removeUrl.toString();
}

function extractMoodleRestError(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as {
      error?: string;
      errorcode?: string;
      message?: string;
      warning?: string;
    };
    const message =
      parsed.message?.trim() ||
      parsed.error?.trim() ||
      parsed.warning?.trim() ||
      parsed.errorcode?.trim() ||
      "";
    return message || null;
  } catch {
    return null;
  }
}

function extractMoodleFormError(doc: Document): string | null {
  const messages = Array.from(
    doc.querySelectorAll(".alert-danger, .error, .invalid-feedback, .form-control-feedback"),
  )
    .map((node) => normalizeInlineText(node.textContent))
    .filter(Boolean);

  return messages[0] ?? null;
}

function findWorksheetSettingsForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form) &&
        form.querySelector("textarea[name='introeditor[text]'], #id_introeditor") !== null,
    ) ?? null
  );
}

function findMoodlePageContentForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form) &&
        form.querySelector("textarea[name='page[text]'], #id_page") !== null,
    ) ?? null
  );
}

function findMoodleLabelContentForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form) &&
        form.querySelector("textarea[name='introeditor[text]'], #id_introeditor") !== null,
    ) ?? null
  );
}

function normalizeMoodleExternalActivityType(
  value: string | null | undefined,
): MoodleExternalActivityType | null {
  const normalized = String(value ?? "").trim();
  if (
    normalized === "choice"
    || normalized === "forum"
    || normalized === "stickynotes"
    || normalized === "wordcloud"
  ) {
    return normalized;
  }
  return null;
}

function parseExternalActivityOptions(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(String(value ?? "")) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return Array.from(new Set(
      parsed.map((item) => normalizeInlineText(String(item ?? ""))).filter(Boolean),
    ));
  } catch {
    return [];
  }
}

function extractExternalActivityPlaceholders(
  moduleXml: string,
): MoodleExternalActivityPlaceholder[] {
  if (!moduleXml.includes("data-word-external-activity")) {
    return [];
  }

  const dom = new JSDOM(moduleXml, { contentType: "text/xml" });
  const doc = dom.window.document;
  if (doc.querySelector("parsererror")) {
    throw new Error("Could not parse Word external activity placeholders from module XML.");
  }

  const placeholders: MoodleExternalActivityPlaceholder[] = [];
  for (const questionNode of Array.from(doc.querySelectorAll("quiz > question"))) {
    if ((questionNode.getAttribute("type") ?? "") === "category") {
      continue;
    }
    const questionHtml = questionNode.querySelector("questiontext > text")?.textContent ?? "";
    if (!questionHtml.includes("data-word-external-activity")) {
      continue;
    }
    const htmlDoc = parseHtmlDocument(questionHtml);
    const marker = htmlDoc.querySelector("[data-word-external-activity]");
    const activityType = normalizeMoodleExternalActivityType(
      marker?.getAttribute("data-word-external-activity"),
    );
    const placeholder = marker?.getAttribute("data-word-external-placeholder")?.trim() ?? "";
    if (!marker || !activityType || !placeholder.startsWith("__WORD_EXTERNAL_ACTIVITY_URL_")) {
      continue;
    }
    const visiblePrompt = htmlDoc.querySelector("[data-word-external-prompt]");
    const activityPrompt = htmlDoc.querySelector("[data-word-external-activity-prompt]");
    const questionName = questionNode.querySelector("name > text")?.textContent?.trim() ?? "";
    const activityLabel = marker.getAttribute("data-word-external-label")?.trim()
      || (activityType === "choice"
        ? "סקר"
        : activityType === "stickynotes"
          ? "לוח פתקים"
          : activityType === "wordcloud"
            ? "ענן מילים"
            : "פורום");
    const fallbackName = `${activityLabel}: ${normalizeInlineText(visiblePrompt?.textContent ?? questionName)}`;
    const activityName = normalizeInlineText(
      marker.getAttribute("data-word-external-name") || fallbackName,
    ).slice(0, 120);

    placeholders.push({
      activityKind: marker.getAttribute("data-word-external-kind")?.trim() || activityType,
      activityLabel,
      activityName,
      activityType,
      choiceOptions: parseExternalActivityOptions(
        marker.getAttribute("data-word-external-options"),
      ),
      placeholder,
      promptHtml: activityPrompt?.innerHTML.trim()
        || visiblePrompt?.innerHTML.trim()
        || questionHtml.trim(),
      questionName,
      sourceItemId: marker.getAttribute("data-word-source-item-id")?.trim() || placeholder,
    });
  }

  return placeholders;
}

function findMoodleExternalActivityForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form)
        && form.querySelector("input[name='name'], #id_name") !== null
        && form.querySelector("textarea[name='introeditor[text]'], #id_introeditor") !== null,
    ) ?? null
  );
}

function findForumDiscussionForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form)
        && (
          form.id === "mformforum"
          || (
            form.querySelector("input[name='subject'], #id_subject") !== null
            && form.querySelector("textarea[name='message[text]'], #id_messageeditable") !== null
          )
        ),
    ) ?? null
  );
}

function findForumAddDiscussionUrl(doc: Document, pageUrl: string): string | null {
  const links = Array.from(doc.querySelectorAll("a[href*='/mod/forum/post.php']"))
    .filter(isAnchorElement);
  const link = links.find((anchor) => {
    const text = normalizeInlineText(anchor.textContent);
    return /שאלה|דיון/u.test(text) || /discussion|topic/iu.test(text);
  }) ?? links[0] ?? null;
  return link ? new URL(link.getAttribute("href") || link.href, pageUrl).toString() : null;
}

function extractMoodleActivityLinkName(anchor: HTMLAnchorElement): string {
  const moduleNode = anchor.closest("[id^='module-']");
  const configuredName = moduleNode
    ?.querySelector(".activity-item")
    ?.getAttribute("data-activityname");
  if (configuredName?.trim()) {
    return normalizeInlineText(configuredName);
  }

  const visibleName = anchor.querySelector(".instancename")?.cloneNode(true);
  if (visibleName instanceof anchor.ownerDocument.defaultView!.HTMLElement) {
    visibleName.querySelectorAll(".accesshide, .sr-only, .visually-hidden")
      .forEach((node) => node.remove());
    const normalized = normalizeInlineText(visibleName.textContent);
    if (normalized) {
      return normalized;
    }
  }

  return normalizeInlineText(anchor.textContent);
}

function extractMoodleActivityCmidFromPage(
  page: HtmlPage,
  activityType: MoodleExternalActivityType,
  activityName?: string,
): string | null {
  const parsed = new URL(page.url);
  const directId = parsed.pathname.endsWith("/course/modedit.php")
    ? parsed.searchParams.get("update") ?? parsed.searchParams.get("cmid")
    : parsed.pathname.endsWith(`/mod/${activityType}/view.php`)
      ? parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id")
      : null;
  if (directId?.trim()) {
    return directId.trim();
  }
  const bodyClassMatch = (page.doc.body?.className ?? "").match(/\bcmid-(\d+)\b/u);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }
  const normalizedName = normalizeInlineText(activityName);
  const links = Array.from(
    page.doc.querySelectorAll(`a[href*='/mod/${activityType}/view.php?id=']`),
  ).filter(isAnchorElement);
  const link = links.find((anchor) => extractMoodleActivityLinkName(anchor) === normalizedName)
    ?? links.at(-1)
    ?? null;
  const linkedId = link
    ? parseNumericQueryParam(new URL(link.getAttribute("href") || link.href, page.url).toString(), "id")
    : null;
  return linkedId ? String(linkedId) : null;
}

async function resolveExternalActivityPlacement(
  context: APIRequestContext,
  worksheetUrl: string,
  urls: DerivedUrls,
): Promise<MoodleExternalActivityPlacement> {
  try {
    const parsed = new URL(worksheetUrl);
    const courseId = parsed.searchParams.get("course")?.trim() ?? "";
    const sectionNumber = parsed.searchParams.get("section")?.trim() ?? "";
    if (parsed.pathname.endsWith("/course/modedit.php") && courseId && sectionNumber) {
      return { courseId, origin: parsed.origin, sectionNumber };
    }
  } catch {
    // Existing worksheet URLs are resolved through their settings form below.
  }

  const settingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Worksheet settings page for external activity placement",
  );
  const form = findWorksheetSettingsForm(settingsPage.doc);
  if (!form) {
    throw new Error("Could not locate worksheet settings form to resolve activity placement.");
  }
  const fields = extractFormDefinition(form, settingsPage.url).fields;
  const courseId = fields.course?.trim() ?? "";
  const sectionNumber = fields.section?.trim() ?? "";
  if (!courseId || !sectionNumber) {
    throw new Error("Worksheet settings do not expose the target course and section.");
  }
  return { courseId, origin: urls.origin, sectionNumber };
}

type MoodleExternalActivityListing = {
  activityName: string;
  activityType: MoodleExternalActivityType;
  cmid: string;
  viewUrl: string;
};

async function orderWorksheetSectionActivities(
  context: APIRequestContext,
  worksheetUrl: string,
  urls: DerivedUrls,
): Promise<{ sectionId: string; orderedIds: string[]; movedCount: number }> {
  const placement = await resolveExternalActivityPlacement(context, worksheetUrl, urls);
  let initial = await getCourseEditModePage(context, urls.origin, placement.courseId);
  const targetSectionUrl = `${urls.origin}/course/view.php?id=${encodeURIComponent(placement.courseId)}&section=${encodeURIComponent(placement.sectionNumber)}`;
  // Multitopic courses can show only the selected tab on the course root page.
  if (!initial.doc.querySelector(`#module-${urls.cmid}`)) {
    initial = await getHtmlPage(context, targetSectionUrl, "Worksheet course section for ordering");
  }
  const cancelMove = Array.from(initial.doc.querySelectorAll("a[href]")).find((anchor) =>
    new URL(anchor.getAttribute("href")!, initial.url).searchParams.has("cancelcopy"),
  );
  if (cancelMove) {
    // A pending Moodle move hides its selected module from the course listing.
    const cancelUrl = new URL(cancelMove.getAttribute("href")!, initial.url);
    if (cancelUrl.origin !== urls.origin || cancelUrl.pathname !== "/course/mod.php") {
      throw new Error("Unexpected Moodle move cancellation control.");
    }
    await getHtmlPage(context, cancelUrl.href, "Cancel pending module move");
    initial = await getHtmlPage(context, targetSectionUrl, "Worksheet section after move cancellation");
  }
  const section = initial.doc.querySelector(`#module-${urls.cmid}`)?.closest("li.section");
  const sectionId = section?.getAttribute("data-id")
    ?? section?.getAttribute("data-sectionid");
  if (!section || !/^\d+$/u.test(sectionId ?? "")) {
    throw new Error("Could not identify the worksheet's course section for ordering.");
  }
  const readItems = (node: Element) => Array.from(node.querySelectorAll('[id^="module-"]')).map((item) => {
    const link = Array.from(item.querySelectorAll("a[href]"))
      .find((anchor) => /\/mod\/[^/]+\/view\.php/u.test(anchor.getAttribute("href") ?? ""));
    return {
      cmid: item.id.replace("module-", ""),
      kind: link?.getAttribute("href")?.match(/\/mod\/([^/]+)\//u)?.[1] ?? "",
      name: normalizeInlineText(item.querySelector(".activity-item")?.getAttribute("data-activityname")
        ?? item.querySelector(".activityname,.instancename")?.textContent),
    };
  });
  const originalItems = readItems(section);
  const plan = planLessonFirstSectionOrder(originalItems);
  const courseUrl = buildCourseSectionViewUrl(urls.origin, placement.courseId, sectionId!);
  let current = initial;
  for (const move of plan.moves) {
    const item = current.doc.querySelector(`#module-${move.cmid}`);
    const control = Array.from(item?.querySelectorAll("a[href]") ?? []).find((anchor) =>
      new URL(anchor.getAttribute("href")!, current.url).searchParams.get("copy") === move.cmid,
    );
    if (!control) throw new Error(`Move control absent for course module ${move.cmid}.`);
    const controlUrl = new URL(control.getAttribute("href")!, current.url);
    if (controlUrl.origin !== urls.origin || controlUrl.pathname !== "/course/mod.php") {
      throw new Error("Unexpected Moodle module move control.");
    }
    await getHtmlPage(context, controlUrl.href, "Select module to move");
    const targets = await getHtmlPage(context, courseUrl, "Module move destinations");
    const before = targets.doc.querySelector(`#module-${move.beforeCmid}`);
    const destination = before?.previousElementSibling?.querySelector("a.movehere[href]");
    if (!destination || before?.closest("li.section")?.getAttribute("data-id") !== sectionId) {
      throw new Error("The module move destination is outside the intended course section.");
    }
    const destinationUrl = new URL(destination.getAttribute("href")!, targets.url);
    if (destinationUrl.origin !== urls.origin || destinationUrl.pathname !== "/course/mod.php"
      || destinationUrl.searchParams.get("moveto") !== move.beforeCmid) {
      throw new Error("Unexpected Moodle module move destination.");
    }
    await getHtmlPage(context, destinationUrl.href, "Move lesson before question activities");
    current = await getHtmlPage(context, courseUrl, "Verify course section order");
  }
  const finalSection = current.doc.querySelector(`#module-${urls.cmid}`)?.closest("li.section");
  if (!finalSection || finalSection.getAttribute("data-id") !== sectionId) {
    throw new Error("Worksheet section changed during ordering.");
  }
  const actualIds = readItems(finalSection).map((item) => item.cmid);
  if (JSON.stringify(actualIds) !== JSON.stringify(plan.orderedIds)) {
    throw new Error("Course section order differs from the lesson-first order.");
  }
  return { sectionId: sectionId!, orderedIds: actualIds, movedCount: plan.moves.length };
}

async function listMoodleExternalActivities(
  context: APIRequestContext,
  placement: MoodleExternalActivityPlacement,
  activityType: MoodleExternalActivityType,
): Promise<MoodleExternalActivityListing[]> {
  const pageUrl = `${placement.origin}/course/view.php?id=${encodeURIComponent(placement.courseId)}&section=${encodeURIComponent(placement.sectionNumber)}`;
  const page = await getHtmlPage(context, pageUrl, "Course external activity listing page");
  const section = page.doc.querySelector(`li.section[data-number="${placement.sectionNumber}"]`)
    ?? page.doc.querySelector(`#section-${placement.sectionNumber}`)
    ?? page.doc;
  const byCmid = new Map<string, MoodleExternalActivityListing>();
  for (const anchor of Array.from(
    section.querySelectorAll(`a[href*='/mod/${activityType}/view.php?id=']`),
  ).filter(isAnchorElement)) {
    const href = new URL(anchor.getAttribute("href") || anchor.href, page.url).toString();
    const cmid = parseNumericQueryParam(href, "id");
    const activityName = extractMoodleActivityLinkName(anchor);
    if (cmid && activityName) {
      byCmid.set(String(cmid), {
        activityName,
        activityType,
        cmid: String(cmid),
        viewUrl: `${placement.origin}/mod/${activityType}/view.php?id=${cmid}`,
      });
    }
  }
  return Array.from(byCmid.values());
}

function findMatchingExternalActivity(
  activities: MoodleExternalActivityListing[],
  activityName: string,
): MoodleExternalActivityListing | null {
  const normalizedName = normalizeInlineText(activityName);
  return [...activities].reverse().find(
    (activity) => normalizeInlineText(activity.activityName) === normalizedName,
  ) ?? null;
}

function buildExternalActivityCreateFieldsFromTemplate(
  targetForm: ExtractedForm,
  sourceForm: ExtractedForm | null,
  activityType: MoodleExternalActivityType,
  fixedFieldOverrides: Record<string, string>,
): Record<string, string> {
  const fields = { ...targetForm.fields };
  const targetFieldNames = new Set(targetForm.presentFieldNames);
  if (sourceForm) {
    for (const toggleFieldName of sourceForm.toggleFieldNames) {
      if (
        targetFieldNames.has(toggleFieldName)
        && !shouldPreserveTargetWorksheetField(toggleFieldName)
      ) {
        delete fields[toggleFieldName];
      }
    }
    for (const [name, value] of Object.entries(sourceForm.fields)) {
      if (
        targetFieldNames.has(name)
        && name !== "gradecat"
        && !shouldPreserveTargetWorksheetField(name)
        && !isMoodleTemplateDynamicFormField(activityType, name)
      ) {
        fields[name] = value;
      }
    }
  }
  for (const [name, value] of Object.entries(fixedFieldOverrides)) {
    if (
      targetFieldNames.has(name)
      && name !== "gradecat"
      && !shouldPreserveTargetWorksheetField(name)
      && !isMoodleTemplateDynamicFormField(activityType, name)
    ) {
      fields[name] = value;
    }
  }
  return fields;
}

function applyExternalActivityDynamicFields(
  fields: Record<string, string>,
  placeholder: MoodleExternalActivityPlaceholder,
): void {
  fields.name = placeholder.activityName;
  fields["introeditor[text]"] = placeholder.promptHtml;
  fields["introeditor[format]"] = fields["introeditor[format]"] || "1";

  if (placeholder.activityType === "forum") {
    fields.type = "qanda";
    fields.completion = "0";
    fields.assessed = "0";
    fields["grade_forum[modgrade_type]"] = "none";
    fields["scale[modgrade_type]"] = "none";
  }
  if (placeholder.activityType === "stickynotes") {
    fields.votes = fields.votes || "1";
    fields.viewauthor = fields.viewauthor || "1";
    fields.seeallnotes = fields.seeallnotes || "1";
  }
  if (placeholder.activityType === "choice") {
    const options = placeholder.choiceOptions.length >= 2
      ? placeholder.choiceOptions
      : ["כן", "לא"];
    const optionIndexes = Object.keys(fields)
      .map((name) => name.match(/^option\[(\d+)\]$/u)?.[1])
      .filter((value): value is string => Boolean(value))
      .map(Number);
    const optionCount = Math.max(options.length, ...optionIndexes.map((index) => index + 1), 2);
    fields.option_repeats = String(optionCount);
    fields.allowmultiple = choiceAllowsMultiple(placeholder.promptHtml) ? "1" : "0";
    fields.completion = "0";
    for (let index = 0; index < optionCount; index += 1) {
      fields[`optionid[${index}]`] = fields[`optionid[${index}]`] || "0";
      fields[`option[${index}]`] = options[index] ?? "";
      fields[`limit[${index}]`] = fields[`limit[${index}]`] || "0";
    }
  }
}

async function createMoodleForumDiscussion(
  context: APIRequestContext,
  forumViewUrl: string,
  placeholder: MoodleExternalActivityPlaceholder,
): Promise<void> {
  let page = await getHtmlPage(context, forumViewUrl, "Created forum view page");
  let form = findForumDiscussionForm(page.doc);
  if (!form) {
    const addDiscussionUrl = findForumAddDiscussionUrl(page.doc, page.url);
    if (!addDiscussionUrl) {
      throw new Error("Created forum does not expose an add-discussion form.");
    }
    page = await getHtmlPage(context, addDiscussionUrl, "Forum discussion form");
    form = findForumDiscussionForm(page.doc);
  }
  if (!form) {
    throw new Error("Could not locate the forum discussion form.");
  }
  const extracted = extractFormDefinition(form, page.url);
  const fields = { ...extracted.fields };
  delete fields.cancel;
  delete fields.cancelbtn;
  fields.subject = placeholder.activityName.slice(0, 100);
  fields["message[text]"] = placeholder.promptHtml;
  fields["message[format]"] = fields["message[format]"] || "1";
  const submit = findSubmitControl(form, ["submitbutton"])
    ?? resolveWorksheetSettingsSubmitButton(form, extracted.submitButton);
  fields[submit.name ?? "submitbutton"] = submit.value || "1";
  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: new URL(page.url).origin,
      referer: page.url,
    },
    data: new URLSearchParams(fields).toString(),
    timeout: 120_000,
  });
  const result = await readHtmlResponse(response, "Forum discussion submit");
  const error = result.url.includes("/mod/forum/post.php")
    ? extractMoodleFormError(result.doc)
    : null;
  if (error) {
    throw new Error(error);
  }
}

async function createMoodleExternalActivity(
  context: APIRequestContext,
  placement: MoodleExternalActivityPlacement,
  placeholder: MoodleExternalActivityPlaceholder,
  beforeActivities: MoodleExternalActivityListing[],
  template: MoodleExternalActivityTemplateConfig,
): Promise<MoodleExternalActivityListing> {
  const createUrl = buildMoodleActivityCreateUrl(
    placement.origin,
    placement.courseId,
    placement.sectionNumber,
    placeholder.activityType,
  );
  const createPage = await getHtmlPage(context, createUrl, `${placeholder.activityType} create page`);
  const createForm = findMoodleExternalActivityForm(createPage.doc);
  if (!createForm) {
    throw new Error(`Could not locate ${placeholder.activityType} create form.`);
  }
  const targetDefinition = extractFormDefinition(createForm, createPage.url);
  let sourceDefinition: ExtractedForm | null = null;
  if (template.sourceUrl) {
    const sourceUrls = deriveMoodleModuleTemplateUrls(template.sourceUrl);
    const sourcePage = await getHtmlPage(
      context,
      sourceUrls.settingsUrl,
      `${placeholder.activityType} template settings page`,
    );
    const sourceForm = findMoodleExternalActivityForm(sourcePage.doc)
      ?? findMoodleModuleSettingsForm(sourcePage.doc);
    if (!sourceForm) {
      throw new Error(`Could not locate ${placeholder.activityType} template form.`);
    }
    sourceDefinition = extractFormDefinition(sourceForm, sourcePage.url);
  }
  const fields = buildExternalActivityCreateFieldsFromTemplate(
    targetDefinition,
    sourceDefinition,
    placeholder.activityType,
    template.fixedFieldOverrides,
  );
  applyExternalActivityDynamicFields(fields, placeholder);
  const submit = resolveWorksheetSettingsSubmitButton(createForm, targetDefinition.submitButton);
  fields[submit.name] = submit.value || "1";

  const response = await context.post(targetDefinition.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: placement.origin,
      referer: createPage.url,
    },
    data: new URLSearchParams(fields).toString(),
    timeout: 120_000,
  });
  const submitPage = await readHtmlResponse(
    response,
    `${placeholder.activityType} create submit`,
  );
  const formError = submitPage.url.includes("/course/modedit.php")
    ? extractMoodleFormError(submitPage.doc)
    : null;
  if (formError) {
    throw new Error(formError);
  }

  const beforeIds = new Set(beforeActivities.map((activity) => activity.cmid));
  let cmid = extractMoodleActivityCmidFromPage(
    submitPage,
    placeholder.activityType,
    placeholder.activityName,
  );
  if (cmid && beforeIds.has(cmid)) {
    cmid = null;
  }
  let viewUrl = cmid
    ? `${placement.origin}/mod/${placeholder.activityType}/view.php?id=${cmid}`
    : "";
  if (!cmid) {
    const afterActivities = await listMoodleExternalActivities(
      context,
      placement,
      placeholder.activityType,
    );
    const created = afterActivities.find(
      (activity) => !beforeIds.has(activity.cmid)
        && normalizeInlineText(activity.activityName) === normalizeInlineText(placeholder.activityName),
    ) ?? afterActivities.find((activity) => !beforeIds.has(activity.cmid));
    if (!created) {
      throw new Error(`${placeholder.activityType} was created, but its URL could not be resolved.`);
    }
    cmid = created.cmid;
    viewUrl = created.viewUrl;
  }
  if (placeholder.activityType === "forum") {
    await createMoodleForumDiscussion(context, viewUrl, placeholder);
  }
  return {
    activityName: placeholder.activityName,
    activityType: placeholder.activityType,
    cmid,
    viewUrl,
  };
}

function stripExternalActivityPromptPayloadsFromModuleXml(moduleXml: string): string {
  if (!moduleXml.includes("data-word-external-activity-prompt")) {
    return moduleXml;
  }
  return moduleXml.replace(
    /<text><!\[CDATA\[([\s\S]*?)\]\]><\/text>/gu,
    (fullMatch, html: string) => {
      if (!html.includes("data-word-external-activity-prompt")) {
        return fullMatch;
      }
      const doc = parseHtmlDocument(html);
      doc.querySelectorAll("[data-word-external-activity-prompt]")
        .forEach((node) => node.parentNode?.removeChild(node));
      const cleanedHtml = doc.body.innerHTML.trim().replace(/\]\]>/gu, "]]]]><![CDATA[>");
      return `<text><![CDATA[${cleanedHtml}]]></text>`;
    },
  );
}

async function prepareModuleXmlExternalActivities(
  context: APIRequestContext,
  worksheetUrl: string,
  urls: DerivedUrls,
  moduleXml: string,
  templates: Record<MoodleExternalActivityType, MoodleExternalActivityTemplateConfig>,
): Promise<{
  createdExternalActivities: MoodleExternalActivitySummary[];
  moduleXml: string;
}> {
  const placeholders = extractExternalActivityPlaceholders(moduleXml);
  if (placeholders.length === 0) {
    return { createdExternalActivities: [], moduleXml };
  }
  const placement = await resolveExternalActivityPlacement(context, worksheetUrl, urls);
  const listings = new Map<MoodleExternalActivityType, MoodleExternalActivityListing[]>();
  const resolved = new Map<string, MoodleExternalActivitySummary>();
  let patchedModuleXml = moduleXml;

  for (const placeholder of placeholders) {
    const prior = resolved.get(placeholder.placeholder);
    if (prior) {
      patchedModuleXml = patchedModuleXml.replaceAll(
        placeholder.placeholder,
        escapeHtml(`${prior.viewUrl}&forceview=1`),
      );
      continue;
    }
    const activities = listings.get(placeholder.activityType)
      ?? await listMoodleExternalActivities(context, placement, placeholder.activityType);
    listings.set(placeholder.activityType, activities);
    const existing = findMatchingExternalActivity(activities, placeholder.activityName);
    const activity = existing ?? await createMoodleExternalActivity(
      context,
      placement,
      placeholder,
      activities,
      templates[placeholder.activityType],
    );
    if (!existing) {
      listings.set(placeholder.activityType, [...activities, activity]);
    }
    const summary: MoodleExternalActivitySummary = {
      activityKind: placeholder.activityKind,
      activityName: activity.activityName,
      activityType: placeholder.activityType,
      ...(placeholder.activityType === "choice"
        ? { choiceOptions: [...placeholder.choiceOptions] }
        : {}),
      created: !existing,
      sourceItemId: placeholder.sourceItemId,
      viewUrl: activity.viewUrl,
    };
    resolved.set(placeholder.placeholder, summary);
    const forceViewUrl = new URL(activity.viewUrl);
    forceViewUrl.searchParams.set("forceview", "1");
    patchedModuleXml = patchedModuleXml.replaceAll(
      placeholder.placeholder,
      escapeHtml(forceViewUrl.toString()),
    );
  }

  return {
    createdExternalActivities: Array.from(resolved.values()),
    moduleXml: stripExternalActivityPromptPayloadsFromModuleXml(patchedModuleXml),
  };
}

function extractWorksheetExaminerInstructionsValue(doc: Document): string | null {
  const editor = doc.querySelector("textarea[name='introeditor[text]'], #id_introeditor");
  if (!isTextAreaElement(editor)) {
    return null;
  }

  const value = editor.value?.trim() ?? "";
  return value || null;
}

function extractWorksheetNameValue(doc: Document): string | null {
  const input = doc.querySelector("input[name='name'], #id_name");
  if (!isInputElement(input)) {
    return null;
  }

  const value = input.value?.trim() ?? "";
  return value || null;
}

function extractMoodlePageNameValue(doc: Document): string | null {
  return extractWorksheetNameValue(doc);
}

function extractMoodlePageContentValue(doc: Document): string | null {
  const editor = doc.querySelector("textarea[name='page[text]'], #id_page");
  if (!isTextAreaElement(editor)) {
    return null;
  }

  const value = editor.value?.trim() ?? "";
  return value || null;
}

function extractMoodleLabelNameValue(doc: Document): string | null {
  return extractWorksheetNameValue(doc);
}

function extractMoodleLabelContentValue(doc: Document): string | null {
  return extractWorksheetExaminerInstructionsValue(doc);
}

function normalizeWorksheetHtmlForComparison(value: string): string {
  const decoded = new JSDOM(`<textarea>${value}</textarea>`).window.document.querySelector("textarea")?.value ?? value;
  return normalizeInlineText(decoded);
}

function resolveWorksheetSettingsSubmitButton(
  form: HTMLFormElement,
  fallback: ExtractedForm["submitButton"],
): { name: string; value: string } {
  const preferredNames = ["submitbutton", "submitbutton2"];
  for (const name of preferredNames) {
    const selector = `button[name='${name}'], input[name='${name}']`;
    const node = form.querySelector(selector);
    if (isButtonElement(node)) {
      return {
        name,
        value: node.getAttribute("value") ?? node.textContent?.trim() ?? "1",
      };
    }

    if (isInputElement(node)) {
      return {
        name,
        value: node.value || "1",
      };
    }
  }

  if (fallback?.name) {
    return {
      name: fallback.name,
      value: fallback.value,
    };
  }

  return {
    name: "submitbutton",
    value: "Save and display",
  };
}

const WORKSHEET_TEMPLATE_FIELD_EXCLUSIONS = new Set<string>([
  "add",
  "beforemod",
  "boundary_repeats",
  "cancel",
  "course",
  "coursemodule",
  "instance",
  "module",
  "modulename",
  "return",
  "section",
  "sesskey",
  "submitbutton",
  "submitbutton2",
  "update",
]);

function shouldPreserveTargetWorksheetField(name: string): boolean {
  return (
    WORKSHEET_TEMPLATE_FIELD_EXCLUSIONS.has(name)
    || name.endsWith("[itemid]")
    || name.startsWith("filemanager_")
    || name.startsWith("_qf__")
  );
}

function buildWorksheetCreateFieldsFromTemplate(
  targetForm: ExtractedForm,
  sourceForm: ExtractedForm,
  dynamicFieldOverrides: Record<string, string> = {},
  fixedFieldOverrides: Record<string, string> = {},
): { copiedFieldCount: number; fields: Record<string, string> } {
  const fields: Record<string, string> = { ...targetForm.fields };
  const targetFieldNames = new Set(targetForm.presentFieldNames);
  let copiedFieldCount = 0;

  for (const toggleFieldName of sourceForm.toggleFieldNames) {
    if (!targetFieldNames.has(toggleFieldName) || shouldPreserveTargetWorksheetField(toggleFieldName)) {
      continue;
    }

    delete fields[toggleFieldName];
  }

  for (const [name, value] of Object.entries(sourceForm.fields)) {
    if (!targetFieldNames.has(name) || shouldPreserveTargetWorksheetField(name)) {
      continue;
    }

    if (
      isMoodleTemplateDynamicFormField("worksheet", name)
      && (name === "gradecat" || Object.hasOwn(dynamicFieldOverrides, name))
    ) {
      continue;
    }

    fields[name] = value;
    copiedFieldCount += 1;
  }

  for (const [name, value] of Object.entries(dynamicFieldOverrides)) {
    if (targetFieldNames.has(name) && !shouldPreserveTargetWorksheetField(name)) {
      fields[name] = value;
    }
  }

  for (const [name, value] of Object.entries(fixedFieldOverrides)) {
    if (
      name !== "maxgrade"
      && targetFieldNames.has(name)
      && !shouldPreserveTargetWorksheetField(name)
      && !isMoodleTemplateDynamicFormField("worksheet", name)
    ) {
      fields[name] = value;
    }
  }

  return {
    fields,
    copiedFieldCount,
  };
}

function extractWorksheetCmidFromPage(page: HtmlPage): string | null {
  const parsed = new URL(page.url);
  const isWorksheetSettingsPage = parsed.pathname.endsWith("/course/modedit.php");
  const isWorksheetActivityPage = /\/mod\/moeworksheets\/(view|edit|additionalcontentlist)\.php$/u.test(
    parsed.pathname,
  );
  const directId = isWorksheetSettingsPage
    ? parsed.searchParams.get("update") ?? parsed.searchParams.get("cmid")
    : isWorksheetActivityPage
      ? parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id")
      : null;
  if (directId?.trim()) {
    return directId.trim();
  }

  const bodyClass = page.doc.body?.className ?? "";
  const bodyClassMatch = bodyClass.match(/\bcmid-(\d+)\b/);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }

  const viewLink = page.doc.querySelector("a[href*='/mod/moeworksheets/view.php?id=']");
  if (isAnchorElement(viewLink)) {
    const linkedId = parseNumericQueryParam(viewLink.href, "id");
    if (linkedId) {
      return String(linkedId);
    }
  }

  return null;
}

function extractPageCmidFromPage(page: HtmlPage): string | null {
  const parsed = new URL(page.url);
  const isPageSettingsPage = parsed.pathname.endsWith("/course/modedit.php");
  const isPageActivityPage = /\/mod\/page\/view\.php$/u.test(parsed.pathname);
  const directId = isPageSettingsPage
    ? parsed.searchParams.get("update") ?? parsed.searchParams.get("cmid")
    : isPageActivityPage
      ? parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id")
      : null;
  if (directId?.trim()) {
    return directId.trim();
  }

  const bodyClass = page.doc.body?.className ?? "";
  const bodyClassMatch = bodyClass.match(/\bcmid-(\d+)\b/);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }

  const viewLink = page.doc.querySelector("a[href*='/mod/page/view.php?id=']");
  if (isAnchorElement(viewLink)) {
    const linkedId = parseNumericQueryParam(viewLink.href, "id");
    if (linkedId) {
      return String(linkedId);
    }
  }

  return null;
}

function extractLabelCmidFromPage(page: HtmlPage): string | null {
  const parsed = new URL(page.url);
  const isLabelSettingsPage = parsed.pathname.endsWith("/course/modedit.php");
  const isLabelActivityPage = /\/mod\/label\/view\.php$/u.test(parsed.pathname);
  const directId = isLabelSettingsPage
    ? parsed.searchParams.get("update") ?? parsed.searchParams.get("cmid")
    : isLabelActivityPage
      ? parsed.searchParams.get("cmid") ?? parsed.searchParams.get("id")
      : null;
  if (directId?.trim()) {
    return directId.trim();
  }

  const bodyClass = page.doc.body?.className ?? "";
  const bodyClassMatch = bodyClass.match(/\bcmid-(\d+)\b/);
  if (bodyClassMatch?.[1]) {
    return bodyClassMatch[1];
  }

  const viewLink = page.doc.querySelector("a[href*='/mod/label/view.php?id=']");
  if (isAnchorElement(viewLink)) {
    const linkedId = parseNumericQueryParam(viewLink.href, "id");
    if (linkedId) {
      return String(linkedId);
    }
  }

  const labelActivityIds = Array.from(
    page.doc.querySelectorAll("li.activity-wrapper.modtype_label[data-id], li[id^='module-']"),
  )
    .map((node) => {
      const dataId = node.getAttribute("data-id")?.trim() ?? "";
      if (/^\d+$/u.test(dataId)) {
        return Number.parseInt(dataId, 10);
      }

      const id = node.getAttribute("id")?.trim() ?? "";
      const match = id.match(/^module-(\d+)$/u);
      return match?.[1] ? Number.parseInt(match[1], 10) : null;
    })
    .filter((value): value is number => value !== null && Number.isInteger(value) && value > 0);

  if (labelActivityIds.length > 0) {
    return String(Math.max(...labelActivityIds));
  }

  return null;
}

async function createWorksheetFromTemplate(
  context: APIRequestContext,
  createWorksheetUrl: string,
  sourceWorksheetUrl: string,
  dynamicFieldOverrides: Record<string, string> = {},
  fixedFieldOverrides: Record<string, string> = {},
): Promise<CreateMoodleWorksheetFromTemplateResult> {
  const createUrls = deriveWorksheetCreateUrls(createWorksheetUrl);
  const sourceUrls = deriveUrls(sourceWorksheetUrl);
  const createPage = await getHtmlPage(
    context,
    createUrls.createUrl,
    "Worksheet create page",
    "moodle-worksheet-create-before.html",
  );
  const createForm = findWorksheetSettingsForm(createPage.doc);
  if (!createForm) {
    throw new Error("Could not locate the worksheet create form on modedit.php.");
  }

  const sourcePage = await getHtmlPage(
    context,
    sourceUrls.settingsUrl,
    "Template worksheet settings page",
    "moodle-worksheet-template-before.html",
  );
  const sourceFormNode = findWorksheetSettingsForm(sourcePage.doc);
  if (!sourceFormNode) {
    throw new Error("Could not locate the template worksheet settings form on modedit.php.");
  }

  const createFormDefinition = extractFormDefinition(createForm, createPage.url);
  const sourceFormDefinition = extractFormDefinition(sourceFormNode, sourcePage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(
    createForm,
    createFormDefinition.submitButton,
  );
  const copied = buildWorksheetCreateFieldsFromTemplate(
    createFormDefinition,
    sourceFormDefinition,
    dynamicFieldOverrides,
    fixedFieldOverrides,
  );
  copied.fields[submitButton.name] = submitButton.value || "1";

  const response = await context.post(createFormDefinition.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: createUrls.origin,
      referer: createPage.url,
    },
    data: new URLSearchParams(copied.fields).toString(),
  });
  const submitPage = await readHtmlResponse(
    response,
    "Worksheet create submit",
    "moodle-worksheet-create-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const createdCmid = extractWorksheetCmidFromPage(submitPage);
  if (!createdCmid) {
    throw new Error("Worksheet creation completed, but the created activity id could not be determined.");
  }

  const createdUrls = deriveUrls(`${createUrls.origin}/mod/moeworksheets/view.php?id=${createdCmid}`);
  const createdSettingsPage = await getHtmlPage(
    context,
    createdUrls.settingsUrl,
    "Created worksheet settings page",
    "moodle-worksheet-create-after.html",
  );
  const createdForm = findWorksheetSettingsForm(createdSettingsPage.doc);
  if (!createdForm) {
    throw new Error("Created worksheet settings page did not expose the expected settings form.");
  }

  const createdFormDefinition = extractFormDefinition(createdForm, createdSettingsPage.url);
  const createdName = createdFormDefinition.fields.name?.trim() ?? "";
  if (!createdName) {
    throw new Error("Worksheet creation completed, but the created worksheet name is empty.");
  }

  const copiedMaxGrade = await copyWorksheetMaxGrade(
    context,
    sourceUrls,
    createdUrls,
    fixedFieldOverrides.maxgrade,
  );

  return {
    copiedFieldCount: copied.copiedFieldCount,
    copiedMaxGrade,
    createdWorksheetCmid: createdUrls.cmid,
    createdWorksheetEditUrl: createdUrls.editUrl,
    createdWorksheetSettingsUrl: createdUrls.settingsUrl,
    createdWorksheetUrl: `${createUrls.origin}/mod/moeworksheets/view.php?id=${createdUrls.cmid}`,
    createdWorksheetName: createdName,
    sourceWorksheetSettingsUrl: sourceUrls.settingsUrl,
  };
}

async function updateWorksheetExaminerInstructions(
  context: APIRequestContext,
  urls: DerivedUrls,
  instructionsHtml: string | null,
  worksheetName?: string | null,
): Promise<{ worksheetExaminerInstructionsHtml: string | null; worksheetName: string | null }> {
  const settingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Worksheet settings page",
    "moodle-worksheet-settings-before.html",
  );
  const settingsForm = findWorksheetSettingsForm(settingsPage.doc);
  if (!settingsForm) {
    throw new Error("Could not locate the worksheet settings form on modedit.php.");
  }

  const extracted = extractFormDefinition(settingsForm, settingsPage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(settingsForm, extracted.submitButton);
  const formBody: Record<string, string> = {
    ...extracted.fields,
  };
  if (instructionsHtml !== null) {
    formBody["introeditor[text]"] = instructionsHtml;
    formBody["introeditor[format]"] = extracted.fields["introeditor[format]"] || "1";
  }
  if (worksheetName) {
    formBody.name = worksheetName;
  }
  formBody[submitButton.name] = submitButton.value || "1";
  const encodedFormBody = new URLSearchParams(formBody).toString();

  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: settingsPage.url,
    },
    data: encodedFormBody,
  });
  const submitPage = await readHtmlResponse(
    response,
    "Worksheet settings submit",
    "moodle-worksheet-settings-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const finalSettingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Worksheet settings page after update",
    "moodle-worksheet-settings-after.html",
  );
  const finalValue =
    instructionsHtml !== null
      ? extractWorksheetExaminerInstructionsValue(finalSettingsPage.doc)
      : null;
  const finalWorksheetName = worksheetName
    ? extractWorksheetNameValue(finalSettingsPage.doc)
    : null;
  if (
    instructionsHtml !== null
    && (
      !finalValue ||
      normalizeWorksheetHtmlForComparison(finalValue)
        !== normalizeWorksheetHtmlForComparison(instructionsHtml)
    )
  ) {
    throw new Error("Worksheet settings update completed, but the examiner instructions were not saved.");
  }
  if (
    worksheetName
    && (!finalWorksheetName || normalizeInlineText(finalWorksheetName) !== normalizeInlineText(worksheetName))
  ) {
    throw new Error("Worksheet settings update completed, but the worksheet name was not saved.");
  }

  return {
    worksheetExaminerInstructionsHtml: finalValue,
    worksheetName: finalWorksheetName,
  };
}

async function createPageFromTemplate(
  context: APIRequestContext,
  createPageUrl: string,
  sourcePageUrl: string,
): Promise<CreateMoodlePageFromTemplateResult> {
  const createUrls = derivePageCreateUrls(createPageUrl);
  const sourceUrls = derivePageSettingsUrls(sourcePageUrl);
  const createPage = await getHtmlPage(
    context,
    createUrls.createUrl,
    "Page create page",
    "moodle-page-create-before.html",
  );
  const createForm = findMoodlePageContentForm(createPage.doc);
  if (!createForm) {
    throw new Error("Could not locate the page create form on modedit.php.");
  }

  const sourcePage = await getHtmlPage(
    context,
    sourceUrls.settingsUrl,
    "Template page settings page",
    "moodle-page-template-before.html",
  );
  const sourceFormNode = findMoodlePageContentForm(sourcePage.doc);
  if (!sourceFormNode) {
    throw new Error("Could not locate the template page settings form on modedit.php.");
  }

  const createFormDefinition = extractFormDefinition(createForm, createPage.url);
  const sourceFormDefinition = extractFormDefinition(sourceFormNode, sourcePage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(
    createForm,
    createFormDefinition.submitButton,
  );
  const copied = buildWorksheetCreateFieldsFromTemplate(
    createFormDefinition,
    sourceFormDefinition,
  );
  copied.fields[submitButton.name] = submitButton.value || "1";

  const response = await context.post(createFormDefinition.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: createUrls.origin,
      referer: createPage.url,
    },
    data: new URLSearchParams(copied.fields).toString(),
  });
  const submitPage = await readHtmlResponse(
    response,
    "Page create submit",
    "moodle-page-create-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const createdCmid = extractPageCmidFromPage(submitPage);
  if (!createdCmid) {
    throw new Error("Page creation completed, but the created activity id could not be determined.");
  }

  const createdUrls = derivePageSettingsUrls(`${createUrls.origin}/mod/page/view.php?id=${createdCmid}`);
  const createdSettingsPage = await getHtmlPage(
    context,
    createdUrls.settingsUrl,
    "Created page settings page",
    "moodle-page-create-after.html",
  );
  const createdForm = findMoodlePageContentForm(createdSettingsPage.doc);
  if (!createdForm) {
    throw new Error("Created page settings page did not expose the expected settings form.");
  }

  const createdFormDefinition = extractFormDefinition(createdForm, createdSettingsPage.url);
  const createdName = createdFormDefinition.fields.name?.trim() ?? "";
  if (!createdName) {
    throw new Error("Page creation completed, but the created page name is empty.");
  }

  return {
    copiedFieldCount: copied.copiedFieldCount,
    createdPageCmid: createdUrls.cmid,
    createdPageName: createdName,
    createdPageSettingsUrl: createdUrls.settingsUrl,
    createdPageUrl: `${createUrls.origin}/mod/page/view.php?id=${createdUrls.cmid}`,
    sourcePageSettingsUrl: sourceUrls.settingsUrl,
  };
}

async function createLabelFromTemplate(
  context: APIRequestContext,
  createLabelUrl: string,
  sourceLabelUrl: string,
): Promise<CreateMoodleLabelFromTemplateResult> {
  const createUrls = deriveLabelCreateUrls(createLabelUrl);
  const sourceUrls = deriveLabelSettingsUrls(sourceLabelUrl);
  const createPage = await getHtmlPage(
    context,
    createUrls.createUrl,
    "Label create page",
    "moodle-label-create-before.html",
  );
  const createForm = findMoodleLabelContentForm(createPage.doc);
  if (!createForm) {
    throw new Error("Could not locate the label create form on modedit.php.");
  }

  const sourcePage = await getHtmlPage(
    context,
    sourceUrls.settingsUrl,
    "Template label settings page",
    "moodle-label-template-before.html",
  );
  const sourceFormNode = findMoodleLabelContentForm(sourcePage.doc);
  if (!sourceFormNode) {
    throw new Error("Could not locate the template label settings form on modedit.php.");
  }

  const createFormDefinition = extractFormDefinition(createForm, createPage.url);
  const sourceFormDefinition = extractFormDefinition(sourceFormNode, sourcePage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(
    createForm,
    createFormDefinition.submitButton,
  );
  const copied = buildWorksheetCreateFieldsFromTemplate(
    createFormDefinition,
    sourceFormDefinition,
  );
  copied.fields[submitButton.name] = submitButton.value || "1";

  const response = await context.post(createFormDefinition.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: createUrls.origin,
      referer: createPage.url,
    },
    data: new URLSearchParams(copied.fields).toString(),
  });
  const submitPage = await readHtmlResponse(
    response,
    "Label create submit",
    "moodle-label-create-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const createdCmid = extractLabelCmidFromPage(submitPage);
  if (!createdCmid) {
    throw new Error("Label creation completed, but the created activity id could not be determined.");
  }

  const createdUrls = deriveLabelSettingsUrls(`${createUrls.origin}/mod/label/view.php?id=${createdCmid}`);
  const createdSettingsPage = await getHtmlPage(
    context,
    createdUrls.settingsUrl,
    "Created label settings page",
    "moodle-label-create-after.html",
  );
  const createdForm = findMoodleLabelContentForm(createdSettingsPage.doc);
  if (!createdForm) {
    throw new Error("Created label settings page did not expose the expected settings form.");
  }

  const createdFormDefinition = extractFormDefinition(createdForm, createdSettingsPage.url);
  const createdName = createdFormDefinition.fields.name?.trim() ?? "";
  if (!createdName) {
    throw new Error("Label creation completed, but the created label name is empty.");
  }

  return {
    copiedFieldCount: copied.copiedFieldCount,
    createdLabelCmid: createdUrls.cmid,
    createdLabelName: createdName,
    createdLabelSettingsUrl: createdUrls.settingsUrl,
    createdLabelUrl: `${createUrls.origin}/mod/label/view.php?id=${createdUrls.cmid}`,
    sourceLabelSettingsUrl: sourceUrls.settingsUrl,
  };
}

async function updateMoodlePageContent(
  context: APIRequestContext,
  urls: MoodlePageSettingsUrls,
  contentHtml: string,
  pageName?: string | null,
): Promise<{ pageContentHtml: string; pageName: string | null }> {
  const settingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Page settings page",
    "moodle-page-settings-before.html",
  );
  const settingsForm = findMoodlePageContentForm(settingsPage.doc);
  if (!settingsForm) {
    throw new Error("Could not locate the page content form on modedit.php.");
  }

  const extracted = extractFormDefinition(settingsForm, settingsPage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(settingsForm, extracted.submitButton);
  const formBody: Record<string, string> = {
    ...extracted.fields,
    "page[text]": contentHtml,
    "page[format]": extracted.fields["page[format]"] || "1",
  };
  if (pageName) {
    formBody.name = pageName;
  }
  formBody[submitButton.name] = submitButton.value || "1";
  const encodedFormBody = new URLSearchParams(formBody).toString();

  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: settingsPage.url,
    },
    data: encodedFormBody,
  });
  const submitPage = await readHtmlResponse(
    response,
    "Page settings submit",
    "moodle-page-settings-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const finalSettingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Page settings page after update",
    "moodle-page-settings-after.html",
  );
  const finalValue = extractMoodlePageContentValue(finalSettingsPage.doc);
  const finalPageName = pageName ? extractMoodlePageNameValue(finalSettingsPage.doc) : null;
  if (
    !finalValue ||
    normalizeWorksheetHtmlForComparison(finalValue)
      !== normalizeWorksheetHtmlForComparison(contentHtml)
  ) {
    throw new Error("Page settings update completed, but the page content was not saved.");
  }
  if (
    pageName
    && (!finalPageName || normalizeInlineText(finalPageName) !== normalizeInlineText(pageName))
  ) {
    throw new Error("Page settings update completed, but the page name was not saved.");
  }

  return {
    pageContentHtml: finalValue,
    pageName: finalPageName,
  };
}

async function updateMoodleLabelContent(
  context: APIRequestContext,
  urls: MoodleLabelSettingsUrls,
  contentHtml: string,
  labelName?: string | null,
): Promise<{ labelContentHtml: string; labelName: string | null }> {
  const settingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Label settings page",
    "moodle-label-settings-before.html",
  );
  const settingsForm = findMoodleLabelContentForm(settingsPage.doc);
  if (!settingsForm) {
    throw new Error("Could not locate the label content form on modedit.php.");
  }

  const extracted = extractFormDefinition(settingsForm, settingsPage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(settingsForm, extracted.submitButton);
  const formBody: Record<string, string> = {
    ...extracted.fields,
    "introeditor[text]": contentHtml,
    "introeditor[format]": extracted.fields["introeditor[format]"] || "1",
  };
  if (labelName) {
    formBody.name = labelName;
  }
  formBody[submitButton.name] = submitButton.value || "1";
  const encodedFormBody = new URLSearchParams(formBody).toString();

  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: settingsPage.url,
    },
    data: encodedFormBody,
  });
  const submitPage = await readHtmlResponse(
    response,
    "Label settings submit",
    "moodle-label-settings-submit.html",
  );

  if (submitPage.url.includes("/course/modedit.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const finalSettingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    "Label settings page after update",
    "moodle-label-settings-after.html",
  );
  const finalValue = extractMoodleLabelContentValue(finalSettingsPage.doc);
  const finalLabelName = labelName ? extractMoodleLabelNameValue(finalSettingsPage.doc) : null;
  if (
    !finalValue
    || normalizeWorksheetHtmlForComparison(finalValue)
      !== normalizeWorksheetHtmlForComparison(contentHtml)
  ) {
    throw new Error("Label settings update completed, but the label content was not saved.");
  }
  if (
    labelName
    && (!finalLabelName || normalizeInlineText(finalLabelName) !== normalizeInlineText(labelName))
  ) {
    throw new Error("Label settings update completed, but the label name was not saved.");
  }

  return {
    labelContentHtml: finalValue,
    labelName: finalLabelName,
  };
}

async function updateMoodleCourseSection(
  context: APIRequestContext,
  urls: MoodleCourseSectionUrls,
  sectionName: string,
  sectionSummaryHtml?: string | null,
): Promise<{ sectionName: string | null; sectionSummaryHtml: string | null }> {
  const settingsPage = await getHtmlPage(
    context,
    urls.editUrl,
    "Course section settings page",
    "moodle-topic-settings-before.html",
  );
  const settingsForm = findMoodleCourseSectionForm(settingsPage.doc);
  if (!settingsForm) {
    throw new Error("Could not locate the Moodle course section form.");
  }

  const extracted = extractFormDefinition(settingsForm, settingsPage.url);
  const submitButton = resolveWorksheetSettingsSubmitButton(settingsForm, extracted.submitButton);
  const formBody: Record<string, string> = {
    ...extracted.fields,
    name: sectionName,
  };
  if (sectionSummaryHtml !== undefined) {
    formBody["summary_editor[text]"] = sectionSummaryHtml ?? "";
    formBody["summary_editor[format]"] = extracted.fields["summary_editor[format]"] || "1";
  }
  formBody[submitButton.name] = submitButton.value || "1";

  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: settingsPage.url,
    },
    data: new URLSearchParams(formBody).toString(),
  });
  const submitPage = await readHtmlResponse(
    response,
    "Course section settings submit",
    "moodle-topic-settings-submit.html",
  );

  if (submitPage.url.includes("_course_editsection.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    if (formError) {
      throw new Error(formError);
    }
  }

  const finalSettingsPage = await getHtmlPage(
    context,
    urls.editUrl,
    "Course section settings page after update",
    "moodle-topic-settings-after.html",
  );
  const finalSectionName = extractMoodleCourseSectionNameValue(finalSettingsPage.doc);
  const finalSectionSummary =
    sectionSummaryHtml !== undefined
      ? extractMoodleCourseSectionSummaryValue(finalSettingsPage.doc)
      : null;

  if (!finalSectionName || normalizeInlineText(finalSectionName) !== normalizeInlineText(sectionName)) {
    throw new Error("Course section update completed, but the section name was not saved.");
  }
  if (
    sectionSummaryHtml !== undefined
    && normalizeWorksheetHtmlForComparison(finalSectionSummary ?? "")
      !== normalizeWorksheetHtmlForComparison(sectionSummaryHtml ?? "")
  ) {
    throw new Error("Course section update completed, but the section summary was not saved.");
  }

  return {
    sectionName: finalSectionName,
    sectionSummaryHtml: finalSectionSummary,
  };
}

async function createTopicInCourseSection(
  context: APIRequestContext,
  clusterUrls: MoodleCourseSectionUrls,
  topicName: string,
  topicSummaryHtml?: string | null,
): Promise<CreateMoodleTopicResult> {
  const coursePageBefore = await getCourseEditModePage(
    context,
    clusterUrls.origin,
    clusterUrls.courseId,
    clusterUrls.sectionId,
    "moodle-topic-course-before.html",
  );
  const createTopicUrl = extractCourseSectionCreateUrl(
    coursePageBefore.doc,
    coursePageBefore.url,
    clusterUrls.sectionId,
  );
  if (!createTopicUrl) {
    throw new Error("Could not locate the create-topic link for the selected cluster.");
  }

  const sectionsBefore = extractCourseSections(coursePageBefore.doc);
  if (!findCourseSectionById(sectionsBefore, clusterUrls.sectionId)) {
    throw new Error("Selected cluster section was not found on the course page.");
  }

  const createResponse = await context.get(createTopicUrl, { failOnStatusCode: false });
  await readHtmlResponse(
    createResponse,
    "Create course topic",
    "moodle-topic-create-submit.html",
  );

  const coursePageAfter = await getCourseEditModePage(
    context,
    clusterUrls.origin,
    clusterUrls.courseId,
    clusterUrls.sectionId,
    "moodle-topic-course-after.html",
  );
  const sectionsAfter = extractCourseSections(coursePageAfter.doc);
  const beforeSectionIds = new Set(sectionsBefore.map((section) => section.sectionId));
  const createdSections = sectionsAfter.filter((section) => !beforeSectionIds.has(section.sectionId));

  if (createdSections.length !== 1) {
    throw new Error(
      `Expected exactly one new topic under the selected cluster, but found ${createdSections.length}.`,
    );
  }

  const createdSection = createdSections[0];
  const createdUrls: MoodleCourseSectionUrls = {
    origin: clusterUrls.origin,
    courseId: clusterUrls.courseId,
    sectionId: createdSection.sectionId,
    editUrl: buildCourseSectionEditUrl(clusterUrls.origin, createdSection.sectionId),
    viewUrl: buildCourseSectionViewUrl(
      clusterUrls.origin,
      clusterUrls.courseId,
      createdSection.sectionId,
    ),
  };
  const savedSection = await updateMoodleCourseSection(
    context,
    createdUrls,
    topicName,
    topicSummaryHtml,
  );

  return {
    courseId: clusterUrls.courseId,
    createdTopicName: savedSection.sectionName ?? topicName,
    createdTopicSectionId: createdSection.sectionId,
    createdTopicSectionNumber: createdSection.sectionNumber,
    createdTopicUrl: createdUrls.viewUrl,
    topicEditUrl: createdUrls.editUrl,
    topicSummaryHtml: savedSection.sectionSummaryHtml,
    worksheetCreateUrl: buildMoodleActivityCreateUrl(
      clusterUrls.origin,
      clusterUrls.courseId,
      createdSection.sectionNumber,
      "moeworksheets",
    ),
    pageCreateUrl: buildMoodleActivityCreateUrl(
      clusterUrls.origin,
      clusterUrls.courseId,
      createdSection.sectionNumber,
      "page",
    ),
    labelCreateUrl: buildMoodleActivityCreateUrl(
      clusterUrls.origin,
      clusterUrls.courseId,
      createdSection.sectionNumber,
      "label",
    ),
  };
}

function resolveContentPagesToDelete(
  contentPages: MoodleWorksheetContentPage[],
  input: Pick<DeleteMoodleWorksheetContentPagesInput, "contentIds" | "deleteAll">,
): MoodleWorksheetContentPage[] {
  const normalizedContentIds = normalizePositiveIntegerList(input.contentIds, "contentIds");
  const useDeleteAll = input.deleteAll === true;

  if (!useDeleteAll && normalizedContentIds.length === 0) {
    throw new Error("Provide deleteAll=true or contentIds");
  }

  if (useDeleteAll && normalizedContentIds.length > 0) {
    throw new Error("Use exactly one targeting mode: deleteAll or contentIds");
  }

  if (useDeleteAll) {
    return [...contentPages];
  }

  const byContentId = new Map(contentPages.map((contentPage) => [contentPage.contentId, contentPage]));
  const missing = normalizedContentIds.filter((value) => !byContentId.has(value));
  if (missing.length > 0) {
    throw new Error(`contentIds not found on worksheet: ${missing.join(", ")}`);
  }

  return normalizedContentIds
    .map((value) => byContentId.get(value))
    .filter((contentPage): contentPage is MoodleWorksheetContentPage => Boolean(contentPage));
}

function resolveQuestionsToDelete(
  questions: MoodleWorksheetQuestion[],
  input: Pick<
    DeleteMoodleWorksheetQuestionsInput,
    "deleteAll" | "removeIndices" | "slotIds"
  >,
): MoodleWorksheetQuestion[] {
  const normalizedRemoveIndices = normalizePositiveIntegerList(
    input.removeIndices,
    "removeIndices",
  );
  const normalizedSlotIds = normalizePositiveIntegerList(input.slotIds, "slotIds");
  const useDeleteAll = input.deleteAll === true;
  const targetingModes = [
    useDeleteAll ? "deleteAll" : null,
    normalizedRemoveIndices.length > 0 ? "removeIndices" : null,
    normalizedSlotIds.length > 0 ? "slotIds" : null,
  ].filter(Boolean);

  if (targetingModes.length === 0) {
    throw new Error("Provide deleteAll=true, removeIndices, or slotIds");
  }

  if (targetingModes.length > 1) {
    throw new Error("Use exactly one targeting mode: deleteAll, removeIndices, or slotIds");
  }

  if (useDeleteAll) {
    return [...questions];
  }

  if (normalizedRemoveIndices.length > 0) {
    const byRemoveIndex = new Map(
      questions
        .filter((question) => question.removeIndex !== null)
        .map((question) => [question.removeIndex as number, question]),
    );
    const missing = normalizedRemoveIndices.filter((value) => !byRemoveIndex.has(value));
    if (missing.length > 0) {
      throw new Error(`removeIndices not found on worksheet: ${missing.join(", ")}`);
    }

    return normalizedRemoveIndices
      .map((value) => byRemoveIndex.get(value))
      .filter((question): question is MoodleWorksheetQuestion => Boolean(question));
  }

  const bySlotId = new Map(
    questions.filter((question) => question.slotId !== null).map((question) => [question.slotId as number, question]),
  );
  const missing = normalizedSlotIds.filter((value) => !bySlotId.has(value));
  if (missing.length > 0) {
    throw new Error(`slotIds not found on worksheet: ${missing.join(", ")}`);
  }

  return normalizedSlotIds
    .map((value) => bySlotId.get(value))
    .filter((question): question is MoodleWorksheetQuestion => Boolean(question));
}

function extractQuestionRemoveLinks(doc: Document, pageUrl: string): string[] {
  return Array.from(doc.querySelectorAll("a[href*='remove='][href*='sesskey=']"))
    .map((node) => (isAnchorElement(node) ? node.href : ""))
    .filter(Boolean)
    .map((href) => new URL(href, pageUrl).toString());
}

async function deleteQuestionsBySlotIds(
  context: APIRequestContext,
  editPage: HtmlPage,
  slotIds: number[],
): Promise<void> {
  const normalizedSlotIds = normalizePositiveIntegerList(slotIds, "slotIds");
  if (normalizedSlotIds.length === 0) {
    return;
  }

  const sesskey = extractSesskey(editPage.doc, editPage.body);
  const restConfig = extractWorksheetRestConfig(editPage.doc, editPage.body, editPage.url);
  const response = await context.post(restConfig.ajaxUrl, {
    failOnStatusCode: false,
    form: {
      sesskey,
      courseid: restConfig.courseId,
      moeworksheetsid: restConfig.moeworksheetsId,
      class: "resource",
      field: "deletemultiple",
      ids: normalizedSlotIds.join(","),
    },
  });
  const body = await response.text();
  assertAuthenticatedResponse(response.url(), body);

  if (!response.ok()) {
    throw new Error(
      `Delete questions failed for slotIds=${normalizedSlotIds.join(",")} (HTTP ${response.status()})`,
    );
  }

  const restError = extractMoodleRestError(body);
  if (restError) {
    throw new Error(
      `Delete questions failed for slotIds=${normalizedSlotIds.join(",")}: ${restError}`,
    );
  }
}

function normalizeAddonPage(value: number | undefined): number {
  const normalized = Number(value ?? 1);
  if (!Number.isInteger(normalized) || normalized < 0) {
    throw new Error("addonPage must be a non-negative integer");
  }

  return normalized;
}

function buildQuestionEditorUrl(params: {
  addonPage: number;
  category: string;
  cmid: string;
  courseId: string;
  origin: string;
  questionType: string;
}): string {
  const editorUrl = new URL("/question/bank/editquestion/question.php", params.origin);
  editorUrl.searchParams.set("courseid", params.courseId);
  editorUrl.searchParams.set("category", params.category);
  editorUrl.searchParams.set("cmid", params.cmid);
  editorUrl.searchParams.set(
    "returnurl",
    `/mod/moeworksheets/edit.php?cmid=${params.cmid}&addonpage=${params.addonPage}`,
  );
  editorUrl.searchParams.set("appendqnumstring", "addquestion");
  editorUrl.searchParams.set("qtype", params.questionType);
  return editorUrl.toString();
}

function findQuestionEditorForm(doc: Document): HTMLFormElement | null {
  const form = doc.querySelector("form#mform1, form[action*='question.php']");
  return isFormElement(form) ? form : null;
}

function findSubmitControl(
  form: HTMLFormElement,
  names: string[],
): ExtractedForm["submitButton"] {
  for (const name of names) {
    const control = form.querySelector(`input[name='${name}'], button[name='${name}']`);

    if (isInputElement(control)) {
      return {
        name,
        value: control.value || "1",
      };
    }

    if (isButtonElement(control)) {
      return {
        name,
        value: control.getAttribute("value") ?? control.textContent?.trim() ?? "1",
      };
    }
  }

  return null;
}

function applyFormFieldValues(
  fields: Record<string, string>,
  fieldValues: Record<string, CreateMoodleWorksheetQuestionFieldValue> | undefined,
): void {
  if (!fieldValues) {
    return;
  }

  for (const [key, rawValue] of Object.entries(fieldValues)) {
    const name = key.trim();
    if (!name) {
      continue;
    }

    if (rawValue === null || rawValue === false) {
      delete fields[name];
      continue;
    }

    if (rawValue === true) {
      fields[name] = fields[name] || "1";
      continue;
    }

    fields[name] = String(rawValue);
  }
}

function findCreatedWorksheetQuestions(
  beforeQuestions: MoodleWorksheetQuestion[],
  afterQuestions: MoodleWorksheetQuestion[],
): MoodleWorksheetQuestion[] {
  const beforeSlotIds = new Set(
    beforeQuestions
      .map((question) => question.slotId)
      .filter((slotId): slotId is number => Number.isInteger(slotId) && (slotId as number) > 0),
  );

  const byNewSlotId = afterQuestions.filter(
    (question) => question.slotId !== null && !beforeSlotIds.has(question.slotId),
  );
  if (byNewSlotId.length > 0) {
    return byNewSlotId;
  }

  if (afterQuestions.length > beforeQuestions.length) {
    return afterQuestions.slice(beforeQuestions.length);
  }

  return [];
}

async function createQuestionInWorksheet(
  context: APIRequestContext,
  urls: DerivedUrls,
  input: Omit<CreateMoodleWorksheetQuestionInput, "cookieHeader" | "worksheetUrl">,
): Promise<CreateMoodleWorksheetQuestionResult> {
  const addonPage = normalizeAddonPage(input.addonPage);
  const beforeEditPage = await getHtmlPage(
    context,
    urls.editUrl,
    "Worksheet edit page",
    "moodle-create-question-before.html",
  );
  const beforeQuestions = extractWorksheetQuestions(beforeEditPage.doc, beforeEditPage.url);
  const category = extractWorksheetQuestionCategory(beforeEditPage.doc, beforeEditPage.url);
  const { courseId } = extractWorksheetRestConfig(
    beforeEditPage.doc,
    beforeEditPage.body,
    beforeEditPage.url,
  );
  const editorUrl = buildQuestionEditorUrl({
    origin: urls.origin,
    cmid: urls.cmid,
    courseId,
    category,
    addonPage,
    questionType: input.questionType,
  });
  const editorPage = await getHtmlPage(
    context,
    editorUrl,
    "Question editor page",
    "moodle-create-question-editor.html",
  );
  const editorForm = findQuestionEditorForm(editorPage.doc);
  if (!editorForm) {
    throw new Error("Could not locate Moodle question editor form");
  }

  const extracted = extractFormDefinition(editorForm, editorPage.url);
  const submitButton = findSubmitControl(editorForm, ["submitbutton", "updatebutton"]);
  if (!submitButton?.name) {
    throw new Error("Could not locate Moodle question submit button");
  }

  const formBody: Record<string, string> = {
    ...extracted.fields,
    name: input.questionName,
  };
  if (input.questionText !== undefined) {
    formBody["questiontext[text]"] = String(input.questionText);
  }
  if (input.defaultMark !== undefined) {
    formBody.defaultmark = String(input.defaultMark);
  }
  applyFormFieldValues(formBody, input.fieldValues);
  formBody[submitButton.name] = submitButton.value || "1";

  const createResponse = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: editorPage.url,
    },
    data: new URLSearchParams(formBody).toString(),
  });
  const submitPage = await readHtmlResponse(
    createResponse,
    "Create question submit",
    "moodle-create-question-submit.html",
  );

  if (submitPage.url.includes("/question/bank/editquestion/question.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    throw new Error(formError || "Moodle kept the question editor open after submit");
  }

  const afterEditPage = await getHtmlPage(
    context,
    urls.editUrl,
    "Final worksheet edit page",
    "moodle-create-question-after.html",
  );
  const questions = extractWorksheetQuestions(afterEditPage.doc, afterEditPage.url);
  const createdQuestions = findCreatedWorksheetQuestions(beforeQuestions, questions);
  if (createdQuestions.length === 0) {
    throw new Error("Create question completed without adding a new worksheet slot");
  }

  return {
    cmid: urls.cmid,
    editUrl: urls.editUrl,
    editorUrl,
    questionType: input.questionType,
    beforeQuestionCount: beforeQuestions.length,
    afterQuestionCount: questions.length,
    createdQuestions,
    questions,
  };
}

function extractQuestionBankRows(doc: Document): QuestionBankRow[] {
  return Array.from(doc.querySelectorAll("input[type='checkbox'][name^='q']"))
    .map((checkbox) => {
      if (!isInputElement(checkbox)) {
        return null;
      }

      const fieldName = checkbox.getAttribute("name") ?? "";
      if (!/^q\d+$/.test(fieldName)) {
        return null;
      }

      const row = checkbox.closest("tr");
      const rowName =
        row
          ?.querySelector(".qnameidnumbertags a, .qnameidnumbertags, .questionname")
          ?.textContent?.trim() ?? "";

      return {
        fieldName,
        qid: Number(fieldName.slice(1)),
        rowName,
        normalizedName: normalizeQuestionName(rowName),
      };
    })
    .filter((entry): entry is QuestionBankRow => entry !== null);
}

function selectQuestionsInModuleOrder(
  moduleQuestions: ParsedModuleQuestion[],
  bankRows: QuestionBankRow[],
  relaxedMatching = false,
): {
  missing: string[];
  selected: SelectedQuestion[];
} {
  const byExactName = new Map<string, QuestionBankRow[]>();

  for (const row of bankRows) {
    const normalized = normalizeQuestionName(row.normalizedName);
    const existing = byExactName.get(normalized) ?? [];
    existing.push(row);
    existing.sort((left, right) => right.qid - left.qid);
    byExactName.set(normalized, existing);
  }

  const usedQids = new Set<number>();
  const selectedByIndex: Array<SelectedQuestion | null> = new Array(moduleQuestions.length).fill(null);
  const unresolved: Array<{
    index: number;
    moduleQuestion: ParsedModuleQuestion;
  }> = [];

  for (const [index, moduleQuestion] of moduleQuestions.entries()) {
    const target = normalizeQuestionName(moduleQuestion.normalizedName);
    let picked = (byExactName.get(target) ?? []).find((row) => !usedQids.has(row.qid));

    if (!picked) {
      picked = bankRows
        .filter((row) => !usedQids.has(row.qid))
        .find((row) => {
          const source = normalizeQuestionName(row.normalizedName);
          return source.includes(target) || target.includes(source);
        });
    }

    if (!picked) {
      const targetPrefix = extractQuestionOrderPrefix(moduleQuestion.rawName);
      if (targetPrefix) {
        picked = bankRows
          .filter((row) => !usedQids.has(row.qid))
          .filter((row) => extractQuestionOrderPrefix(row.rowName) === targetPrefix)
          .sort((left, right) => right.qid - left.qid)[0];
      }
    }

    if (!picked) {
      unresolved.push({
        index,
        moduleQuestion,
      });
      continue;
    }

    usedQids.add(picked.qid);
    selectedByIndex[index] = {
      rawName: moduleQuestion.rawName,
      pageNumber: moduleQuestion.pageNumber,
      fieldName: picked.fieldName,
      qid: picked.qid,
      bankName: picked.rowName,
    };
  }

  if (unresolved.length > 0) {
    const remainingRowsInOrder = bankRows.filter((row) => !usedQids.has(row.qid));
    if (remainingRowsInOrder.length === unresolved.length) {
      for (let index = 0; index < unresolved.length; index += 1) {
        const unresolvedEntry = unresolved[index];
        const fallbackRow = remainingRowsInOrder[index];
        if (!unresolvedEntry || !fallbackRow) {
          continue;
        }

        usedQids.add(fallbackRow.qid);
        selectedByIndex[unresolvedEntry.index] = {
          rawName: unresolvedEntry.moduleQuestion.rawName,
          pageNumber: unresolvedEntry.moduleQuestion.pageNumber,
          fieldName: fallbackRow.fieldName,
          qid: fallbackRow.qid,
          bankName: fallbackRow.rowName,
        };
      }

      unresolved.splice(0, unresolved.length);
    }
  }

  if (relaxedMatching && unresolved.length > 0) {
    // Keep unmatched questions in module order, but prefer the newest imported qids
    // because the category may already contain older duplicates from previous syncs.
    const fallbackRows = bankRows
      .filter((row) => !usedQids.has(row.qid))
      .sort((left, right) => right.qid - left.qid);

    const fillCount = Math.min(unresolved.length, fallbackRows.length);
    for (let index = 0; index < fillCount; index += 1) {
      const unresolvedEntry = unresolved[index];
      const fallbackRow = fallbackRows[index];
      if (!unresolvedEntry || !fallbackRow) {
        continue;
      }

      usedQids.add(fallbackRow.qid);
      selectedByIndex[unresolvedEntry.index] = {
        rawName: unresolvedEntry.moduleQuestion.rawName,
        pageNumber: unresolvedEntry.moduleQuestion.pageNumber,
        fieldName: fallbackRow.fieldName,
        qid: fallbackRow.qid,
        bankName: fallbackRow.rowName,
      };
    }

    unresolved.splice(0, fillCount);
  }

  return {
    selected: selectedByIndex.filter((entry): entry is SelectedQuestion => entry !== null),
    missing: unresolved.map((entry) => entry.moduleQuestion.rawName),
  };
}

function buildStorageStateFromCookieHeader(
  origin: string,
  cookieHeader: string,
): PlaywrightStorageState {
  const hostname = new URL(origin).hostname;
  const secure = origin.startsWith("https://");
  const parsedCookies = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map<PlaywrightStorageState["cookies"][number] | null>((part) => {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex <= 0) {
        return null;
      }

      const name = part.slice(0, separatorIndex).trim();
      const value = part.slice(separatorIndex + 1).trim();
      if (!name) {
        return null;
      }

      return {
        name,
        value,
        domain: hostname,
        path: "/",
        expires: -1,
        httpOnly: false,
        secure,
        sameSite: "Lax" as const,
      };
    })
    .filter(
      (
        cookie,
      ): cookie is PlaywrightStorageState["cookies"][number] => cookie !== null,
    );

  return {
    cookies: parsedCookies,
    origins: [],
  };
}

function resolveRequestStorageStateCandidates(
  origin: string,
  cookieHeader?: string,
  authStorageState?: PlaywrightStorageState,
  allowConfiguredFallback = true,
): Array<string | PlaywrightStorageState> {
  const candidates: Array<string | PlaywrightStorageState> = [];
  if (authStorageState) {
    candidates.push(authStorageState);
  }

  const rawRequestCookieHeader = cookieHeader?.trim() ?? "";
  if (rawRequestCookieHeader) {
    candidates.push(buildStorageStateFromCookieHeader(origin, rawRequestCookieHeader));
  }

  if (!allowConfiguredFallback) {
    return candidates;
  }

  const rawEnvCookieHeader = COOKIE_HEADER_ENV;
  if (rawEnvCookieHeader && rawEnvCookieHeader !== rawRequestCookieHeader) {
    candidates.push(buildStorageStateFromCookieHeader(origin, rawEnvCookieHeader));
  }

  const persistedStorageStatePath = resolveExistingPersistedStorageStatePath();
  if (persistedStorageStatePath) {
    candidates.push(persistedStorageStatePath);
  }

  return candidates;
}

async function safeGotoWithRetries(
  page: Page,
  url: string,
  label: string,
): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
      return;
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(900);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} navigation failed`);
}

async function isBrowserLoginPage(
  page: Page,
): Promise<boolean> {
  const currentUrl = page.url();
  if (currentUrl.includes("lgn.edu.gov.il/nidp/")) {
    return true;
  }

  const hasUsername = (await page.locator("#userName").count()) > 0;
  const hasPassword = (await page.locator("#password").count()) > 0;
  return hasUsername && hasPassword;
}

async function loginInBrowserIfNeeded(
  page: Page,
  credentials: MoodleCredentials,
): Promise<void> {
  if (!(await isBrowserLoginPage(page))) {
    return;
  }

  await page.locator("#userName").fill(credentials.username);
  await page.evaluate(() => {
    const passwordInput = document.querySelector("#password");
    if (passwordInput instanceof HTMLInputElement) {
      passwordInput.removeAttribute("readonly");
    }
  });
  await page.locator("#password").fill(credentials.password);
  await page.locator("button[type='submit']").first().click();
  await page.waitForLoadState("domcontentloaded", { timeout: 120_000 });
  await page.waitForTimeout(900);

  if (isGeneralSsoErrorUrl(page.url())) {
    throw new Error(
      "SSO returned GeneralError after login. Refresh Moodle credentials or run one manual login to renew the session.",
    );
  }
}

async function isAuthenticatedMoodleBrowserPage(
  page: Page,
  expectedOrigin: string,
): Promise<boolean> {
  let currentOrigin = "";
  try {
    currentOrigin = new URL(page.url()).origin;
  } catch {
    return false;
  }
  if (currentOrigin !== expectedOrigin || await isBrowserLoginPage(page)) {
    return false;
  }

  const hasMoodlePage = (await page.locator("body[id^='page-'], #page-wrapper").count()) > 0;
  const hasSessionKey = (await page.locator("input[name='sesskey'], a[href*='sesskey=']").count()) > 0;
  return hasMoodlePage && hasSessionKey;
}

async function assertBrowserMoodleReachable(page: Page): Promise<void> {
  if (isMoodleCloudErrorResponse(await page.content())) {
    throw new Error(
      "Moodle is not reachable from this server egress. Configure MOODLE_PROXY_SERVER with an allowed network route.",
    );
  }
}

async function refreshAuthenticatedStorageState(
  targetUrl: string,
  credentials?: MoodleCredentials,
  options: {
    allowConfiguredFallback?: boolean;
    persist?: boolean;
  } = {},
): Promise<string | PlaywrightStorageState | null> {
  const resolvedCredentials = resolveAutomatedMoodleCredentials(
    credentials,
    options.allowConfiguredFallback ?? true,
  );
  if (!resolvedCredentials) {
    return null;
  }

  const executablePath = resolveMoodleBrowserExecutablePath();
  const proxy = resolveMoodleProxy();
  const targetOrigin = assertAllowedMoodleUrl(targetUrl).origin;
  const browser = await chromium.launch({
    headless: HTTP_LOGIN_HEADLESS,
    ...(executablePath ? { executablePath } : {}),
    ...(proxy ? { proxy } : {}),
  });

  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
    });

    try {
      const page = await context.newPage();
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await safeGotoWithRetries(page, targetUrl, "moodle auth bootstrap");
        await assertBrowserMoodleReachable(page);
        await loginInBrowserIfNeeded(page, resolvedCredentials);
        if (
          !isGeneralSsoErrorUrl(page.url())
          && await isAuthenticatedMoodleBrowserPage(page, targetOrigin)
        ) {
          if (options.persist ?? true) {
            const storageStatePath = resolvePersistedStorageStatePath();
            ensureDirectory(path.dirname(storageStatePath));
            await context.storageState({ path: storageStatePath });
            return storageStatePath;
          }

          return await context.storageState() as PlaywrightStorageState;
        }

        await page.waitForTimeout(1000);
      }
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }

  throw new Error(`Could not refresh authenticated Moodle session for ${targetUrl}`);
}

async function hasAuthenticatedSession(
  context: APIRequestContext,
  probeUrl: string,
): Promise<boolean> {
  const response = await context.get(probeUrl, {
    failOnStatusCode: false,
    maxRedirects: 10,
  });
  const body = await response.text();
  const responseUrl = response.url();
  const expectedOrigin = assertAllowedMoodleUrl(probeUrl).origin;

  return (
    response.ok()
    && !isGeneralSsoErrorUrl(responseUrl)
    && isAuthenticatedMoodleHtml(responseUrl, body, expectedOrigin)
  );
}

async function createAuthenticatedRequestContext(
  origin: string,
  cookieHeader?: string,
  authProbeUrl?: string,
  authOptions: {
    allowConfiguredFallback?: boolean;
    credentials?: MoodleCredentials;
    storageState?: PlaywrightStorageState;
  } = {},
): Promise<APIRequestContext> {
  const allowedOrigin = assertAllowedMoodleUrl(origin).origin;
  const probeUrl = authProbeUrl?.trim() || origin;
  assertAllowedMoodleUrl(probeUrl);
  const allowConfiguredFallback = authOptions.allowConfiguredFallback ?? true;
  const credentials = resolveAutomatedMoodleCredentials(
    authOptions.credentials,
    allowConfiguredFallback,
  );
  const storageStateCandidates = resolveRequestStorageStateCandidates(
    allowedOrigin,
    cookieHeader,
    authOptions.storageState,
    allowConfiguredFallback,
  );
  const proxy = resolveMoodleProxy();

  if (storageStateCandidates.length === 0 && !credentials) {
    throw new Error(
      "HTTP-only Moodle sync requires MOODLE_STORAGE_STATE_PATH or MOODLE_COOKIE_HEADER. To self-heal expired sessions, also configure MOODLE_USERNAME / MOODLE_PASSWORD.",
    );
  }

  for (const storageState of storageStateCandidates) {
    const context = await request.newContext({
      ignoreHTTPSErrors: true,
      storageState,
      timeout: MOODLE_REQUEST_TIMEOUT_MS,
      ...(proxy ? { proxy } : {}),
    });

    const isAuthenticated = await hasAuthenticatedSession(context, probeUrl);
    if (isAuthenticated) {
      return context;
    }

    await context.dispose();
  }

  if (!credentials) {
    throw new Error(
      "HTTP-only Moodle sync needs an authenticated session. Configure MOODLE_STORAGE_STATE_PATH or MOODLE_COOKIE_HEADER, or set MOODLE_USERNAME / MOODLE_PASSWORD for automatic session refresh.",
    );
  }

  const refreshedStorageState = await refreshAuthenticatedStorageState(
    probeUrl,
    credentials,
    {
      allowConfiguredFallback,
      persist: allowConfiguredFallback,
    },
  );
  if (!refreshedStorageState) {
    throw new Error("Failed to refresh authenticated Moodle session.");
  }

  const refreshedContext = await request.newContext({
    ignoreHTTPSErrors: true,
    storageState: refreshedStorageState,
    timeout: MOODLE_REQUEST_TIMEOUT_MS,
    ...(proxy ? { proxy } : {}),
  });

  const authenticatedAfterRefresh = await hasAuthenticatedSession(refreshedContext, probeUrl);
  if (!authenticatedAfterRefresh) {
    await refreshedContext.dispose();
    throw new Error("HTTP-only Moodle sync could not refresh the Moodle session automatically.");
  }

  return refreshedContext;
}

async function maybeSaveStorageState(context: APIRequestContext): Promise<void> {
  const resolvedStorageStatePath = resolvePersistedStorageStatePath();
  ensureDirectory(path.dirname(resolvedStorageStatePath));
  await context.storageState({ path: resolvedStorageStatePath });
}

async function uploadImportFileViaFilePicker(
  context: APIRequestContext,
  importPage: HtmlPage,
  fileFieldName: string,
  moduleXml: string,
): Promise<void> {
  const pickerConfig = extractImportFilePickerConfig(importPage.body, fileFieldName);
  if (!pickerConfig) {
    throw new Error("Import file picker config not found");
  }

  const sesskey = extractSesskey(importPage.doc, importPage.body);
  const boundary = `----CodexBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const multipartBody = buildMultipartRequestBody(
    [
      {
        name: "repo_upload_file",
        fileName: "module.xml",
        contentType: "text/xml",
        value: Buffer.from(moduleXml, "utf8"),
      },
      { name: "title", value: "" },
      { name: "author", value: pickerConfig.author },
      { name: "license", value: pickerConfig.defaultLicense },
      { name: "itemid", value: pickerConfig.itemId },
      { name: "repo_id", value: pickerConfig.uploadRepositoryId },
      { name: "p", value: "" },
      { name: "page", value: "" },
      { name: "env", value: pickerConfig.env },
      { name: "sesskey", value: sesskey },
      { name: "client_id", value: pickerConfig.clientId },
      { name: "itemid", value: pickerConfig.itemId },
      { name: "maxbytes", value: pickerConfig.maxBytes },
      { name: "areamaxbytes", value: pickerConfig.areaMaxBytes },
      { name: "ctx_id", value: pickerConfig.contextId },
      { name: "savepath", value: "/" },
    ],
    boundary,
  );

  const response = await context.post(
    new URL("/repository/repository_ajax.php?action=upload", importPage.url).toString(),
    {
      failOnStatusCode: false,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        origin: new URL(importPage.url).origin,
        referer: importPage.url,
      },
      data: multipartBody,
    },
  );
  const body = await response.text();
  assertAuthenticatedResponse(response.url(), body);

  if (!response.ok()) {
    throw new Error(`Question import upload failed (HTTP ${response.status()})`);
  }

  const contentType = response.headers()["content-type"] ?? "";
  if (contentType.includes("application/json") || body.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as {
        error?: string;
        file?: string;
        id?: number | string;
        warning?: string;
      };
      if (parsed.error?.trim()) {
        throw new Error(parsed.error.trim());
      }
      if (parsed.warning?.trim()) {
        throw new Error(parsed.warning.trim());
      }
      if (String(parsed.id ?? "").trim() !== pickerConfig.itemId) {
        throw new Error("File picker upload returned a different draft item id");
      }
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
    }
  }
}

async function submitImportForm(
  context: APIRequestContext,
  importPage: HtmlPage,
  moduleXml: string,
): Promise<HtmlPage> {
  const mainForm = findImportMainForm(importPage.doc);
  if (!mainForm) {
    throw new Error("Question import form not found");
  }

  const extracted = extractFormDefinition(mainForm, importPage.url);
  ensureXmlFormatSelected(mainForm, extracted.fields);

  const directFileInput = findDirectImportFileInput(mainForm);
  let response: APIResponse;

  if (directFileInput?.name) {
    const multipart: Record<
      string,
      | string
      | number
      | boolean
      | {
          buffer: Buffer;
          mimeType: string;
          name: string;
        }
    > = {
      ...extracted.fields,
      [directFileInput.name]: {
        name: "module.xml",
        mimeType: "text/xml",
        buffer: Buffer.from(moduleXml, "utf8"),
      },
    };
    appendSubmitButton(multipart as Record<string, string>, extracted.submitButton);

    response = await context.post(extracted.actionUrl, {
      failOnStatusCode: false,
      multipart,
    });
  } else {
    const pickerFieldName =
      Object.keys(extracted.fields).find((fieldName) => {
        const buttonName = `${fieldName}choose`;
        return (
          importPage.doc.querySelector(`input[name="${buttonName}"]`) !== null &&
          importPage.doc.querySelector(`input[name="${fieldName}"]`) !== null
        );
      }) ?? "newfile";

    if (!extractImportFilePickerConfig(importPage.body, pickerFieldName)) {
      throw new Error(
        "HTTP-only Moodle sync could not locate a file upload form on the import page.",
      );
    }

    await uploadImportFileViaFilePicker(context, importPage, pickerFieldName, moduleXml);
    appendSubmitButton(extracted.fields, extracted.submitButton);

    response = await context.post(extracted.actionUrl, {
      failOnStatusCode: false,
      form: extracted.fields,
    });
  }

  const firstResult = await readHtmlResponse(response, "Question import submit", "moodle-import-result.html");

  if (
    firstResult.url.includes("/importquestions/import.php") &&
    firstResult.doc.querySelector("input[name='submitbutton'], button[type='submit']")
  ) {
    const confirmForm = findImportMainForm(firstResult.doc);
    if (!confirmForm) {
      return firstResult;
    }

    const confirmFields = extractFormDefinition(confirmForm, firstResult.url);
    appendSubmitButton(confirmFields.fields, confirmFields.submitButton);
    const confirmResponse = await context.post(confirmFields.actionUrl, {
      failOnStatusCode: false,
      form: confirmFields.fields,
    });
    return readHtmlResponse(confirmResponse, "Question import confirm", "moodle-import-confirm.html");
  }

  return firstResult;
}

async function importModuleXml(
  context: APIRequestContext,
  urls: DerivedUrls,
  moduleXml: string,
): Promise<HtmlPage> {
  const importPage = await getHtmlPage(
    context,
    urls.importUrl,
    "Question import page",
    "moodle-import-page.html",
  );
  return submitImportForm(context, importPage, moduleXml);
}

function buildQuestionBankPageUrl(urls: DerivedUrls, catValue: string): string {
  return `${urls.questionBankUrl}&cat=${encodeURIComponent(catValue)}&qpage=0&qperpage=1000`;
}

async function loadQuestionBankPage(
  context: APIRequestContext,
  urls: DerivedUrls,
  catValue: string,
  artifactFileName?: string,
): Promise<HtmlPage> {
  return getHtmlPage(
    context,
    buildQuestionBankPageUrl(urls, catValue),
    "Question bank page",
    artifactFileName,
  );
}

async function fetchQuestionBankRows(
  context: APIRequestContext,
  urls: DerivedUrls,
  catValue: string,
  allowEmpty = false,
): Promise<QuestionBankRow[]> {
  const page = await loadQuestionBankPage(
    context,
    urls,
    catValue,
    "moodle-question-bank.html",
  );
  const rows = extractQuestionBankRows(page.doc);

  if (rows.length === 0 && !allowEmpty) {
    throw new Error(`No question rows found in category '${catValue}'.`);
  }

  return rows;
}

function findQuestionBankSubmitForm(doc: Document): HTMLFormElement | null {
  const form =
    doc.querySelector("form#questionsubmit") ??
    doc.querySelector("form[action*='/question/edit.php']");
  return isFormElement(form) ? form : null;
}

function extractQuestionBankBulkMoveActionUrl(doc: Document, pageUrl: string): string {
  const control =
    doc.querySelector(
      "input[name='move'][form='questionsubmit'][formaction*='/question/bank/bulkmove/move.php']",
    ) ??
    doc.querySelector(
      "button[name='move'][form='questionsubmit'][formaction*='/question/bank/bulkmove/move.php']",
    ) ??
    doc.querySelector("input[name='move'][formaction*='/question/bank/bulkmove/move.php']") ??
    doc.querySelector("button[name='move'][formaction*='/question/bank/bulkmove/move.php']");

  if (isInputElement(control) || isButtonElement(control)) {
    const action = control.getAttribute("formaction")?.trim() ?? "";
    if (action) {
      return new URL(action, pageUrl).toString();
    }
  }

  throw new Error("Could not locate Moodle question bank bulk move action");
}

function findQuestionBankBulkMoveForm(
  doc: Document,
  targetCategoryValue: string,
): HTMLFormElement | null {
  const forms = Array.from(doc.querySelectorAll("form")).filter(isFormElement);

  return (
    forms.find((form) =>
      Array.from(form.querySelectorAll("select[name]")).some((selectNode) => {
        if (!isSelectElement(selectNode)) {
          return false;
        }
        return Array.from(selectNode.options).some(
          (option) => (option.value ?? "").trim() === targetCategoryValue,
        );
      }),
    ) ??
    forms.find((form) => form.querySelector("select[name], input[name*='category'], input[name='cat']")) ??
    null
  );
}

function applyBulkMoveTargetCategory(
  form: HTMLFormElement,
  fields: Record<string, string>,
  targetCategoryValue: string,
): void {
  const selects = Array.from(form.querySelectorAll("select[name]")).filter(isSelectElement);
  for (const select of selects) {
    const matchesTarget = Array.from(select.options).some(
      (option) => (option.value ?? "").trim() === targetCategoryValue,
    );
    if (!matchesTarget) {
      continue;
    }

    fields[select.name] = targetCategoryValue;
    return;
  }

  const fallbackFieldName = Object.keys(fields).find((name) => /cat|category/i.test(name));
  if (fallbackFieldName) {
    fields[fallbackFieldName] = targetCategoryValue;
    return;
  }

  throw new Error("Could not locate target category field on bulk move form");
}

async function moveQuestionBankRowBatchToCategory(
  context: APIRequestContext,
  urls: DerivedUrls,
  sourceCategoryValue: string,
  targetCategoryValue: string,
  qids: number[],
): Promise<void> {
  const uniqueQids = Array.from(
    new Set(qids.filter((qid) => Number.isInteger(qid) && qid > 0)),
  );

  if (uniqueQids.length === 0 || sourceCategoryValue === targetCategoryValue) {
    return;
  }

  const sourcePage = await loadQuestionBankPage(context, urls, sourceCategoryValue);
  const submitForm = findQuestionBankSubmitForm(sourcePage.doc);
  if (!submitForm) {
    throw new Error("Could not locate question bank selection form");
  }

  const extracted = extractFormDefinition(submitForm, sourcePage.url);
  const moveActionUrl = extractQuestionBankBulkMoveActionUrl(sourcePage.doc, sourcePage.url);
  const launchBody: Record<string, string> = {
    ...extracted.fields,
    move: "1",
  };
  for (const qid of uniqueQids) {
    launchBody[`q${qid}`] = "1";
  }

  const movePageResponse = await context.post(moveActionUrl, {
    failOnStatusCode: false,
    form: launchBody,
  });
  const movePage = await readHtmlResponse(
    movePageResponse,
    "Question bank bulk move page",
    "moodle-question-bank-bulk-move.html",
  );

  const moveForm = findQuestionBankBulkMoveForm(movePage.doc, targetCategoryValue);
  if (!moveForm) {
    throw new Error("Could not locate Moodle question bank bulk move form");
  }

  const moveFields = extractFormDefinition(moveForm, movePage.url);
  applyBulkMoveTargetCategory(moveForm, moveFields.fields, targetCategoryValue);
  const moveSubmit =
    findSubmitControl(moveForm, ["move", "submitbutton", "confirm", "savechanges"]) ??
    moveFields.submitButton;
  appendSubmitButton(moveFields.fields, moveSubmit);

  const confirmResponse = await context.post(moveFields.actionUrl, {
    failOnStatusCode: false,
    form: moveFields.fields,
  });
  const confirmBody = await confirmResponse.text();
  const confirmUrl = confirmResponse.url();
  assertAuthenticatedResponse(confirmUrl, confirmBody);

  if (!confirmResponse.ok()) {
    writeHtmlArtifact("moodle-question-bank-bulk-move-submit.failed.html", confirmBody);
    ensureDirectory(ARTIFACT_DIR);
    writeFileSync(
      path.join(ARTIFACT_DIR, "moodle-question-bank-bulk-move-submit.failed.json"),
      JSON.stringify(
        {
          actionUrl: moveFields.actionUrl,
          fields: moveFields.fields,
          finalUrl: confirmUrl,
          sourceCategoryValue,
          status: confirmResponse.status(),
          targetCategoryValue,
        },
        null,
        2,
      ),
      "utf8",
    );
    throw new Error(
      `Question bank bulk move submit failed (HTTP ${confirmResponse.status()}) at ${confirmUrl}`,
    );
  }

  writeHtmlArtifact("moodle-question-bank-bulk-move-submit.html", confirmBody);

  const targetRows = await fetchQuestionBankRows(context, urls, targetCategoryValue);
  const targetQids = new Set(targetRows.map((row) => row.qid));
  const missingQids = uniqueQids.filter((qid) => !targetQids.has(qid));
  if (missingQids.length > 0) {
    throw new Error(
      `Question bank bulk move failed. Missing moved questions in target category: ${missingQids.join(", ")}`,
    );
  }
}

async function moveQuestionBankRowsToCategory(
  context: APIRequestContext,
  urls: DerivedUrls,
  sourceCategoryValue: string,
  targetCategoryValue: string,
  qids: number[],
): Promise<void> {
  const uniqueQids = Array.from(
    new Set(qids.filter((qid) => Number.isInteger(qid) && qid > 0)),
  );

  // Moodle places every selected question id in the confirmation URL. Large
  // selections can be rejected by the web server before Moodle handles them.
  const batchSize = 8;
  for (let index = 0; index < uniqueQids.length; index += batchSize) {
    await moveQuestionBankRowBatchToCategory(
      context,
      urls,
      sourceCategoryValue,
      targetCategoryValue,
      uniqueQids.slice(index, index + batchSize),
    );
  }
}

async function clearExistingQuestions(
  context: APIRequestContext,
  urls: DerivedUrls,
): Promise<number> {
  let removed = 0;

  for (let cycle = 0; cycle < 80; cycle += 1) {
    const editPage = await getHtmlPage(context, urls.editUrl, "Worksheet edit page");
    const questions = extractWorksheetQuestions(editPage.doc, editPage.url);
    const slotIds = questions
      .map((question) => question.slotId)
      .filter((slotId): slotId is number => Number.isInteger(slotId) && (slotId as number) > 0);

    if (slotIds.length === 0) {
      break;
    }

    await deleteQuestionsBySlotIds(context, editPage, slotIds);
    removed += slotIds.length;
  }

  return removed;
}

async function loadWorksheetContentPages(
  context: APIRequestContext,
  urls: DerivedUrls,
  artifactFileName?: string,
): Promise<{
  contentListPage: HtmlPage;
  contentPages: MoodleWorksheetContentPage[];
}> {
  const contentListPage = await getHtmlPage(
    context,
    urls.contentListUrl,
    "Worksheet content list page",
    artifactFileName,
  );
  const summaries = extractContentPageSummaries(contentListPage.doc, contentListPage.url);
  const contentPages: MoodleWorksheetContentPage[] = [];

  for (const summary of summaries) {
    const editPage = await getHtmlPage(
      context,
      summary.editUrl,
      `Content edit page ${summary.contentId}`,
    );
    contentPages.push(extractContentPageDetails(editPage.doc, summary));
  }

  return {
    contentListPage,
    contentPages,
  };
}

async function loadWorksheetContentPageSummaries(
  context: APIRequestContext,
  urls: DerivedUrls,
  artifactFileName?: string,
): Promise<{
  contentListPage: HtmlPage;
  contentPageSummaries: ContentPageSummary[];
}> {
  const contentListPage = await getHtmlPage(
    context,
    urls.contentListUrl,
    "Worksheet content list page",
    artifactFileName,
  );

  return {
    contentListPage,
    contentPageSummaries: extractContentPageSummaries(contentListPage.doc, contentListPage.url),
  };
}

async function postDeleteContentPage(
  context: APIRequestContext,
  urls: DerivedUrls,
  contentId: number,
  sesskey: string,
): Promise<void> {
  const postUrl = new URL("/mod/moeworksheets/additionalcontentlist.php", urls.origin).toString();
  const response = await context.post(postUrl, {
    failOnStatusCode: false,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      origin: urls.origin,
      referer: urls.contentListUrl,
    },
    form: {
      cmid: urls.cmid,
      action: "delete",
      id: String(contentId),
      sesskey,
      _qf__mod_moeworksheets_form_delete_content: "1",
      mform_isexpanded_id_fromheader: "1",
      submitbutton: "1",
    },
  });
  const body = await response.text();
  assertAuthenticatedResponse(response.url(), body);

  if (!response.ok()) {
    throw new Error(`Delete content failed for id=${contentId} (HTTP ${response.status()})`);
  }
}

async function clearExistingContentPages(
  context: APIRequestContext,
  urls: DerivedUrls,
): Promise<{
  deletedCount: number;
  remainingContentPages: ContentPageSummary[];
}> {
  const { contentListPage, contentPageSummaries } = await loadWorksheetContentPageSummaries(
    context,
    urls,
    "moodle-full-sync-content-before.html",
  );

  if (contentPageSummaries.length === 0) {
    return {
      deletedCount: 0,
      remainingContentPages: [],
    };
  }

  const sesskey = extractSesskey(contentListPage.doc, contentListPage.body);
  for (const target of contentPageSummaries) {
    await postDeleteContentPage(context, urls, target.contentId, sesskey);
  }

  const { contentPageSummaries: remainingContentPages } = await loadWorksheetContentPageSummaries(
    context,
    urls,
    "moodle-full-sync-content-after-delete.html",
  );

  return {
    deletedCount: contentPageSummaries.length,
    remainingContentPages,
  };
}

async function createWorksheetContentPages(
  context: APIRequestContext,
  urls: DerivedUrls,
  contentPages: Array<{
    contentHtml: string;
    contentName: string;
    contentType: string;
    pageNumber: number | null;
  }>,
  connectPages = true,
): Promise<{
  beforeContentCount: number;
  createdContentPages: Array<{
    contentId: number;
    contentName: string;
    pageNumber: number | null;
  }>;
  finalContentPages: ContentPageSummary[];
}> {
  const createdContentPages: Array<{
    contentId: number;
    contentName: string;
    pageNumber: number | null;
  }> = [];

  if (contentPages.length === 0) {
    return {
      beforeContentCount: 0,
      createdContentPages,
      finalContentPages: [],
    };
  }

  let { contentListPage, contentPageSummaries } = await loadWorksheetContentPageSummaries(
    context,
    urls,
    "moodle-full-sync-content-after-create-source.html",
  );
  const beforeContentCount = contentPageSummaries.length;

  for (const [index, contentPage] of contentPages.entries()) {
    const editorUrl = extractContentPageCreateUrl(contentListPage.doc, contentListPage.url);
    const editorPage = await getHtmlPage(
      context,
      editorUrl,
      `Create content page editor ${index + 1}`,
    );
    const editorForm = findContentEditForm(editorPage.doc);
    if (!editorForm) {
      throw new Error("Could not locate content page edit form");
    }

    const extracted = extractFormDefinition(editorForm, editorPage.url);
    const formBody: Record<string, string> = {
      ...extracted.fields,
      additionalcontentname: contentPage.contentName,
      contenttype: contentPage.contentType,
      "html_editor[text]": contentPage.contentHtml,
    };
    appendSubmitButton(formBody, extracted.submitButton);
    const encodedFormBody = new URLSearchParams(formBody).toString();

    const createResponse = await context.post(extracted.actionUrl, {
      failOnStatusCode: false,
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        origin: urls.origin,
        referer: editorPage.url,
      },
      data: encodedFormBody,
    });
    const submitPage = await readHtmlResponse(
      createResponse,
      "Create content page submit",
      index === contentPages.length - 1 ? "moodle-full-sync-content-submit.html" : undefined,
    );

    if (submitPage.url.includes("/mod/moeworksheets/editcontent.php")) {
      const formError = extractMoodleFormError(submitPage.doc);
      throw new Error(formError || "Moodle kept the content editor open after submit");
    }

    const nextContentListPage = submitPage.url.includes("/mod/moeworksheets/additionalcontentlist.php")
      ? submitPage
      : await getHtmlPage(
          context,
          urls.contentListUrl,
          "Worksheet content list page after create",
        );
    const nextContentPageSummaries = extractContentPageSummaries(
      nextContentListPage.doc,
      nextContentListPage.url,
    );
    const createdSummary = findCreatedContentPageSummaries(
      contentPageSummaries,
      nextContentPageSummaries,
    )[0];

    if (!createdSummary) {
      throw new Error("Create content page completed without adding a new content entry");
    }

    if (connectPages && contentPage.pageNumber !== null) {
      await connectContentPageToWorksheetPage(
        context,
        urls,
        contentPage.pageNumber,
        createdSummary.contentId,
      );
    }

    createdContentPages.push({
      contentId: createdSummary.contentId,
      contentName: createdSummary.contentName,
      pageNumber: contentPage.pageNumber,
    });
    contentListPage = nextContentListPage;
    contentPageSummaries = nextContentPageSummaries;
  }

  return {
    beforeContentCount,
    createdContentPages,
    finalContentPages: contentPageSummaries,
  };
}

const WORKSHEET_TEMPLATE_DISPLAY_LABELS: Record<string, string> = {
  "availabilityconditionsjson": "הגבלות גישה",
  "completion": "מעקב השלמה",
  "completionexpected": "מועד השלמה צפוי",
  "gradecat": "קטגוריית ציון",
  "groupingid": "אוסף קבוצות",
  "groupmode": "מצב קבוצות",
  "introeditor[text]": "הנחיה לבוחן",
  "name": "שם דף העבודה",
  "password": "סיסמה לניסיון מענה",
  "visible": "זמינות לתלמידים",
};

const WORKSHEET_TEMPLATE_SENSITIVE_FIELD_PATTERN = /(?:password|passwd|secret|token|sesskey)/iu;

function normalizeWorksheetTemplateDisplayText(value: string, maxLength = 360): string {
  const plainText = /<[^>]+>/u.test(value)
    ? parseHtmlDocument(value).body.textContent ?? ""
    : value;
  const normalized = normalizeInlineText(plainText);
  return normalized.length > maxLength
    ? `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
    : normalized;
}

function resolveWorksheetTemplateFieldLabel(
  form: HTMLFormElement,
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  name: string,
): string {
  const id = element.getAttribute("id")?.trim() ?? "";
  const explicitLabel = id
    ? Array.from(form.querySelectorAll("label")).find(
        (label) => label.getAttribute("for")?.trim() === id,
      )
    : null;
  const fieldContainer = element.closest(
    ".fitem, .form-group, [data-fieldtype], .mb-3, .row",
  );
  const containerLabel = fieldContainer?.querySelector(
    ".col-form-label, .form-label, label:not(.form-check-label)",
  );
  const inputType = isInputElement(element)
    ? (element.getAttribute("type") ?? "text").toLowerCase()
    : "";
  const resolved = normalizeInlineText(
    (inputType === "radio" ? containerLabel : explicitLabel)?.textContent
      ?? containerLabel?.textContent
      ?? "",
  )
    .replace(/[?*]+$/u, "")
    .trim();

  return resolved || WORKSHEET_TEMPLATE_DISPLAY_LABELS[name] || name;
}

function resolveWorksheetTemplateSectionTitle(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
): string {
  const fieldset = element.closest("fieldset");
  const legend = fieldset?.querySelector(":scope > legend, .ftoggler, .fheader");
  const title = normalizeInlineText(legend?.textContent ?? "")
    .replace(/[?*]+$/u, "")
    .trim();
  return title || "הגדרות כלליות";
}

function resolveWorksheetTemplateFieldKind(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  name: string,
): MoodleWorksheetTemplateField["kind"] {
  if (WORKSHEET_TEMPLATE_SENSITIVE_FIELD_PATTERN.test(name)) {
    return "password";
  }
  if (isSelectElement(element)) {
    return /(?:date|day|month|year|hour|minute|time)/iu.test(name) ? "date" : "select";
  }
  if (isTextAreaElement(element) || /editor\[text\]$/u.test(name)) {
    return "editor";
  }
  const type = (element.getAttribute("type") ?? "text").toLowerCase();
  if (type === "checkbox" || type === "radio") {
    return "boolean";
  }
  if (type === "number" || type === "range") {
    return "number";
  }
  if (type === "date" || type === "datetime-local" || type === "time") {
    return "date";
  }
  return "text";
}

function resolveWorksheetTemplateDisplayValue(
  form: HTMLFormElement,
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  name: string,
): string {
  if (WORKSHEET_TEMPLATE_SENSITIVE_FIELD_PATTERN.test(name)) {
    return getInputValue(element).trim() ? "מוגדרת (הערך מוסתר)" : "לא מוגדרת";
  }

  if (isInputElement(element)) {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    if (type === "checkbox") {
      return element.checked ? "כן" : "לא";
    }
    if (type === "radio") {
      const selected = Array.from(form.elements).find(
        (candidate) =>
          isInputElement(candidate)
          && candidate.getAttribute("name")?.trim() === name
          && (candidate.getAttribute("type") ?? "").toLowerCase() === "radio"
          && candidate.checked,
      );
      if (!isInputElement(selected)) {
        return "לא נבחר";
      }
      const selectedId = selected.getAttribute("id")?.trim() ?? "";
      const selectedLabel = selectedId
        ? Array.from(form.querySelectorAll("label")).find(
            (label) => label.getAttribute("for")?.trim() === selectedId,
          )
        : null;
      return normalizeInlineText(selectedLabel?.textContent ?? "")
        || normalizeWorksheetTemplateDisplayText(selected.value);
    }
  }

  if (isSelectElement(element)) {
    const selectedLabels = Array.from(element.selectedOptions)
      .map((option) => normalizeInlineText(option.textContent ?? option.value))
      .filter(Boolean);
    return selectedLabels.join(", ") || "לא נבחר";
  }

  return normalizeWorksheetTemplateDisplayText(getInputValue(element)) || "ריק";
}

function resolveWorksheetTemplateRawValue(
  form: HTMLFormElement,
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  name: string,
): string | undefined {
  if (WORKSHEET_TEMPLATE_SENSITIVE_FIELD_PATTERN.test(name)) {
    return undefined;
  }

  if (isInputElement(element)) {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    if (type === "checkbox") {
      return element.checked ? element.value || "1" : "0";
    }
    if (type === "radio") {
      const selected = Array.from(form.elements).find(
        (candidate) =>
          isInputElement(candidate)
          && candidate.getAttribute("name")?.trim() === name
          && (candidate.getAttribute("type") ?? "").toLowerCase() === "radio"
          && candidate.checked,
      );
      return isInputElement(selected) ? selected.value : "";
    }
  }

  return getInputValue(element);
}

function resolveWorksheetTemplateFieldOptions(
  form: HTMLFormElement,
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  name: string,
): Array<{ label: string; value: string }> | undefined {
  if (isSelectElement(element)) {
    return Array.from(element.options).map((option) => ({
      label: normalizeInlineText(option.textContent ?? option.value) || option.value,
      value: option.value,
    }));
  }

  if (
    isInputElement(element)
    && (element.getAttribute("type") ?? "").toLowerCase() === "radio"
  ) {
    return Array.from(form.elements)
      .filter(
        (candidate): candidate is HTMLInputElement =>
          isInputElement(candidate)
          && candidate.getAttribute("name")?.trim() === name
          && (candidate.getAttribute("type") ?? "").toLowerCase() === "radio",
      )
      .map((candidate) => {
        const id = candidate.getAttribute("id")?.trim() ?? "";
        const labelNode = id
          ? Array.from(form.querySelectorAll("label")).find(
              (label) => label.getAttribute("for")?.trim() === id,
            )
          : null;
        return {
          label:
            normalizeInlineText(labelNode?.textContent ?? candidate.value)
            || candidate.value,
          value: candidate.value,
        };
      });
  }

  return undefined;
}

function extractWorksheetTemplateSections(
  form: HTMLFormElement,
  maxGrade: string | null,
): MoodleWorksheetTemplateSection[] {
  const sections = new Map<string, MoodleWorksheetTemplateField[]>();
  const processedNames = new Set<string>();

  for (const candidate of Array.from(form.elements)) {
    if (!(isInputElement(candidate) || isTextAreaElement(candidate) || isSelectElement(candidate))) {
      continue;
    }
    const name = candidate.getAttribute("name")?.trim() ?? "";
    if (!name || processedNames.has(name) || candidate.hasAttribute("disabled")) {
      continue;
    }
    const inputType = isInputElement(candidate)
      ? (candidate.getAttribute("type") ?? "text").toLowerCase()
      : "";
    if (
      inputType === "hidden"
      || inputType === "file"
      || inputType === "submit"
      || inputType === "button"
      || inputType === "image"
      || inputType === "reset"
      || shouldPreserveTargetWorksheetField(name)
    ) {
      continue;
    }

    processedNames.add(name);
    const sectionTitle = resolveWorksheetTemplateSectionTitle(candidate);
    const fields = sections.get(sectionTitle) ?? [];
    const options = resolveWorksheetTemplateFieldOptions(form, candidate, name);
    const value = resolveWorksheetTemplateRawValue(form, candidate, name);
    fields.push({
      displayValue: resolveWorksheetTemplateDisplayValue(form, candidate, name),
      kind: resolveWorksheetTemplateFieldKind(candidate, name),
      label: resolveWorksheetTemplateFieldLabel(form, candidate, name),
      name,
      ...(options?.length ? { options } : {}),
      ...(value !== undefined ? { value } : {}),
    });
    sections.set(sectionTitle, fields);
  }

  if (maxGrade !== null) {
    const gradeTitle = "ציונים";
    const fields = sections.get(gradeTitle) ?? [];
    fields.push({
      displayValue: maxGrade,
      kind: "number",
      label: "ציון מרבי",
      name: "maxgrade",
      value: maxGrade,
    });
    sections.set(gradeTitle, fields);
  }

  return Array.from(sections, ([title, fields]) => ({ title, fields })).filter(
    (section) => section.fields.length > 0,
  );
}

function findMoodleModuleSettingsForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form")).find(
      (form) =>
        isFormElement(form)
        && form.querySelector("input[name='name'], #id_name") !== null
        && (
          form.querySelector("input[name='coursemodule'], input[name='module'], input[name='update']") !== null
          || form.getAttribute("action")?.includes("/course/modedit.php")
        ),
    )
    ?? findWorksheetSettingsForm(doc)
  );
}

function extractWorksheetMaxGrade(doc: Document): string | null {
  const input = doc.querySelector(
    "form.moeworksheetssavegradesform input[name='maxgrade'], input#inputmaxgrade[name='maxgrade']",
  );
  if (!isInputElement(input)) {
    return null;
  }
  return input.value.trim() || null;
}

async function inspectWorksheetTemplate(
  context: APIRequestContext,
  worksheetUrl: string,
): Promise<MoodleWorksheetTemplateSnapshot> {
  const urls = deriveUrls(worksheetUrl);
  const [settingsPage, editPage] = await Promise.all([
    getHtmlPage(
      context,
      urls.settingsUrl,
      "Worksheet template settings page",
      "moodle-worksheet-template-inspect-settings.html",
    ),
    getHtmlPage(
      context,
      urls.editUrl,
      "Worksheet template edit page",
      "moodle-worksheet-template-inspect-edit.html",
    ),
  ]);

  return extractMoodleWorksheetTemplateSnapshotFromHtml({
    editHtml: editPage.body,
    settingsHtml: settingsPage.body,
    worksheetUrl,
  });
}

async function inspectMoodleModuleTemplate(
  context: APIRequestContext,
  moduleKind: MoodleModuleTemplateKind,
  moduleUrl: string,
): Promise<MoodleModuleTemplateSnapshot> {
  if (moduleKind === "worksheet") {
    const worksheet = await inspectWorksheetTemplate(context, moduleUrl);
    return {
      ...worksheet,
      moduleKind,
      moduleLabel: MOODLE_MODULE_LABELS.moeworksheets,
      moduleName: "moeworksheets",
    };
  }

  const urls = deriveMoodleModuleTemplateUrls(moduleUrl);
  const settingsPage = await getHtmlPage(
    context,
    urls.settingsUrl,
    `${moduleKind} template settings page`,
    `moodle-${moduleKind}-template-inspect-settings.html`,
  );
  return extractMoodleModuleTemplateSnapshotFromHtml({
    moduleKind,
    moduleUrl,
    settingsHtml: settingsPage.body,
  });
}

export function extractMoodleWorksheetTemplateSnapshotFromHtml(input: {
  editHtml: string;
  inspectedAt?: string;
  settingsHtml: string;
  worksheetUrl: string;
}): MoodleWorksheetTemplateSnapshot {
  const urls = deriveUrls(input.worksheetUrl);
  const settingsDoc = parseHtmlDocument(input.settingsHtml);
  const editDoc = parseHtmlDocument(input.editHtml);
  const settingsForm = findWorksheetSettingsForm(settingsDoc);
  if (!settingsForm) {
    throw new Error("Could not locate the worksheet settings form on modedit.php.");
  }
  const extracted = extractFormDefinition(settingsForm, urls.settingsUrl);
  const maxGrade = extractWorksheetMaxGrade(editDoc);
  const sections = extractWorksheetTemplateSections(settingsForm, maxGrade);
  const courseId = extracted.fields.course?.trim()
    || input.settingsHtml.match(/\bcourse-(\d+)\b/u)?.[1]
    || input.settingsHtml.match(/[?&]course(?:id)?=(\d+)/u)?.[1]
    || null;

  return withMoodleTemplateDynamicValues({
    cmid: urls.cmid,
    courseId,
    dynamicValues: [],
    fieldCount: sections.reduce((total, section) => total + section.fields.length, 0),
    inspectedAt: input.inspectedAt ?? new Date().toISOString(),
    maxGrade,
    name: extracted.fields.name?.trim() || `דף עבודה ${urls.cmid}`,
    sections,
    settingsUrl: urls.settingsUrl,
    sourceUrl: `${urls.origin}/mod/moeworksheets/view.php?id=${urls.cmid}`,
  }, "worksheet");
}

const MOODLE_MODULE_LABELS: Record<string, string> = {
  assign: "מטלה",
  book: "ספר",
  choice: "סקר בחירה",
  forum: "פורום",
  moeworksheets: "דף עבודה",
  quiz: "בוחן",
  stickynotes: "לוח פתקים",
  wordcloud: "ענן מילים",
};

function resolveMoodleModuleName(
  settingsDoc: Document,
  extracted: ExtractedForm,
  moduleUrl: string,
): string {
  const fromForm = extracted.fields.modulename?.trim().toLowerCase() ?? "";
  if (/^[a-z][a-z0-9_]*$/u.test(fromForm)) {
    return fromForm;
  }

  const parsedSource = new URL(moduleUrl);
  const fromSourcePath = parsedSource.pathname.match(/\/mod\/([a-z][a-z0-9_]*)\//u)?.[1] ?? "";
  if (fromSourcePath && fromSourcePath !== "modedit") {
    return fromSourcePath;
  }

  for (const link of Array.from(settingsDoc.querySelectorAll("a[href*='/mod/']"))) {
    if (!isAnchorElement(link)) {
      continue;
    }
    const moduleName = link.href.match(/\/mod\/([a-z][a-z0-9_]*)\/(?:view|index)\.php/u)?.[1] ?? "";
    if (moduleName) {
      return moduleName;
    }
  }

  const bodyClass = settingsDoc.body?.className ?? "";
  return bodyClass.match(/\bmod-([a-z][a-z0-9_]*)\b/u)?.[1] ?? "";
}

function assertMoodleModuleKind(
  expectedKind: MoodleModuleTemplateKind,
  moduleName: string,
): void {
  const expectedModuleName = expectedKind === "worksheet" ? "moeworksheets" : expectedKind;
  if (moduleName !== expectedModuleName) {
    const expectedLabel = MOODLE_MODULE_LABELS[expectedModuleName] ?? expectedModuleName;
    const actualLabel = MOODLE_MODULE_LABELS[moduleName] ?? moduleName;
    throw new Error(
      `הרכיב שנבחר הוא ${actualLabel}, אך במשבצת זו נדרשת תבנית ${expectedLabel}.`,
    );
  }
}

export function extractMoodleModuleTemplateSnapshotFromHtml(input: {
  inspectedAt?: string;
  moduleKind: MoodleModuleTemplateKind;
  moduleUrl: string;
  settingsHtml: string;
}): MoodleModuleTemplateSnapshot {
  const urls = deriveMoodleModuleTemplateUrls(input.moduleUrl);
  const settingsDoc = parseHtmlDocument(input.settingsHtml);
  const settingsForm = findMoodleModuleSettingsForm(settingsDoc);
  if (!settingsForm) {
    throw new Error("Could not locate the Moodle activity settings form on modedit.php.");
  }

  const extracted = extractFormDefinition(settingsForm, urls.settingsUrl);
  const moduleName = resolveMoodleModuleName(settingsDoc, extracted, input.moduleUrl);
  if (!moduleName) {
    throw new Error("Could not identify the Moodle activity type from the settings page.");
  }
  assertMoodleModuleKind(input.moduleKind, moduleName);

  const sections = extractWorksheetTemplateSections(settingsForm, null);
  const courseId = extracted.fields.course?.trim()
    || input.settingsHtml.match(/\bcourse-(\d+)\b/u)?.[1]
    || input.settingsHtml.match(/[?&]course(?:id)?=(\d+)/u)?.[1]
    || null;
  const maxGradeField = sections
    .flatMap((section) => section.fields)
    .find((field) => /(?:^|\[)(?:grade|maxgrade)(?:\]|$)/iu.test(field.name));
  const sourceUrl = `${urls.origin}/mod/${moduleName}/view.php?id=${urls.cmid}`;

  return withMoodleTemplateDynamicValues({
    cmid: urls.cmid,
    courseId,
    dynamicValues: [],
    fieldCount: sections.reduce((total, section) => total + section.fields.length, 0),
    inspectedAt: input.inspectedAt ?? new Date().toISOString(),
    maxGrade: maxGradeField?.displayValue ?? null,
    moduleKind: input.moduleKind,
    moduleLabel: MOODLE_MODULE_LABELS[moduleName] ?? moduleName,
    moduleName,
    name: extracted.fields.name?.trim() || `${MOODLE_MODULE_LABELS[moduleName] ?? moduleName} ${urls.cmid}`,
    sections,
    settingsUrl: urls.settingsUrl,
    sourceUrl,
  }, input.moduleKind);
}

async function copyWorksheetMaxGrade(
  context: APIRequestContext,
  sourceUrls: DerivedUrls,
  targetUrls: DerivedUrls,
  overrideMaxGrade?: string,
): Promise<string | null> {
  const sourceEditPage = await getHtmlPage(
    context,
    sourceUrls.editUrl,
    "Template worksheet edit page",
    "moodle-worksheet-template-edit-before.html",
  );
  const maxGrade = overrideMaxGrade ?? extractWorksheetMaxGrade(sourceEditPage.doc);
  if (maxGrade === null) {
    return null;
  }

  const targetEditPage = await getHtmlPage(
    context,
    targetUrls.editUrl,
    "Created worksheet edit page",
    "moodle-worksheet-created-edit-before.html",
  );
  const targetForm = targetEditPage.doc.querySelector("form.moeworksheetssavegradesform");
  if (!isFormElement(targetForm)) {
    return null;
  }
  const extracted = extractFormDefinition(targetForm, targetEditPage.url);
  const submitButton = extracted.submitButton ?? { name: "savechanges", value: "1" };
  const fields = {
    ...extracted.fields,
    maxgrade: maxGrade,
    [submitButton.name || "savechanges"]: submitButton.value || "1",
  };
  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: targetUrls.origin,
      referer: targetEditPage.url,
    },
    data: new URLSearchParams(fields).toString(),
  });
  await readHtmlResponse(
    response,
    "Worksheet maximum grade update",
    "moodle-worksheet-created-edit-submit.html",
  );
  return maxGrade;
}

function extractQuestionBankBulkDeleteActionUrl(doc: Document, pageUrl: string): string {
  const control =
    doc.querySelector(
      "input[name='deleteselected'][form='questionsubmit'][formaction*='/question/bank/deletequestion/delete.php']",
    ) ??
    doc.querySelector(
      "button[name='deleteselected'][form='questionsubmit'][formaction*='/question/bank/deletequestion/delete.php']",
    ) ??
    doc.querySelector(
      "input[name='deleteselected'][formaction*='/question/bank/deletequestion/delete.php']",
    ) ??
    doc.querySelector(
      "button[name='deleteselected'][formaction*='/question/bank/deletequestion/delete.php']",
    );

  if (isInputElement(control) || isButtonElement(control)) {
    const action = control.getAttribute("formaction")?.trim() ?? "";
    if (action) {
      return new URL(action, pageUrl).toString();
    }
  }

  throw new Error("Could not locate Moodle question bank bulk delete action");
}

function findQuestionBankBulkDeleteConfirmationForm(doc: Document): HTMLFormElement | null {
  return (
    Array.from(doc.querySelectorAll("form"))
      .filter(isFormElement)
      .find(
        (form) =>
          /\/question\/bank\/deletequestion\/delete\.php/iu.test(form.action) &&
          form.querySelector("input[name='confirm']") &&
          form.querySelector("input[name='deleteselected']"),
      ) ?? null
  );
}

async function deleteQuestionBankRowBatch(
  context: APIRequestContext,
  urls: DerivedUrls,
  categoryValue: string,
  qids: number[],
): Promise<number> {
  const uniqueQids = Array.from(
    new Set(qids.filter((qid) => Number.isInteger(qid) && qid > 0)),
  );
  if (uniqueQids.length === 0) {
    return 0;
  }

  const sourcePage = await loadQuestionBankPage(context, urls, categoryValue);
  const submitForm = findQuestionBankSubmitForm(sourcePage.doc);
  if (!submitForm) {
    throw new Error("Could not locate question bank selection form for bulk delete");
  }

  const extracted = extractFormDefinition(submitForm, sourcePage.url);
  const deleteActionUrl = extractQuestionBankBulkDeleteActionUrl(sourcePage.doc, sourcePage.url);
  const launchBody: Record<string, string> = {
    ...extracted.fields,
    deleteselected: "1",
  };
  for (const qid of uniqueQids) {
    launchBody[`q${qid}`] = "1";
  }

  const confirmationPageResponse = await context.post(deleteActionUrl, {
    failOnStatusCode: false,
    form: launchBody,
  });
  const confirmationPage = await readHtmlResponse(
    confirmationPageResponse,
    "Question bank bulk delete confirmation page",
    "moodle-question-bank-bulk-delete.html",
  );
  const confirmationForm = findQuestionBankBulkDeleteConfirmationForm(confirmationPage.doc);
  if (!confirmationForm) {
    throw new Error("Could not locate Moodle question bank bulk delete confirmation form");
  }

  const confirmationFields = extractFormDefinition(confirmationForm, confirmationPage.url);
  const confirmResponse = await context.post(confirmationFields.actionUrl, {
    failOnStatusCode: false,
    form: confirmationFields.fields,
  });
  const confirmBody = await confirmResponse.text();
  const confirmUrl = confirmResponse.url();
  assertAuthenticatedResponse(confirmUrl, confirmBody);
  if (!confirmResponse.ok()) {
    writeHtmlArtifact("moodle-question-bank-bulk-delete-submit.failed.html", confirmBody);
    throw new Error(
      `Question bank bulk delete submit failed (HTTP ${confirmResponse.status()}) at ${confirmUrl}`,
    );
  }
  writeHtmlArtifact("moodle-question-bank-bulk-delete-submit.html", confirmBody);

  const remainingRows = await fetchQuestionBankRows(context, urls, categoryValue, true);
  const remainingQids = new Set(remainingRows.map((row) => row.qid));
  const undeletedQids = uniqueQids.filter((qid) => remainingQids.has(qid));
  if (undeletedQids.length > 0) {
    throw new Error(
      `Question bank bulk delete did not remove ${undeletedQids.length} selected question(s): ${undeletedQids.join(", ")}`,
    );
  }

  return uniqueQids.length;
}

async function deleteQuestionBankRows(
  context: APIRequestContext,
  urls: DerivedUrls,
  categoryValue: string,
  qids: number[],
): Promise<number> {
  const uniqueQids = Array.from(
    new Set(qids.filter((qid) => Number.isInteger(qid) && qid > 0)),
  );
  const batchSize = 8;
  let deletedCount = 0;
  for (let index = 0; index < uniqueQids.length; index += batchSize) {
    deletedCount += await deleteQuestionBankRowBatch(
      context,
      urls,
      categoryValue,
      uniqueQids.slice(index, index + batchSize),
    );
  }
  return deletedCount;
}

async function clearQuestionBankCategory(
  context: APIRequestContext,
  urls: DerivedUrls,
  categoryValue: string,
): Promise<number> {
  const rows = await fetchQuestionBankRows(context, urls, categoryValue, true);
  return deleteQuestionBankRows(
    context,
    urls,
    categoryValue,
    rows.map((row) => row.qid),
  );
}

async function updateWorksheetContentPage(
  context: APIRequestContext,
  urls: DerivedUrls,
  currentPage: MoodleWorksheetContentPage,
  input: Pick<
    UpdateMoodleWorksheetContentPageInput,
    "contentHtml" | "contentName" | "contentType"
  >,
): Promise<void> {
  const editorPage = await getHtmlPage(
    context,
    currentPage.editUrl,
    `Update content page editor ${currentPage.contentId}`,
  );
  const editorForm = findContentEditForm(editorPage.doc);
  if (!editorForm) {
    throw new Error(`Could not locate content editor for contentId=${currentPage.contentId}`);
  }

  const extracted = extractFormDefinition(editorForm, editorPage.url);
  const formBody: Record<string, string> = {
    ...extracted.fields,
    additionalcontentname: input.contentName?.trim() || currentPage.contentName,
    contenttype: input.contentType?.trim() || currentPage.contentType || "0",
    "html_editor[text]": input.contentHtml,
  };
  appendSubmitButton(formBody, extracted.submitButton);
  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: editorPage.url,
    },
    data: new URLSearchParams(formBody).toString(),
  });
  const submitPage = await readHtmlResponse(
    response,
    `Update content page ${currentPage.contentId} submit`,
  );
  if (submitPage.url.includes("/mod/moeworksheets/editcontent.php")) {
    const formError = extractMoodleFormError(submitPage.doc);
    throw new Error(formError || `Moodle kept content ${currentPage.contentId} editor open after update`);
  }

}

async function connectCreatedWorksheetContentPages(
  context: APIRequestContext,
  urls: DerivedUrls,
  contentPages: Array<{
    contentId: number;
    pageNumber: number | null;
  }>,
): Promise<void> {
  for (const contentPage of contentPages) {
    if (contentPage.pageNumber === null) {
      continue;
    }
    await connectContentPageToWorksheetPage(
      context,
      urls,
      contentPage.pageNumber,
      contentPage.contentId,
    );
  }
}

async function connectContentPageToWorksheetPage(
  context: APIRequestContext,
  urls: DerivedUrls,
  pageNumber: number,
  contentId: number,
): Promise<void> {
  const connectUrl = buildContentConnectionUrl(urls, pageNumber);
  const connectPage = await getHtmlPage(
    context,
    connectUrl,
    `Worksheet content connect page ${pageNumber}`,
  );
  const connectForm = findContentConnectForm(connectPage.doc);
  if (!connectForm) {
    throw new Error(`Could not locate content connect form for worksheet page ${pageNumber}`);
  }

  const extracted = extractFormDefinition(connectForm, connectPage.url);
  const formBody: Record<string, string> = {
    ...extracted.fields,
    contents: String(contentId),
  };
  appendSubmitButton(formBody, extracted.submitButton);
  const encodedFormBody = new URLSearchParams(formBody).toString();

  const response = await context.post(extracted.actionUrl, {
    failOnStatusCode: false,
    headers: {
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: urls.origin,
      referer: connectPage.url,
    },
    data: encodedFormBody,
  });
  await readHtmlResponse(response, `Connect content page ${pageNumber} submit`);
  const finalConnectPage = await getHtmlPage(
    context,
    connectUrl,
    `Worksheet content connect page ${pageNumber} after submit`,
  );
  const selectedContentId = extractSelectedWorksheetContentId(finalConnectPage.doc);
  if (selectedContentId !== contentId) {
    throw new Error(
      `Content connection failed for page ${pageNumber}: expected content ${contentId}, got ${selectedContentId ?? 0}`,
    );
  }
}

function findCreatedContentPages(
  beforePages: MoodleWorksheetContentPage[],
  afterPages: MoodleWorksheetContentPage[],
): MoodleWorksheetContentPage[] {
  const beforeIds = new Set(beforePages.map((contentPage) => contentPage.contentId));
  const created = afterPages.filter((contentPage) => !beforeIds.has(contentPage.contentId));
  if (created.length > 0) {
    return created;
  }

  if (afterPages.length > beforePages.length) {
    return afterPages.slice(beforePages.length);
  }

  return [];
}

function findCreatedContentPageSummaries(
  beforePages: ContentPageSummary[],
  afterPages: ContentPageSummary[],
): ContentPageSummary[] {
  const beforeIds = new Set(beforePages.map((contentPage) => contentPage.contentId));
  const created = afterPages.filter((contentPage) => !beforeIds.has(contentPage.contentId));
  if (created.length > 0) {
    return created;
  }

  if (afterPages.length > beforePages.length) {
    return afterPages.slice(beforePages.length);
  }

  return [];
}

function normalizeSyncWorksheetContentPages(
  pages: SyncMoodleWorksheetContentPageInput[] | undefined,
): Array<{
  contentHtml: string;
  contentName: string;
  contentType: string;
  pageNumber: number | null;
}> {
  if (!Array.isArray(pages)) {
    return [];
  }

  return pages.map((page, index) => {
    const contentName = page.contentName?.trim() ?? "";
    if (!contentName) {
      throw new Error(`contentPages[${index}] is missing contentName`);
    }

    return {
      contentName,
      contentHtml: page.contentHtml ?? "",
      contentType: page.contentType?.trim() || "0",
      pageNumber: normalizeWorksheetPageNumber(page.pageNumber),
    };
  });
}

function resolveSelectedQuestionPageNumber(
  question: SelectedQuestion,
  respectPageNumbers: boolean,
): number {
  return respectPageNumbers &&
    question.pageNumber !== null &&
    question.pageNumber !== undefined &&
    question.pageNumber >= 1
    ? question.pageNumber
    : 0;
}

function buildSelectedQuestionBatches(
  selectedQuestions: SelectedQuestion[],
  respectPageNumbers: boolean,
): SelectedQuestionBatch[] {
  const batches: SelectedQuestionBatch[] = [];

  for (const question of selectedQuestions) {
    const pageNumber = resolveSelectedQuestionPageNumber(question, respectPageNumbers);
    const lastBatch = batches[batches.length - 1];

    if (lastBatch && lastBatch.pageNumber === pageNumber) {
      lastBatch.questions.push(question);
      continue;
    }

    batches.push({
      pageNumber,
      questions: [question],
    });
  }

  return batches;
}

async function getEditPageSesskey(
  context: APIRequestContext,
  urls: DerivedUrls,
): Promise<string> {
  const editPage = await getHtmlPage(context, urls.editUrl, "Worksheet edit page");
  return extractSesskey(editPage.doc, editPage.body);
}

async function getWorksheetDefaultQuestionCategory(
  context: APIRequestContext,
  urls: DerivedUrls,
): Promise<string> {
  const questionBankPage = await getHtmlPage(
    context,
    urls.questionBankUrl,
    "Worksheet question bank page",
  );
  const bankCategory =
    parseCatValueFromUrl(questionBankPage.url) ??
    extractQuestionBankCategoryValue(questionBankPage.doc, questionBankPage.url);
  if (bankCategory) {
    return bankCategory;
  }

  const editPage = await getHtmlPage(context, urls.editUrl, "Worksheet edit page");
  return extractWorksheetQuestionCategory(editPage.doc, editPage.url);
}

async function loadWorksheetQuestionCategoryEditForm(
  context: APIRequestContext,
  urls: DerivedUrls,
  sesskey: string,
  metadata: WorksheetQuestionCategoryMetadata,
): Promise<ExtractedForm> {
  const launchData = new URLSearchParams({
    categoryid: metadata.categoryId,
    cmid: urls.cmid,
    contextid: metadata.contextId,
    courseid: metadata.courseId,
    parent: `${metadata.parentId},${metadata.contextId}`,
    questioncount: metadata.questionCount,
    sortorder: metadata.sortOrder,
  }).toString();
  const result = await postMoodleAjaxRequest<MoodleDynamicFormResponse>(
    context,
    urls.origin,
    sesskey,
    "core_form_dynamic_form",
    "core_form_dynamic_form",
    {
      formdata: launchData,
      form: QUESTION_CATEGORY_EDIT_FORM_CLASS,
    },
  );

  if (result.submitted || !result.html?.trim()) {
    throw new Error("Question category edit form did not return editable HTML.");
  }

  const formDoc = parseHtmlDocument(result.html);
  const formNode = formDoc.querySelector("form");
  if (!isFormElement(formNode)) {
    throw new Error("Question category edit form HTML did not include a form element.");
  }

  return extractFormDefinition(formNode, `${urls.origin}/lib/ajax/service.php`);
}

async function syncWorksheetDefaultQuestionCategoryMetadata(
  context: APIRequestContext,
  urls: DerivedUrls,
  worksheetName: string,
): Promise<{ categoryId: string; updated: boolean }> {
  const normalizedWorksheetName = worksheetName.trim();
  if (!normalizedWorksheetName) {
    throw new Error("Worksheet name is required to synchronize the default question category.");
  }

  const editPage = await getHtmlPage(context, urls.editUrl, "Worksheet edit page");
  const categoryId = extractWorksheetQuestionCategory(editPage.doc, editPage.url);
  const managePage = await getHtmlPage(
    context,
    `${urls.origin}/question/bank/managecategories/category.php?cmid=${urls.cmid}`,
    "Worksheet question category management page",
  );
  const metadata = extractWorksheetQuestionCategoryMetadata(managePage.doc, categoryId);
  const desiredName = buildWorksheetDefaultQuestionCategoryName(normalizedWorksheetName);
  const desiredDescription = buildWorksheetDefaultQuestionCategoryDescription(
    normalizedWorksheetName,
  );
  const sesskey = extractSesskey(managePage.doc, managePage.body);
  const editForm = await loadWorksheetQuestionCategoryEditForm(context, urls, sesskey, metadata);
  const currentName = editForm.fields.name?.trim() ?? "";
  const currentDescription = editForm.fields["info[text]"] ?? "";

  if (
    currentName === desiredName
    && normalizeWorksheetHtmlForComparison(currentDescription)
      === normalizeWorksheetHtmlForComparison(desiredDescription)
  ) {
    return {
      categoryId,
      updated: false,
    };
  }

  editForm.fields.name = desiredName;
  editForm.fields["info[text]"] = desiredDescription;
  editForm.fields["info[format]"] = editForm.fields["info[format]"] || "1";
  const saveResult = await postMoodleAjaxRequest<MoodleDynamicFormResponse>(
    context,
    urls.origin,
    sesskey,
    "core_form_dynamic_form",
    "core_form_dynamic_form",
    {
      formdata: new URLSearchParams(editForm.fields).toString(),
      form: QUESTION_CATEGORY_EDIT_FORM_CLASS,
    },
  );

  if (!saveResult.submitted) {
    throw new Error("Question category update did not submit successfully.");
  }

  return {
    categoryId,
    updated: true,
  };
}

async function postAddQuestionsBatch(
  context: APIRequestContext,
  urls: DerivedUrls,
  batch: SelectedQuestionBatch,
  sesskey: string,
): Promise<void> {
  const postUrl = `${urls.editUrl}&addonpage=${batch.pageNumber}`;
  const formBody: Record<string, string> = {
    sesskey,
    cmid: urls.cmid,
    add: "1",
  };

  for (const question of batch.questions) {
    formBody[question.fieldName] = "1";
  }

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const response = await context.post(postUrl, {
      failOnStatusCode: false,
      form: formBody,
    });
    const body = await response.text();
    assertAuthenticatedResponse(response.url(), body);

    if (response.ok()) {
      return;
    }

    const verificationPage = await getHtmlPage(
      context,
      urls.editUrl,
      `Worksheet edit page after failed add batch for page ${batch.pageNumber}`,
    );
    const existingQuestionNames = new Set(
      extractWorksheetQuestions(verificationPage.doc, verificationPage.url)
        .map((question) => normalizeQuestionName(question.questionName)),
    );
    const batchWasCommitted = batch.questions.every((question) =>
      existingQuestionNames.has(normalizeQuestionName(question.rawName)),
    );
    if (batchWasCommitted) {
      return;
    }

    const transientFailure = [429, 502, 503, 504].includes(response.status());
    if (!transientFailure || attempt === 3) {
      throw new Error(
        `Add question batch failed for page ${batch.pageNumber} (HTTP ${response.status()})`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
  }
}

async function addQuestionsToWorksheet(
  context: APIRequestContext,
  urls: DerivedUrls,
  selectedQuestions: SelectedQuestion[],
  respectPageNumbers: boolean,
): Promise<{
  batchCount: number;
  slotCount: number;
  slotSummaries: SlotSummary[];
}> {
  const initialEditPage = await getHtmlPage(context, urls.editUrl, "Worksheet edit page");
  const initialQuestions = extractWorksheetQuestions(initialEditPage.doc, initialEditPage.url);
  const expectedFinalCount = initialQuestions.length + selectedQuestions.length;
  let sesskey = extractSesskey(initialEditPage.doc, initialEditPage.body);
  const batches = buildSelectedQuestionBatches(selectedQuestions, respectPageNumbers);

  for (const batch of batches) {
    try {
      await postAddQuestionsBatch(context, urls, batch, sesskey);
    } catch (error) {
      const recoveryPage = await getHtmlPage(
        context,
        urls.editUrl,
        `Worksheet edit page before retrying page ${batch.pageNumber}`,
      );
      const existingQuestionNames = new Set(
        extractWorksheetQuestions(recoveryPage.doc, recoveryPage.url)
          .map((question) => normalizeQuestionName(question.questionName)),
      );
      const missingQuestions = batch.questions.filter(
        (question) => !existingQuestionNames.has(normalizeQuestionName(question.rawName)),
      );
      if (missingQuestions.length === 0) {
        continue;
      }
      if (missingQuestions.length === 1 && batch.questions.length === 1) {
        throw error;
      }

      sesskey = await getEditPageSesskey(context, urls);
      for (const question of missingQuestions) {
        await postAddQuestionsBatch(
          context,
          urls,
          {
            pageNumber: batch.pageNumber,
            questions: [question],
          },
          sesskey,
        );
      }
    }
  }

  const finalEditPage = await getHtmlPage(
    context,
    urls.editUrl,
    "Final worksheet edit page",
    "moodle-sync-questions-final.html",
  );
  const slotSummaries = getWorksheetSlotSummaries(finalEditPage.doc, finalEditPage.url);
  if (slotSummaries.length !== expectedFinalCount) {
    throw new Error(
      `Worksheet slot count mismatch after add. Expected ${expectedFinalCount}, got ${slotSummaries.length}.`,
    );
  }

  return {
    batchCount: batches.length,
    slotCount: slotSummaries.length,
    slotSummaries,
  };
}

async function resolveCategoryValue(
  context: APIRequestContext,
  urls: DerivedUrls,
  importResultPage: HtmlPage,
  explicitCategoryValue?: string,
): Promise<string> {
  const fromImport = parseCatValueFromUrl(importResultPage.url);
  if (fromImport) {
    return fromImport;
  }

  const fromImportPage = extractQuestionBankCategoryValue(importResultPage.doc, importResultPage.url);
  if (fromImportPage) {
    return fromImportPage;
  }

  if (explicitCategoryValue?.trim()) {
    return explicitCategoryValue.trim();
  }

  if (CATEGORY_VALUE_ENV) {
    return CATEGORY_VALUE_ENV;
  }

  const questionBankPage = await getHtmlPage(
    context,
    urls.questionBankUrl,
    "Resolve question category page",
  );
  const fromCurrent = parseCatValueFromUrl(questionBankPage.url);
  if (fromCurrent) {
    return fromCurrent;
  }
  const fromCurrentPage = extractQuestionBankCategoryValue(questionBankPage.doc, questionBankPage.url);
  if (fromCurrentPage) {
    return fromCurrentPage;
  }

  throw new Error(
    "Could not resolve question category. Set category value explicitly or configure MOODLE_CATEGORY_VALUE.",
  );
}

@Injectable()
export class MoodleQuestionSyncService {
  private readonly logger = new Logger(MoodleQuestionSyncService.name);

  constructor(
    @Inject(TemplateSettingsService)
    private readonly templateSettingsService: TemplateSettingsService,
  ) {}

  private async renderWorksheetExaminerInstructions(
    input?: SyncMoodleWorksheetExaminerInstructionsInput | null,
    templateProfile = "literature",
  ): Promise<string | null> {
    const context = buildWorksheetInstructionsTemplateContext(input);
    if (!context) {
      return null;
    }

    try {
      return await this.templateSettingsService.renderWorksheetInstructions(
        templateProfile.trim() || "literature",
        context,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown template error";
      this.logger.warn(
        `Worksheet instruction template could not be rendered; using the built-in fallback. ${message}`,
      );
      return buildWorksheetExaminerInstructionsHtml(input);
    }
  }

  async listQuestions(
    input: ListMoodleWorksheetQuestionsInput,
  ): Promise<ListMoodleWorksheetQuestionsResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const editPage = await getHtmlPage(
        context,
        urls.editUrl,
        "Worksheet edit page",
        "moodle-list-questions.html",
      );
      const questions = extractWorksheetQuestions(editPage.doc, editPage.url);

      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        editUrl: urls.editUrl,
        questionCount: questions.length,
        questions,
      };
    } finally {
      await context.dispose();
    }
  }

  async orderWorksheetSectionActivities(
    input: Pick<SyncMoodleWorksheetInput, "worksheetUrl" | "cookieHeader" | "authStorageState">,
  ): Promise<{ sectionId: string; orderedIds: string[]; movedCount: number }> {
    const urls = deriveUrls(input.worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.settingsUrl, {
      storageState: input.authStorageState,
      allowConfiguredFallback: !input.authStorageState,
    });
    try {
      const result = await orderWorksheetSectionActivities(context, input.worksheetUrl, urls);
      await maybeSaveStorageState(context);
      return result;
    } finally {
      await context.dispose();
    }
  }

  async listContentPages(
    input: ListMoodleWorksheetContentPagesInput,
  ): Promise<ListMoodleWorksheetContentPagesResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const { contentPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-list-content-pages.html",
      );

      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        contentListUrl: urls.contentListUrl,
        contentCount: contentPages.length,
        contentPages,
      };
    } finally {
      await context.dispose();
    }
  }

  async deleteQuestions(
    input: DeleteMoodleWorksheetQuestionsInput,
  ): Promise<DeleteMoodleWorksheetQuestionsResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const beforeEditPage = await getHtmlPage(
        context,
        urls.editUrl,
        "Worksheet edit page",
        "moodle-delete-questions-before.html",
      );
      const beforeQuestions = extractWorksheetQuestions(beforeEditPage.doc, beforeEditPage.url);
      const targets = resolveQuestionsToDelete(beforeQuestions, input);

      if (targets.length === 0) {
        await maybeSaveStorageState(context);
        return {
          cmid: urls.cmid,
          editUrl: urls.editUrl,
          deletedCount: 0,
          deletedQuestions: [],
          remainingQuestionCount: beforeQuestions.length,
          remainingQuestions: beforeQuestions,
        };
      }

      const targetSlotIds = targets
        .map((question) => question.slotId)
        .filter((slotId): slotId is number => Number.isInteger(slotId) && (slotId as number) > 0);

      if (targetSlotIds.length !== targets.length) {
        throw new Error("Some worksheet questions do not expose slotId and cannot be deleted");
      }

      await deleteQuestionsBySlotIds(context, beforeEditPage, targetSlotIds);

      const afterEditPage = await getHtmlPage(
        context,
        urls.editUrl,
        "Final worksheet edit page",
        "moodle-delete-questions-after.html",
      );
      const remainingQuestions = extractWorksheetQuestions(afterEditPage.doc, afterEditPage.url);

      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        editUrl: urls.editUrl,
        deletedCount: targets.length,
        deletedQuestions: targets,
        remainingQuestionCount: remainingQuestions.length,
        remainingQuestions,
      };
    } finally {
      await context.dispose();
    }
  }

  async deleteContentPages(
    input: DeleteMoodleWorksheetContentPagesInput,
  ): Promise<DeleteMoodleWorksheetContentPagesResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const { contentListPage, contentPages: beforePages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-delete-content-pages-before.html",
      );
      const targets = resolveContentPagesToDelete(beforePages, input);

      if (targets.length === 0) {
        await maybeSaveStorageState(context);
        return {
          cmid: urls.cmid,
          contentListUrl: urls.contentListUrl,
          deletedCount: 0,
          deletedContentPages: [],
          remainingContentCount: beforePages.length,
          remainingContentPages: beforePages,
        };
      }

      const sesskey = extractSesskey(contentListPage.doc, contentListPage.body);
      for (const target of targets) {
        await postDeleteContentPage(context, urls, target.contentId, sesskey);
      }

      const { contentPages: remainingPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-delete-content-pages-after.html",
      );

      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        contentListUrl: urls.contentListUrl,
        deletedCount: targets.length,
        deletedContentPages: targets,
        remainingContentCount: remainingPages.length,
        remainingContentPages: remainingPages,
      };
    } finally {
      await context.dispose();
    }
  }

  async createContentPage(
    input: CreateMoodleWorksheetContentPageInput,
  ): Promise<CreateMoodleWorksheetContentPageResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const contentName = input.contentName?.trim() ?? "";
    if (!contentName) {
      throw new Error("Missing contentName payload");
    }

    const contentHtml = input.contentHtml ?? "";
    const contentType = input.contentType?.trim() || "0";
    const pageNumber = normalizeWorksheetPageNumber(input.pageNumber);
    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const {
        beforeContentCount,
        createdContentPages: createdContentPageSummaries,
      } = await createWorksheetContentPages(context, urls, [
        {
          contentName,
          contentHtml,
          contentType,
          pageNumber,
        },
      ]);
      const { contentPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-create-content-page-after.html",
      );
      const createdContentIds = new Set(
        createdContentPageSummaries.map((contentPage) => contentPage.contentId),
      );
      const createdContentPages = contentPages.filter((contentPage) =>
        createdContentIds.has(contentPage.contentId),
      );

      if (createdContentPages.length === 0) {
        throw new Error("Create content page completed without adding a new content entry");
      }

      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        connectedPageNumber: pageNumber,
        contentListUrl: urls.contentListUrl,
        editorUrl: extractContentPageCreateUrl(
          (
            await loadWorksheetContentPageSummaries(
              context,
              urls,
            )
          ).contentListPage.doc,
          urls.contentListUrl,
        ),
        beforeContentCount,
        afterContentCount: contentPages.length,
        createdContentPages,
        contentPages,
      };
    } finally {
      await context.dispose();
    }
  }

  async deleteQuestionBankQuestions(
    input: DeleteMoodleQuestionBankQuestionsInput,
  ): Promise<DeleteMoodleQuestionBankQuestionsResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const qids = normalizePositiveIntegerList(input.qids, "qids");
    if (qids.length === 0) {
      throw new Error("Provide at least one question id");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const categoryValue = input.categoryValue?.trim()
        || await getWorksheetDefaultQuestionCategory(context, urls);
      const beforeRows = await fetchQuestionBankRows(context, urls, categoryValue, true);
      const beforeQids = new Set(beforeRows.map((row) => row.qid));
      const missingQids = qids.filter((qid) => !beforeQids.has(qid));
      if (missingQids.length > 0) {
        throw new Error(
          `Question ids not found in category ${categoryValue}: ${missingQids.join(", ")}`,
        );
      }

      const deletedCount = await deleteQuestionBankRows(
        context,
        urls,
        categoryValue,
        qids,
      );
      const remainingRows = await fetchQuestionBankRows(context, urls, categoryValue, true);

      await maybeSaveStorageState(context);

      return {
        categoryValue,
        cmid: urls.cmid,
        deletedCount,
        deletedQuestionIds: qids,
        remainingQuestionCount: remainingRows.length,
      };
    } finally {
      await context.dispose();
    }
  }

  async updateContentPage(
    input: UpdateMoodleWorksheetContentPageInput,
  ): Promise<UpdateMoodleWorksheetContentPageResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const contentId = Number(input.contentId);
    if (!Number.isInteger(contentId) || contentId <= 0) {
      throw new Error("contentId must be a positive integer");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(
      urls.origin,
      input.cookieHeader,
      urls.editUrl,
    );

    try {
      const { contentPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-update-content-page-before.html",
      );
      const currentPage = contentPages.find((page) => page.contentId === contentId);
      if (!currentPage) {
        throw new Error(`Content page ${contentId} was not found on worksheet ${urls.cmid}`);
      }

      await updateWorksheetContentPage(
        context,
        urls,
        currentPage,
        input,
      );
      const { contentPages: updatedContentPages } = await loadWorksheetContentPages(
        context,
        urls,
      );
      const updatedContentPage = updatedContentPages.find(
        (page) => page.contentId === contentId,
      );
      if (!updatedContentPage) {
        throw new Error(`Updated content page ${contentId} was not found`);
      }
      await maybeSaveStorageState(context);
      return {
        cmid: urls.cmid,
        contentListUrl: urls.contentListUrl,
        updatedContentPage,
      };
    } finally {
      await context.dispose();
    }
  }

  async updateContentPages(
    input: UpdateMoodleWorksheetContentPagesInput,
  ): Promise<UpdateMoodleWorksheetContentPagesResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }
    if (!Array.isArray(input.contentPages) || input.contentPages.length === 0) {
      throw new Error("Missing contentPages payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(
      urls.origin,
      input.cookieHeader,
      urls.editUrl,
    );

    try {
      const { contentPages: currentPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-update-content-pages-before.html",
      );
      const currentById = new Map(currentPages.map((page) => [page.contentId, page]));
      const requestedIds = new Set<number>();

      for (const requestedPage of input.contentPages) {
        const contentId = Number(requestedPage.contentId);
        if (!Number.isInteger(contentId) || contentId <= 0) {
          throw new Error("Every contentId must be a positive integer");
        }
        if (requestedIds.has(contentId)) {
          throw new Error(`Duplicate contentId in update payload: ${contentId}`);
        }
        requestedIds.add(contentId);
        const currentPage = currentById.get(contentId);
        if (!currentPage) {
          throw new Error(`Content page ${contentId} was not found on worksheet ${urls.cmid}`);
        }
        await updateWorksheetContentPage(context, urls, currentPage, requestedPage);
      }

      const { contentPages: finalPages } = await loadWorksheetContentPages(
        context,
        urls,
        "moodle-update-content-pages-after.html",
      );
      const updatedContentPages = finalPages.filter((page) => requestedIds.has(page.contentId));
      if (updatedContentPages.length !== requestedIds.size) {
        throw new Error(
          `Content update verification failed. Expected ${requestedIds.size}, found ${updatedContentPages.length}`,
        );
      }

      await maybeSaveStorageState(context);
      return {
        cmid: urls.cmid,
        contentListUrl: urls.contentListUrl,
        updatedContentPages,
      };
    } finally {
      await context.dispose();
    }
  }

  async createQuestion(
    input: CreateMoodleWorksheetQuestionInput,
  ): Promise<CreateMoodleWorksheetQuestionResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const questionType = input.questionType?.trim() ?? "";
    if (!questionType) {
      throw new Error("Missing questionType payload");
    }

    const questionName = input.questionName?.trim() ?? "";
    if (!questionName) {
      throw new Error("Missing questionName payload");
    }

    const addonPage = normalizeAddonPage(input.addonPage);
    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const result = await createQuestionInWorksheet(context, urls, {
        addonPage,
        defaultMark: input.defaultMark,
        fieldValues: input.fieldValues,
        questionName,
        questionText: input.questionText,
        questionType,
      });
      await maybeSaveStorageState(context);
      return result;
    } finally {
      await context.dispose();
    }
  }

  async updateExaminerInstructions(
    input: UpdateMoodleWorksheetExaminerInstructionsInput,
  ): Promise<UpdateMoodleWorksheetExaminerInstructionsResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const instructionsHtml = await this.renderWorksheetExaminerInstructions(
      input.worksheetExaminerInstructions,
      input.templateProfile,
    );
    const worksheetName = normalizeResolvedWorksheetName(input.worksheetName ?? null)
      ?? buildWorksheetActivityName(input.worksheetExaminerInstructions);
    if (!instructionsHtml && !worksheetName) {
      throw new Error("Missing worksheetExaminerInstructions payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const settingsUpdate = await updateWorksheetExaminerInstructions(
        context,
        urls,
        instructionsHtml,
        worksheetName,
      );
      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        updatedExaminerInstructions: true,
        worksheetExaminerInstructionsHtml: settingsUpdate.worksheetExaminerInstructionsHtml ?? "",
        worksheetSettingsUrl: urls.settingsUrl,
      };
    } finally {
      await context.dispose();
    }
  }

  async updatePageContent(
    input: UpdateMoodlePageContentInput,
  ): Promise<UpdateMoodlePageContentResult> {
    const pageUrl = input.pageUrl?.trim() ?? "";
    if (!pageUrl) {
      throw new Error("Missing pageUrl payload");
    }

    const pageContentHtml = input.pageContentHtml ?? "";
    if (!pageContentHtml.trim()) {
      throw new Error("Missing pageContentHtml payload");
    }

    const pageName =
      normalizeOptionalString(input.pageName)
      ?? buildWorksheetActivityName(input.pageAutomationMeta);
    const createMode = isPageCreateUrl(pageUrl);
    const templatePageUrl = createMode ? resolvePageTemplateUrl() : null;
    const initialUrl = createMode ? derivePageCreateUrls(pageUrl).createUrl : pageUrl;
    const initialUrls = createMode
      ? derivePageCreateUrls(pageUrl)
      : derivePageSettingsUrls(pageUrl);
    const context = await createAuthenticatedRequestContext(
      initialUrls.origin,
      input.cookieHeader,
      createMode ? initialUrl : (initialUrls as MoodlePageSettingsUrls).settingsUrl,
    );

    try {
      let pageCreationResult: CreateMoodlePageFromTemplateResult | null = null;
      let targetPageUrl = pageUrl;
      if (createMode) {
        pageCreationResult = await createPageFromTemplate(
          context,
          pageUrl,
          templatePageUrl as string,
        );
        targetPageUrl = pageCreationResult.createdPageUrl;
      }

      const urls = derivePageSettingsUrls(targetPageUrl);
      const savedPage = await updateMoodlePageContent(context, urls, pageContentHtml, pageName);
      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        updatedPageContent: true,
        createdPageName: savedPage.pageName ?? pageCreationResult?.createdPageName ?? null,
        createdPageUrl: pageCreationResult?.createdPageUrl ?? null,
        pageContentHtml: savedPage.pageContentHtml,
        pageCreatedFromTemplate: Boolean(pageCreationResult),
        pageSettingsUrl: urls.settingsUrl,
        templateCopiedFieldCount: pageCreationResult?.copiedFieldCount ?? null,
      };
    } finally {
      await context.dispose();
    }
  }

  async updateLabelContent(
    input: UpdateMoodleLabelContentInput,
  ): Promise<UpdateMoodleLabelContentResult> {
    const labelUrl = input.labelUrl?.trim() ?? "";
    if (!labelUrl) {
      throw new Error("Missing labelUrl payload");
    }

    const labelContentHtml =
      normalizeOptionalString(input.labelContentHtml)
      ?? buildWorksheetLessonSectionLabelHtml(input.labelAutomationMeta);
    if (!labelContentHtml?.trim()) {
      throw new Error("Missing labelContentHtml payload");
    }

    const labelName =
      normalizeOptionalString(input.labelName)
      ?? buildWorksheetLessonSectionLabelName(input.labelAutomationMeta);
    const createMode = isLabelCreateUrl(labelUrl);
    const templateLabelUrl = createMode ? resolveLabelTemplateUrl() : null;
    const initialUrl = createMode ? deriveLabelCreateUrls(labelUrl).createUrl : labelUrl;
    const initialUrls = createMode
      ? deriveLabelCreateUrls(labelUrl)
      : deriveLabelSettingsUrls(labelUrl);
    const context = await createAuthenticatedRequestContext(
      initialUrls.origin,
      input.cookieHeader,
      createMode ? initialUrl : (initialUrls as MoodleLabelSettingsUrls).settingsUrl,
    );

    try {
      let labelCreationResult: CreateMoodleLabelFromTemplateResult | null = null;
      let targetLabelUrl = labelUrl;
      if (createMode) {
        labelCreationResult = await createLabelFromTemplate(
          context,
          labelUrl,
          templateLabelUrl as string,
        );
        targetLabelUrl = labelCreationResult.createdLabelUrl;
      }

      const urls = deriveLabelSettingsUrls(targetLabelUrl);
      const savedLabel = await updateMoodleLabelContent(
        context,
        urls,
        labelContentHtml,
        labelName,
      );
      await maybeSaveStorageState(context);

      return {
        cmid: urls.cmid,
        createdLabelName: savedLabel.labelName ?? labelCreationResult?.createdLabelName ?? null,
        createdLabelUrl: labelCreationResult?.createdLabelUrl ?? null,
        labelContentHtml: savedLabel.labelContentHtml,
        labelCreatedFromTemplate: Boolean(labelCreationResult),
        labelSettingsUrl: urls.settingsUrl,
        templateCopiedFieldCount: labelCreationResult?.copiedFieldCount ?? null,
        updatedLabelContent: true,
      };
    } finally {
      await context.dispose();
    }
  }

  async createTopic(
    input: CreateMoodleTopicInput,
  ): Promise<CreateMoodleTopicResult> {
    const clusterUrl = input.clusterUrl?.trim() ?? "";
    if (!clusterUrl) {
      throw new Error("Missing clusterUrl payload");
    }

    const topicName = input.topicName?.trim() ?? "";
    if (!topicName) {
      throw new Error("Missing topicName payload");
    }

    const bootstrapOrigin = new URL(clusterUrl).origin;
    const context = await createAuthenticatedRequestContext(
      bootstrapOrigin,
      input.cookieHeader,
      clusterUrl,
    );

    try {
      const clusterUrls = await resolveCourseSectionUrls(context, clusterUrl);
      const result = await createTopicInCourseSection(
        context,
        clusterUrls,
        topicName,
        normalizeOptionalString(input.topicSummaryHtml),
      );
      await maybeSaveStorageState(context);
      return result;
    } finally {
      await context.dispose();
    }
  }

  async inspectWorksheetTemplate(
    input: InspectMoodleWorksheetTemplateInput,
  ): Promise<MoodleWorksheetTemplateSnapshot> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const urls = deriveUrls(worksheetUrl);
    const context = await createAuthenticatedRequestContext(
      urls.origin,
      input.cookieHeader,
      urls.settingsUrl,
    );

    try {
      const snapshot = await inspectWorksheetTemplate(context, worksheetUrl);
      await maybeSaveStorageState(context);
      return snapshot;
    } finally {
      await context.dispose();
    }
  }

  async inspectMoodleModuleTemplate(
    input: InspectMoodleModuleTemplateInput,
  ): Promise<MoodleModuleTemplateSnapshot> {
    const moduleUrl = input.moduleUrl?.trim() ?? "";
    if (!moduleUrl) {
      throw new Error("Missing moduleUrl payload");
    }
    if (!MOODLE_MODULE_TEMPLATE_KINDS.includes(input.moduleKind)) {
      throw new Error("Unsupported Moodle module template kind");
    }

    const urls = deriveMoodleModuleTemplateUrls(moduleUrl);
    const context = await createAuthenticatedRequestContext(
      urls.origin,
      input.cookieHeader,
      urls.settingsUrl,
    );

    try {
      const snapshot = await inspectMoodleModuleTemplate(
        context,
        input.moduleKind,
        moduleUrl,
      );
      await maybeSaveStorageState(context);
      return snapshot;
    } finally {
      await context.dispose();
    }
  }

  async createWorksheetFromTemplate(
    input: CreateMoodleWorksheetFromTemplateInput,
  ): Promise<CreateMoodleWorksheetFromTemplateResult> {
    const createWorksheetUrl = input.createWorksheetUrl?.trim() ?? "";
    const templateProfile = input.templateProfile?.trim() || "literature";
    const configuredTemplate = await this.templateSettingsService.getWorksheetTemplate(
      templateProfile,
    );
    const sourceWorksheetUrl = resolveWorksheetTemplateUrl(
      input.sourceWorksheetUrl || configuredTemplate?.sourceUrl,
    );
    if (!createWorksheetUrl) {
      throw new Error("Missing createWorksheetUrl payload");
    }

    const createUrls = deriveWorksheetCreateUrls(createWorksheetUrl);
    const context = await createAuthenticatedRequestContext(
      createUrls.origin,
      input.cookieHeader,
      createUrls.createUrl,
    );

    try {
      const result = await createWorksheetFromTemplate(
        context,
        createWorksheetUrl,
        sourceWorksheetUrl,
        {},
        collectMoodleTemplateFixedOverrides(configuredTemplate),
      );
      await maybeSaveStorageState(context);
      return result;
    } finally {
      await context.dispose();
    }
  }

  async ensureStudenthoodAssignment(
    input: EnsureMoodleStudenthoodAssignmentInput,
  ): Promise<EnsureMoodleStudenthoodAssignmentResult> {
    const targetCreateUrl = input.targetCreateUrl?.trim() ?? "";
    const target = parseMoodleWorksheetBatchTarget(targetCreateUrl);
    const credentials = resolveAutomatedMoodleCredentials(input.credentials, false);
    if (!credentials) {
      throw new Error("Moodle username and password are required for this transfer.");
    }
    const workTitle = normalizeInlineText(input.workTitle);
    if (!workTitle || workTitle.length > 240) {
      throw new Error("Studenthood assignment workTitle is missing or too long.");
    }

    const initialStorageState = await refreshAuthenticatedStorageState(
      targetCreateUrl,
      credentials,
      { allowConfiguredFallback: false, persist: false },
    );
    if (!initialStorageState || typeof initialStorageState === "string") {
      throw new Error("Could not create an ephemeral Moodle session.");
    }

    const proxy = resolveMoodleProxy();
    const context = await request.newContext({
      ignoreHTTPSErrors: true,
      storageState: initialStorageState,
      ...(proxy ? { proxy } : {}),
    });
    try {
      const assignment = await ensureMoodleStudenthoodAssignmentActivity(
        context,
        target,
        workTitle,
      );
      return { ...assignment, target };
    } finally {
      await context.dispose();
    }
  }

  async publishTeacherGuideBook(
    input: PublishMoodleTeacherGuideBookInput,
  ): Promise<PublishMoodleTeacherGuideBookResult> {
    const targetCreateUrl = input.targetCreateUrl?.trim() ?? "";
    const target = parseMoodleWorksheetBatchTarget(targetCreateUrl);
    const credentials = resolveAutomatedMoodleCredentials(input.credentials, false);
    if (!credentials) {
      throw new Error("Moodle username and password are required for this transfer.");
    }
    const designProfile = input.designProfile ?? "default";
    if (!(["default", "gemara"] as const).includes(designProfile)) {
      throw new Error("Unsupported teacher guide design profile.");
    }

    const workTitle = normalizeInlineText(input.workTitle);
    if (!workTitle || workTitle.length > 240) {
      throw new Error("Teacher guide workTitle is missing or too long.");
    }
    if (!Array.isArray(input.lessons)) {
      throw new Error("Teacher guide lessons payload must be an array.");
    }
    if (input.lessons.length > 100) {
      throw new Error("Teacher guide can contain at most 100 worksheet lessons.");
    }
    if ((input.guideContentHtml?.length ?? 0) > 5_000_000) {
      throw new Error("Teacher guide content is too large.");
    }

    const lessons = input.lessons.map((lesson, index) => {
      const lessonName = normalizeInlineText(lesson.lessonName);
      if (!lessonName || lessonName.length > 300) {
        throw new Error(`Teacher guide lesson ${index + 1} has an invalid name.`);
      }
      const worksheetUrl = assertAllowedMoodleUrl(lesson.worksheetUrl?.trim() ?? "");
      if (
        worksheetUrl.origin !== target.origin
        || !/\/mod\/moeworksheets\/view\.php$/u.test(worksheetUrl.pathname)
        || !/^\d+$/u.test(worksheetUrl.searchParams.get("id") ?? "")
      ) {
        throw new Error(`Teacher guide lesson ${index + 1} has an invalid worksheet URL.`);
      }
      const moduleXml = lesson.moduleXml?.trim() ?? "";
      if (moduleXml.length > 10_000_000) {
        throw new Error(`Teacher guide lesson ${index + 1} XML is too large.`);
      }
      return {
        lessonName,
        moduleXml: moduleXml || undefined,
        worksheetUrl: worksheetUrl.toString(),
      };
    });
    const chapters = buildTeacherGuideBookChapters({
      designProfile,
      guideContentHtml: input.guideContentHtml,
      lessons,
      workTitle,
    });

    const initialStorageState = await refreshAuthenticatedStorageState(
      targetCreateUrl,
      credentials,
      { allowConfiguredFallback: false, persist: false },
    );
    if (!initialStorageState || typeof initialStorageState === "string") {
      throw new Error("Could not create an ephemeral Moodle session.");
    }

    const context = await createAuthenticatedRequestContext(
      target.origin,
      undefined,
      targetCreateUrl,
      {
        allowConfiguredFallback: false,
        credentials,
        storageState: initialStorageState,
      },
    );
    try {
      const book = await createMoodleBookActivity(
        context,
        target,
        workTitle,
        input.beforeModuleId,
      );
      for (let index = 0; index < chapters.length; index += 1) {
        await createMoodleBookChapter(
          context,
          target.origin,
          book.bookCmid,
          chapters[index],
          index,
        );
      }
      await verifyMoodleBookChapters(
        context,
        book.bookUrl,
        chapters.map((chapter) => chapter.title),
      );
      return {
        ...book,
        chapters: chapters.map(({ questionCount, title }) => ({ questionCount, title })),
        target,
      };
    } finally {
      await context.dispose();
    }
  }

  async syncWorksheetBatch(
    input: SyncMoodleWorksheetBatchInput,
    options: SyncMoodleWorksheetBatchOptions = {},
  ): Promise<SyncMoodleWorksheetBatchResult> {
    const targetCreateUrl = input.targetCreateUrl?.trim() ?? "";
    const target = parseMoodleWorksheetBatchTarget(targetCreateUrl);
    const credentials = resolveAutomatedMoodleCredentials(input.credentials, false);
    if (!credentials) {
      throw new Error("Moodle username and password are required for this transfer.");
    }
    if (!Array.isArray(input.worksheets) || input.worksheets.length === 0) {
      throw new Error("At least one approved worksheet is required for this transfer.");
    }
    if (input.worksheets.length > 100) {
      throw new Error("A single transfer can contain at most 100 worksheets.");
    }

    const clientIds = new Set<string>();
    for (const worksheet of input.worksheets) {
      const clientId = worksheet.clientId?.trim() ?? "";
      if (!clientId || clientId.length > 200 || clientIds.has(clientId)) {
        throw new Error("Every worksheet must have a unique clientId.");
      }
      clientIds.add(clientId);
    }

    const initialStorageState = await refreshAuthenticatedStorageState(
      targetCreateUrl,
      credentials,
      { allowConfiguredFallback: false, persist: false },
    );
    if (!initialStorageState || typeof initialStorageState === "string") {
      throw new Error("Could not create an ephemeral Moodle session.");
    }

    const proxy = resolveMoodleProxy();
    const context = await request.newContext({
      ignoreHTTPSErrors: true,
      storageState: initialStorageState,
      ...(proxy ? { proxy } : {}),
    });

    try {
      const results: SyncMoodleWorksheetBatchResult["results"] = [];
      for (const worksheet of input.worksheets) {
        const clientId = worksheet.clientId;
        const worksheetInput = omitWorksheetBatchMetadata(worksheet);
        let item: SyncMoodleWorksheetBatchItemResult;
        try {
          const result = await this.syncWorksheet(
            {
              ...worksheetInput,
              persistStorageState: false,
              worksheetUrl: targetCreateUrl,
            },
            context,
          );
          item = { clientId, result, status: "success" };
        } catch (error) {
          item = {
            clientId,
            error: error instanceof Error ? error.message : "Moodle worksheet transfer failed.",
            status: "error",
          };
        }
        results.push(item);
        await options.onProgress?.({
          completedCount: results.length,
          item,
          totalCount: input.worksheets.length,
        });
      }

      return { results, target };
    } finally {
      await context.dispose();
    }
  }

  async syncWorksheet(
    input: SyncMoodleWorksheetInput,
    sharedContext?: APIRequestContext,
  ): Promise<SyncMoodleWorksheetResult> {
    const worksheetUrl = input.worksheetUrl?.trim() ?? "";
    if (!worksheetUrl) {
      throw new Error("Missing worksheetUrl payload");
    }

    const templateProfile = input.templateProfile?.trim() || "literature";
    const configuredTemplate = await this.templateSettingsService.getWorksheetTemplate(
      templateProfile,
    );
    const moduleXml = isConfiguredDynamicCollectionEnabled(
      configuredTemplate,
      "worksheet.questions",
    )
      ? input.moduleXml?.trim() ?? ""
      : "";
    const normalizedContentPages = isConfiguredDynamicCollectionEnabled(
      configuredTemplate,
      "worksheet.contentPages",
    )
      ? normalizeSyncWorksheetContentPages(input.contentPages)
      : [];
    const renderedWorksheetExaminerInstructionsHtml = await this.renderWorksheetExaminerInstructions(
      input.worksheetExaminerInstructions,
      templateProfile,
    );
    const worksheetExaminerInstructionsHtml = resolveConfiguredDynamicValue(
      configuredTemplate,
      "worksheet.instructionsHtml",
      renderedWorksheetExaminerInstructionsHtml,
    );
    const worksheetNameParts = buildWorksheetActivityNameParts(
      input.worksheetExaminerInstructions,
    );
    const worksheetNameFromInstructions = normalizeResolvedWorksheetName(input.worksheetName ?? null)
      ?? normalizeResolvedWorksheetName(
        resolveConfiguredDynamicValue(
          configuredTemplate,
          "worksheet.name",
          buildWorksheetActivityName(input.worksheetExaminerInstructions),
          {
            "{{lesson.name}}": worksheetNameParts?.lessonName,
            "{{lesson.number}}": worksheetNameParts?.lessonNumber,
            "{{work.name}}": worksheetNameParts?.workName,
          },
        ),
      );
    if (!moduleXml && normalizedContentPages.length === 0) {
      throw new Error("Missing moduleXml payload and contentPages payload");
    }

    const createMode = isWorksheetCreateUrl(worksheetUrl);
    const templateWorksheetUrl = createMode
      ? resolveWorksheetTemplateUrl(
          input.templateWorksheetUrl || configuredTemplate?.sourceUrl,
        )
      : input.templateWorksheetUrl?.trim() ?? "";
    const fixedFieldOverrides = collectMoodleTemplateFixedOverrides(configuredTemplate);

    const relaxedMatching = input.relaxedMatching ?? DEFAULT_RELAXED_MATCHING;
    const respectPageNumbers = input.respectPageNumbers ?? true;
    const normalizePageNumbers = input.normalizePageNumbers ?? false;
    const clearWorksheetQuestionBankCategory =
      input.clearWorksheetQuestionBankCategory ?? true;
    const initialUrl = createMode ? deriveWorksheetCreateUrls(worksheetUrl).createUrl : worksheetUrl;
    const context = sharedContext ?? await createAuthenticatedRequestContext(
      new URL(initialUrl).origin,
      input.cookieHeader,
      initialUrl,
      {
        allowConfiguredFallback: !input.credentials && !input.authStorageState,
        credentials: input.credentials,
        storageState: input.authStorageState,
      },
    );

    try {
      const syncStartedAt = Date.now();
      this.logger.log(
        `syncWorksheet:start createMode=${createMode} worksheetUrl=${worksheetUrl}`,
      );
      let worksheetCreationResult: CreateMoodleWorksheetFromTemplateResult | null = null;
      let targetWorksheetUrl = worksheetUrl;
      if (createMode) {
        this.logger.log("syncWorksheet:creating worksheet from template");
        worksheetCreationResult = await createWorksheetFromTemplate(
          context,
          worksheetUrl,
          templateWorksheetUrl,
          {
            ...(worksheetNameFromInstructions
              ? { name: worksheetNameFromInstructions }
              : {}),
            ...(worksheetExaminerInstructionsHtml !== null
              ? { "introeditor[text]": worksheetExaminerInstructionsHtml }
              : {}),
          },
          fixedFieldOverrides,
        );
        targetWorksheetUrl = worksheetCreationResult.createdWorksheetUrl;
        this.logger.log(
          `syncWorksheet:worksheet created cmid=${worksheetCreationResult.createdWorksheetCmid}`,
        );
      }

      const urls = deriveUrls(targetWorksheetUrl);
      let effectiveModuleXml = moduleXml;
      let createdExternalActivities: MoodleExternalActivitySummary[] = [];
      if (
        moduleXml.includes("data-word-external-activity")
        && input.prepareExternalActivities !== false
      ) {
        const activityTypes: MoodleExternalActivityType[] = [
          "choice",
          "forum",
          "stickynotes",
          "wordcloud",
        ];
        const templateEntries = await Promise.all(activityTypes.map(async (activityType) => {
          const template = await this.templateSettingsService.getMoodleModuleTemplate(
            templateProfile,
            activityType,
          );
          return [activityType, {
            fixedFieldOverrides: collectMoodleTemplateFixedOverrides(template),
            sourceUrl: template?.sourceUrl ?? null,
          }] as const;
        }));
        const activityTemplates = Object.fromEntries(templateEntries) as Record<
          MoodleExternalActivityType,
          MoodleExternalActivityTemplateConfig
        >;
        const prepared = await prepareModuleXmlExternalActivities(
          context,
          worksheetUrl,
          urls,
          moduleXml,
          activityTemplates,
        );
        effectiveModuleXml = prepared.moduleXml;
        createdExternalActivities = prepared.createdExternalActivities;
        this.logger.log(
          `syncWorksheet:prepared external activities count=${createdExternalActivities.length}`,
        );
      }
      const moduleQuestions = effectiveModuleXml
        ? parseModuleXmlQuestions(effectiveModuleXml)
        : [];
      const effectiveContentPages = normalizePageNumbers
        ? applySequentialContentPageNumbers(normalizedContentPages, moduleQuestions)
        : normalizedContentPages;
      this.logger.log(`syncWorksheet:clearing existing questions cmid=${urls.cmid}`);
      const deletedQuestionCount = await clearExistingQuestions(context, urls);
      this.logger.log(
        `syncWorksheet:cleared existing questions count=${deletedQuestionCount}`,
      );
      const {
        deletedCount: deletedContentCount,
      } = await clearExistingContentPages(context, urls);
      this.logger.log(
        `syncWorksheet:cleared existing content count=${deletedContentCount}`,
      );
      let createdContentPages: Array<{
        contentId: number;
        contentName: string;
        pageNumber: number | null;
      }> = [];
      let finalContentPages: ContentPageSummary[] = [];

      let syncedQuestionCount = 0;
      let finalQuestionCount = 0;
      let importedCategory: string | null = null;
      let missingQuestionNames: string[] = [];
      let finalSlotSummaries: SlotSummary[] = [];
      let moduleQuestionCount = 0;
      let questionBatchCount = 0;
      let savedWorksheetExaminerInstructionsHtml: string | null = null;
      let savedWorksheetName: string | null = null;

      if (effectiveModuleXml) {
        moduleQuestionCount = moduleQuestions.length;
        const worksheetCategoryValue = await getWorksheetDefaultQuestionCategory(context, urls);
        if (clearWorksheetQuestionBankCategory) {
          this.logger.log(
            `syncWorksheet:clearing worksheet default question category=${worksheetCategoryValue}`,
          );
          const deletedBankQuestionCount = await clearQuestionBankCategory(
            context,
            urls,
            worksheetCategoryValue,
          );
          this.logger.log(
            `syncWorksheet:cleared worksheet default question category count=${deletedBankQuestionCount}`,
          );
        }
        const directlyCreatedQuestions = moduleQuestions.filter((question) =>
          DIRECT_CREATE_QUESTION_TYPES.has(question.type.toLowerCase()),
        );
        const importableQuestions = moduleQuestions.filter((question) =>
          !DIRECT_CREATE_QUESTION_TYPES.has(question.type.toLowerCase()),
        );
        let selected: SelectedQuestion[] = [];
        let missing: string[] = [];
        let importedBatchCount = 0;

        if (importableQuestions.length > 0) {
          const importableModuleXml = directlyCreatedQuestions.length > 0
            ? removeDirectCreateQuestionsFromModuleXml(effectiveModuleXml)
            : effectiveModuleXml;
          this.logger.log(
            `syncWorksheet:importing moduleXml questions count=${importableQuestions.length}`,
          );
          const importResultPage = await importModuleXml(context, urls, importableModuleXml);
          this.logger.log("syncWorksheet:moduleXml import finished");
          const importedCategoryValue = await resolveCategoryValue(
            context,
            urls,
            importResultPage,
            input.categoryValue,
          );
          this.logger.log(
            `syncWorksheet:resolved imported category=${importedCategoryValue}`,
          );
          const bankRows = await fetchQuestionBankRows(context, urls, importedCategoryValue);
          this.logger.log(
            `syncWorksheet:fetched question bank rows count=${bankRows.length}`,
          );
          ({ selected, missing } = selectQuestionsInModuleOrder(
            importableQuestions,
            bankRows,
            relaxedMatching,
          ));

          if (selected.length === 0 && relaxedMatching) {
            selected = bankRows.map((row) => ({
              rawName: row.rowName,
              pageNumber: null,
              fieldName: row.fieldName,
              qid: row.qid,
              bankName: row.rowName,
            }));
            missing = [];
          }
          if (selected.length === 0) {
            throw new Error("No questions were mapped/found in question bank rows.");
          }
          if (normalizePageNumbers) {
            selected = applySequentialModulePageNumbers(selected, moduleQuestions);
          }

          if (importedCategoryValue.trim() !== worksheetCategoryValue.trim()) {
            this.logger.log(
              `syncWorksheet:moving imported questions to worksheet default category=${worksheetCategoryValue} selected=${selected.length}`,
            );
            await moveQuestionBankRowsToCategory(
              context,
              urls,
              importedCategoryValue,
              worksheetCategoryValue,
              selected.map((question) => question.qid),
            );
            this.logger.log("syncWorksheet:question bank move finished");
          } else {
            this.logger.log("syncWorksheet:imported questions already use worksheet default category");
          }

        }

        const sequentialPageNumberMap = normalizePageNumbers
          ? buildSequentialModulePageNumberMap(moduleQuestions)
          : null;
        const resolveTargetPageNumber = (question: ParsedModuleQuestion): number => {
          const sourcePageNumber = question.pageNumber ?? 1;
          return sequentialPageNumberMap?.get(sourcePageNumber) ?? sourcePageNumber;
        };
        const orderedPageNumbers = Array.from(
          new Set(moduleQuestions.map(resolveTargetPageNumber)),
        );

        for (const pageNumber of orderedPageNumbers) {
          const importedPageQuestions = selected.filter((question) =>
            (question.pageNumber ?? 1) === pageNumber,
          );
          if (importedPageQuestions.length > 0) {
            this.logger.log(
              `syncWorksheet:adding imported questions page=${pageNumber} selected=${importedPageQuestions.length}`,
            );
            const importedWorksheet = await addQuestionsToWorksheet(
              context,
              urls,
              importedPageQuestions,
              respectPageNumbers,
            );
            importedBatchCount += importedWorksheet.batchCount;
          }

          const directPageQuestions = directlyCreatedQuestions.filter(
            (question) => resolveTargetPageNumber(question) === pageNumber,
          );
          for (const question of directPageQuestions) {
            this.logger.log(
              `syncWorksheet:creating ${question.type} question directly page=${pageNumber} name=${question.rawName}`,
            );
            await createQuestionInWorksheet(context, urls, {
              addonPage: pageNumber,
              defaultMark: question.defaultMark,
              fieldValues: question.idnumber ? { idnumber: question.idnumber } : undefined,
              questionName: question.rawName,
              questionText: question.questionText,
              questionType: question.type,
            });
          }
        }

        const finalEditPage = await getHtmlPage(
          context,
          urls.editUrl,
          "Final worksheet edit page",
          "moodle-sync-questions-final.html",
        );
        finalSlotSummaries = getWorksheetSlotSummaries(finalEditPage.doc, finalEditPage.url);
        finalQuestionCount = finalSlotSummaries.length;
        if (finalQuestionCount !== moduleQuestionCount) {
          throw new Error(
            `Worksheet slot count mismatch after clean sync. Expected ${moduleQuestionCount}, got ${finalQuestionCount}.`,
          );
        }
        importedCategory = worksheetCategoryValue;
        syncedQuestionCount = selected.length + directlyCreatedQuestions.length;
        missingQuestionNames = [...missing];
        questionBatchCount = importedBatchCount + directlyCreatedQuestions.length;
      } else {
        finalQuestionCount = 0;
      }

      ({
        createdContentPages,
        finalContentPages,
      } = await createWorksheetContentPages(
        context,
        urls,
        effectiveContentPages,
        false,
      ));
      await connectCreatedWorksheetContentPages(context, urls, createdContentPages);
      this.logger.log(
        `syncWorksheet:created and connected content pages count=${createdContentPages.length}`,
      );

      if (worksheetExaminerInstructionsHtml || worksheetNameFromInstructions) {
        this.logger.log("syncWorksheet:updating worksheet settings/examiner instructions");
        const settingsUpdate = await updateWorksheetExaminerInstructions(
          context,
          urls,
          worksheetExaminerInstructionsHtml,
          worksheetNameFromInstructions,
        );
        savedWorksheetExaminerInstructionsHtml = settingsUpdate.worksheetExaminerInstructionsHtml;
        savedWorksheetName = settingsUpdate.worksheetName;
      }

      const finalWorksheetName =
        savedWorksheetName?.trim()
        || worksheetCreationResult?.createdWorksheetName?.trim()
        || "";
      if (finalWorksheetName) {
        const categoryUpdate = await syncWorksheetDefaultQuestionCategoryMetadata(
          context,
          urls,
          finalWorksheetName,
        );
        this.logger.log(
          `syncWorksheet:default question category synced categoryId=${categoryUpdate.categoryId} updated=${categoryUpdate.updated}`,
        );
      }

      if (createMode) {
        await orderWorksheetSectionActivities(context, targetWorksheetUrl, urls);
      }
      if (input.persistStorageState ?? true) {
        await maybeSaveStorageState(context);
      }
      this.logger.log(
        `syncWorksheet:done cmid=${urls.cmid} durationMs=${Date.now() - syncStartedAt}`,
      );

      return {
        cmid: urls.cmid,
        editUrl: urls.editUrl,
        contentListUrl: urls.contentListUrl,
        createdExternalActivities,
        createdContentPages,
        deletedContentCount,
        deletedQuestionCount,
        finalContentCount: finalContentPages.length,
        finalQuestionCount,
        finalSlotSummaries,
        importedCategory,
        missingQuestionCount: missingQuestionNames.length,
        missingQuestionNames,
        moduleQuestionCount,
        questionBatchCount,
        respectPageNumbers,
        syncedQuestionCount,
        templateCopiedFieldCount: worksheetCreationResult?.copiedFieldCount ?? null,
        templateWorksheetUrl: createMode ? templateWorksheetUrl : null,
        worksheetCreatedName:
          savedWorksheetName
          ?? worksheetCreationResult?.createdWorksheetName
          ?? null,
        worksheetCreatedUrl: worksheetCreationResult?.createdWorksheetUrl ?? null,
        worksheetCreatedFromTemplate: Boolean(worksheetCreationResult),
        updatedExaminerInstructions: Boolean(savedWorksheetExaminerInstructionsHtml),
        worksheetExaminerInstructionsHtml: savedWorksheetExaminerInstructionsHtml,
        worksheetSettingsUrl: urls.settingsUrl,
      };
    } finally {
      if (!sharedContext) {
        await context.dispose();
      }
    }
  }

  async syncQuestions(input: SyncMoodleQuestionsInput): Promise<SyncMoodleQuestionsResult> {
    const moduleXml = input.moduleXml?.trim() ?? "";
    if (!moduleXml) {
      throw new Error("Missing moduleXml payload");
    }

    const moduleQuestions = parseModuleXmlQuestions(moduleXml);
    const directlyCreatedQuestions = moduleQuestions.filter((question) =>
      DIRECT_CREATE_QUESTION_TYPES.has(question.type.toLowerCase()),
    );
    const importableQuestions = moduleQuestions.filter((question) =>
      !DIRECT_CREATE_QUESTION_TYPES.has(question.type.toLowerCase()),
    );
    const urls = deriveUrls(input.editUrl);
    const clearExisting = input.clearExisting ?? DEFAULT_CLEAR_EXISTING;
    const normalizePageNumbers = input.normalizePageNumbers ?? false;
    const relaxedMatching = input.relaxedMatching ?? DEFAULT_RELAXED_MATCHING;
    const respectPageNumbers = input.respectPageNumbers ?? false;
    const skipQuestionBankMove = input.skipQuestionBankMove ?? false;
    const clearWorksheetQuestionBankCategory =
      input.clearWorksheetQuestionBankCategory ?? false;
    const reuseImportedCategory = input.reuseImportedCategory?.trim() ?? "";
    const context = await createAuthenticatedRequestContext(urls.origin, input.cookieHeader, urls.editUrl);

    try {
      const syncStartedAt = Date.now();
      this.logger.log(`syncQuestions:start editUrl=${input.editUrl}`);
      let clearedQuestions = 0;
      if (clearExisting) {
        this.logger.log("syncQuestions:clearing existing questions");
        clearedQuestions = await clearExistingQuestions(context, urls);
        this.logger.log(`syncQuestions:cleared existing count=${clearedQuestions}`);
      }

      const needsWorksheetCategory =
        !skipQuestionBankMove
        || clearWorksheetQuestionBankCategory
        || directlyCreatedQuestions.length > 0;
      const worksheetCategoryValue = needsWorksheetCategory
        ? await getWorksheetDefaultQuestionCategory(context, urls)
        : null;
      if (clearWorksheetQuestionBankCategory && worksheetCategoryValue) {
        if (
          reuseImportedCategory
          && reuseImportedCategory.trim() === worksheetCategoryValue.trim()
          && importableQuestions.length > 0
        ) {
          throw new Error(
            "Cannot clear and reuse the same worksheet question category. Import the questions again or disable category clearing.",
          );
        }
        this.logger.log(
          `syncQuestions:clearing worksheet default question category=${worksheetCategoryValue}`,
        );
        const deletedBankQuestionCount = await clearQuestionBankCategory(
          context,
          urls,
          worksheetCategoryValue,
        );
        this.logger.log(
          `syncQuestions:cleared worksheet default question category count=${deletedBankQuestionCount}`,
        );
      }

      let importedCategoryValue = reuseImportedCategory;
      if (importedCategoryValue && importableQuestions.length > 0) {
        this.logger.log(
          `syncQuestions:reusing imported category=${importedCategoryValue} questionCount=${importableQuestions.length}`,
        );
      } else if (importableQuestions.length > 0) {
        const importableModuleXml = directlyCreatedQuestions.length > 0
          ? removeDirectCreateQuestionsFromModuleXml(moduleXml)
          : moduleXml;
        this.logger.log(
          `syncQuestions:importing moduleXml questionCount=${importableQuestions.length}`,
        );
        const importResultPage = await importModuleXml(context, urls, importableModuleXml);
        this.logger.log("syncQuestions:moduleXml import finished");
        importedCategoryValue = await resolveCategoryValue(
          context,
          urls,
          importResultPage,
          input.categoryValue,
        );
      }
      let selected: SelectedQuestion[] = [];
      let missing: string[] = [];
      if (importableQuestions.length > 0) {
        this.logger.log(`syncQuestions:resolved imported category=${importedCategoryValue}`);
        const bankRows = await fetchQuestionBankRows(context, urls, importedCategoryValue);
        this.logger.log(`syncQuestions:fetched question bank rows count=${bankRows.length}`);
        ({ selected, missing } = selectQuestionsInModuleOrder(
          importableQuestions,
          bankRows,
          relaxedMatching,
        ));

        if (selected.length === 0 && relaxedMatching) {
          selected = bankRows.map((row) => ({
            rawName: row.rowName,
            pageNumber: null,
            fieldName: row.fieldName,
            qid: row.qid,
            bankName: row.rowName,
          }));
          missing = [];
        }

        if (selected.length === 0) {
          throw new Error("No questions were mapped/found in question bank rows.");
        }
      }

      let overriddenPageNumberCount = 0;
      if (input.questionPageNumbers && Object.keys(input.questionPageNumbers).length > 0) {
        const overridden = applyQuestionPageNumberOverrides(selected, input.questionPageNumbers);
        selected = overridden.questions;
        overriddenPageNumberCount = overridden.overrideCount;
      } else if (normalizePageNumbers) {
        selected = applySequentialModulePageNumbers(selected, moduleQuestions);
      }

      let finalQuestionCategoryValue = importedCategoryValue || worksheetCategoryValue || "";
      if (!skipQuestionBankMove && selected.length > 0) {
        if (!worksheetCategoryValue) {
          throw new Error("Could not resolve worksheet default question category");
        }
        if (importedCategoryValue.trim() !== worksheetCategoryValue.trim()) {
          this.logger.log(
            `syncQuestions:moving imported questions to worksheet default category=${worksheetCategoryValue} selected=${selected.length}`,
          );
          await moveQuestionBankRowsToCategory(
            context,
            urls,
            importedCategoryValue,
            worksheetCategoryValue,
            selected.map((question) => question.qid),
          );
          this.logger.log("syncQuestions:question bank move finished");
        } else {
          this.logger.log("syncQuestions:imported questions already use worksheet default category");
        }
        finalQuestionCategoryValue = worksheetCategoryValue;
      }

      this.logger.log(
        `syncQuestions:adding questions to worksheet imported=${selected.length} direct=${directlyCreatedQuestions.length} respectPageNumbers=${respectPageNumbers}`,
      );
      const sequentialPageNumberMap = normalizePageNumbers
        ? buildSequentialModulePageNumberMap(moduleQuestions)
        : null;
      const normalizedOverrides = new Map(
        Object.entries(input.questionPageNumbers ?? {}).map(([name, pageNumber]) => [
          normalizeQuestionName(name),
          Number(pageNumber),
        ]),
      );
      const resolveDirectPageNumber = (question: ParsedModuleQuestion): number => {
        const override = normalizedOverrides.get(question.normalizedName);
        if (Number.isInteger(override) && (override as number) > 0) {
          return override as number;
        }
        const sourcePageNumber = question.pageNumber ?? 1;
        return sequentialPageNumberMap?.get(sourcePageNumber) ?? sourcePageNumber;
      };
      overriddenPageNumberCount += directlyCreatedQuestions.filter((question) =>
        normalizedOverrides.has(question.normalizedName),
      ).length;

      const orderedPageNumbers = Array.from(
        new Set(moduleQuestions.map(resolveDirectPageNumber)),
      );
      let questionBatchCount = 0;
      let finalWorksheet: {
        batchCount: number;
        slotCount: number;
        slotSummaries: SlotSummary[];
      } | null = null;
      const directSelectedQuestionIds: SyncMoodleQuestionsResult["selectedQuestionIds"] = [];

      for (const pageNumber of orderedPageNumbers) {
        const importedPageQuestions = selected.filter(
          (question) => (question.pageNumber ?? 1) === pageNumber,
        );
        if (importedPageQuestions.length > 0) {
          finalWorksheet = await addQuestionsToWorksheet(
            context,
            urls,
            importedPageQuestions,
            respectPageNumbers,
          );
          questionBatchCount += finalWorksheet.batchCount;
        }

        for (const question of directlyCreatedQuestions.filter(
          (candidate) => resolveDirectPageNumber(candidate) === pageNumber,
        )) {
          const created = await createQuestionInWorksheet(context, urls, {
            addonPage: respectPageNumbers ? pageNumber : 1,
            defaultMark: question.defaultMark,
            fieldValues: question.idnumber ? { idnumber: question.idnumber } : undefined,
            questionName: question.rawName,
            questionText: question.questionText,
            questionType: question.type,
          });
          questionBatchCount += 1;
          const createdQuestion = created.createdQuestions[0];
          if (createdQuestion?.questionId) {
            directSelectedQuestionIds.push({
              bankName: createdQuestion.questionName,
              fieldName: `q${createdQuestion.questionId}`,
              moduleName: question.rawName,
              pageNumber,
              qid: createdQuestion.questionId,
            });
          }
        }
      }

      const finalEditPage = await getHtmlPage(
        context,
        urls.editUrl,
        "Final worksheet edit page",
        "moodle-sync-questions-final.html",
      );
      const finalSlotSummaries = getWorksheetSlotSummaries(finalEditPage.doc, finalEditPage.url);
      finalWorksheet = {
        batchCount: questionBatchCount,
        slotCount: finalSlotSummaries.length,
        slotSummaries: finalSlotSummaries,
      };
      this.logger.log(
        `syncQuestions:done slotCount=${finalWorksheet.slotCount} durationMs=${Date.now() - syncStartedAt}`,
      );

      if (clearExisting && finalWorksheet.slotCount !== moduleQuestions.length) {
        throw new Error(
          `Worksheet slot count mismatch after clean sync. Expected ${moduleQuestions.length}, got ${finalWorksheet.slotCount}.`,
        );
      }

      await maybeSaveStorageState(context);

      return {
        editUrl: urls.editUrl,
        cmid: urls.cmid,
        importedCategory: finalQuestionCategoryValue,
        clearedQuestions,
        moduleQuestionCount: moduleQuestions.length,
        mappedQuestions: selected.length + directlyCreatedQuestions.length,
        missingQuestionNames: [...missing],
        normalizedPageNumbers: normalizePageNumbers,
        overriddenPageNumberCount,
        questionBatchCount: finalWorksheet.batchCount,
        finalSlotCount: finalWorksheet.slotCount,
        finalSlotSummaries: finalWorksheet.slotSummaries,
        respectPageNumbers,
        selectedQuestionIds: [
          ...selected.map((question) => ({
            qid: question.qid,
            fieldName: question.fieldName,
            pageNumber: question.pageNumber,
            moduleName: question.rawName,
            bankName: question.bankName,
          })),
          ...directSelectedQuestionIds,
        ],
      };
    } finally {
      await context.dispose();
    }
  }
}
