import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import {
  MOODLE_MODULE_TEMPLATE_KINDS,
  MoodleQuestionSyncService,
  type EnsureMoodleStudenthoodAssignmentInput,
  type MoodleModuleTemplateKind,
  type PublishMoodleTeacherGuideBookInput,
  type SyncMoodleWorksheetBatchInput,
} from "./moodle-question-sync.service";
import { ParsedLessonRenderService } from "./parsed-lesson-render.service";
import { TemplateMbzService } from "./template-mbz.service";
import type { LessonCompanionSource, ParsedLesson } from "../word-lesson/types";
import type { TemplateDesignProfile } from "../word-lesson/template-settings/types";
import { WordFlowDraftService } from "./word-flow-draft.service";
import { TemplateSettingsService } from "./template-settings.service";
import { MoodleWorksheetPublishJobService } from "./moodle-worksheet-publish-job.service";
import type { MoodleTemplateConfigurationUpdate } from "./moodle-template-dynamics";
import { GoogleFontsService } from "./google-fonts.service";

function parseTemplateProfileId(value: string): string {
  const profile = value.trim();
  if (/^[a-z0-9][a-z0-9-]{0,79}$/u.test(profile)) {
    return profile;
  }
  throw new BadRequestException("Unknown template profile");
}

function parseMoodleModuleTemplateKind(value: string): MoodleModuleTemplateKind {
  if (MOODLE_MODULE_TEMPLATE_KINDS.includes(value as MoodleModuleTemplateKind)) {
    return value as MoodleModuleTemplateKind;
  }
  throw new BadRequestException("Unknown Moodle module template kind");
}

export function isSecureCredentialRequest(request: Request): boolean {
  const forwardedProtocol = String(request.headers["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const hostname = request.hostname.toLowerCase();
  return (
    request.protocol === "https"
    || forwardedProtocol === "https"
    || hostname === "localhost"
    || hostname === "127.0.0.1"
    || hostname === "::1"
  );
}

function normalizeMoodleWorksheetBatchInput(
  body: SyncMoodleWorksheetBatchInput,
): SyncMoodleWorksheetBatchInput {
  const username = body.credentials?.username?.trim() ?? "";
  const password = body.credentials?.password ?? "";
  if (!username || username.length > 256 || !password || password.length > 1024) {
    throw new BadRequestException("Missing or invalid Moodle credentials");
  }
  if (!body.targetCreateUrl?.trim()) {
    throw new BadRequestException("Missing worksheet create URL");
  }
  if (!Array.isArray(body.worksheets) || body.worksheets.length === 0) {
    throw new BadRequestException("Missing approved worksheets");
  }

  return {
    credentials: { password, username },
    targetCreateUrl: body.targetCreateUrl.trim(),
    worksheets: body.worksheets.map((worksheet) => ({
      ...worksheet,
      clientId: worksheet.clientId?.trim() ?? "",
      templateProfile: parseTemplateProfileId(
        worksheet.templateProfile?.trim() || "literature",
      ),
    })),
  };
}

@Controller()
export class RenderController {
  constructor(
    @Inject(ParsedLessonRenderService)
    private readonly parsedLessonRenderService: ParsedLessonRenderService,
    @Inject(MoodleQuestionSyncService)
    private readonly moodleQuestionSyncService: MoodleQuestionSyncService,
    @Inject(TemplateMbzService)
    private readonly templateMbzService: TemplateMbzService,
    @Inject(WordFlowDraftService)
    private readonly wordFlowDraftService: WordFlowDraftService,
    @Inject(TemplateSettingsService)
    private readonly templateSettingsService: TemplateSettingsService,
    @Inject(MoodleWorksheetPublishJobService)
    private readonly moodleWorksheetPublishJobService: MoodleWorksheetPublishJobService,
    @Inject(GoogleFontsService)
    private readonly googleFontsService: GoogleFontsService,
  ) {}

  @Get("google-fonts")
  @Header("Cache-Control", "public, max-age=86400")
  async listGoogleFonts() {
    return this.googleFontsService.list();
  }

  @Get("template-settings")
  async listTemplateSettings() {
    return this.templateSettingsService.list();
  }

  @Get("template-settings/:profile")
  async getTemplateSettings(@Param("profile") profile: string) {
    return this.templateSettingsService.get(parseTemplateProfileId(profile));
  }

  @Put("template-settings/:profile")
  async saveTemplateSettings(
    @Param("profile") profile: string,
    @Body() body: { settings?: unknown },
  ) {
    if (!body || !("settings" in body)) {
      throw new BadRequestException("Missing template settings payload");
    }
    return this.templateSettingsService.save(parseTemplateProfileId(profile), body.settings);
  }

  @Post("template-settings/:profile/worksheet-template/inspect")
  @HttpCode(HttpStatus.OK)
  async inspectWorksheetTemplate(
    @Param("profile") profile: string,
    @Body() body: { cookieHeader?: string; worksheetUrl?: string },
  ) {
    await this.templateSettingsService.get(parseTemplateProfileId(profile));
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet template URL");
    }
    try {
      return await this.moodleQuestionSyncService.inspectWorksheetTemplate({
        cookieHeader: body.cookieHeader,
        worksheetUrl: body.worksheetUrl.trim(),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to inspect worksheet template";
      throw new BadRequestException(message);
    }
  }

  @Put("template-settings/:profile/worksheet-template")
  async saveWorksheetTemplate(
    @Param("profile") profile: string,
    @Body() body: { cookieHeader?: string; worksheetUrl?: string },
  ) {
    const profileId = parseTemplateProfileId(profile);
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet template URL");
    }
    try {
      const snapshot = await this.moodleQuestionSyncService.inspectWorksheetTemplate({
        cookieHeader: body.cookieHeader,
        worksheetUrl: body.worksheetUrl.trim(),
      });
      return await this.templateSettingsService.saveWorksheetTemplate(profileId, snapshot);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to save worksheet template";
      throw new BadRequestException(message);
    }
  }

  @Delete("template-settings/:profile/worksheet-template")
  async removeWorksheetTemplate(@Param("profile") profile: string) {
    return this.templateSettingsService.removeWorksheetTemplate(
      parseTemplateProfileId(profile),
    );
  }

  @Post("template-settings/:profile/moodle-template/:moduleKind/inspect")
  @HttpCode(HttpStatus.OK)
  async inspectMoodleModuleTemplate(
    @Param("profile") profile: string,
    @Param("moduleKind") moduleKind: string,
    @Body() body: { cookieHeader?: string; moduleUrl?: string },
  ) {
    await this.templateSettingsService.get(parseTemplateProfileId(profile));
    if (!body.moduleUrl?.trim()) {
      throw new BadRequestException("Missing Moodle module template URL");
    }
    try {
      return await this.moodleQuestionSyncService.inspectMoodleModuleTemplate({
        cookieHeader: body.cookieHeader,
        moduleKind: parseMoodleModuleTemplateKind(moduleKind),
        moduleUrl: body.moduleUrl.trim(),
      });
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Failed to inspect Moodle module template";
      throw new BadRequestException(message);
    }
  }

  @Put("template-settings/:profile/moodle-template/:moduleKind")
  async saveMoodleModuleTemplate(
    @Param("profile") profile: string,
    @Param("moduleKind") moduleKind: string,
    @Body() body: {
      configuration?: MoodleTemplateConfigurationUpdate;
      cookieHeader?: string;
      moduleUrl?: string;
    },
  ) {
    const profileId = parseTemplateProfileId(profile);
    const parsedModuleKind = parseMoodleModuleTemplateKind(moduleKind);
    if (!body.moduleUrl?.trim()) {
      throw new BadRequestException("Missing Moodle module template URL");
    }
    try {
      const snapshot = await this.moodleQuestionSyncService.inspectMoodleModuleTemplate({
        cookieHeader: body.cookieHeader,
        moduleKind: parsedModuleKind,
        moduleUrl: body.moduleUrl.trim(),
      });
      return await this.templateSettingsService.saveMoodleModuleTemplate(
        profileId,
        parsedModuleKind,
        snapshot,
        body.configuration,
      );
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Failed to save Moodle module template";
      throw new BadRequestException(message);
    }
  }

  @Patch("template-settings/:profile/moodle-template/:moduleKind")
  async updateMoodleModuleTemplateConfiguration(
    @Param("profile") profile: string,
    @Param("moduleKind") moduleKind: string,
    @Body() body: { configuration?: MoodleTemplateConfigurationUpdate },
  ) {
    if (!body?.configuration) {
      throw new BadRequestException("Missing Moodle template configuration payload");
    }
    return this.templateSettingsService.updateMoodleModuleTemplateConfiguration(
      parseTemplateProfileId(profile),
      parseMoodleModuleTemplateKind(moduleKind),
      body.configuration,
    );
  }

  @Delete("template-settings/:profile/moodle-template/:moduleKind")
  async removeMoodleModuleTemplate(
    @Param("profile") profile: string,
    @Param("moduleKind") moduleKind: string,
  ) {
    return this.templateSettingsService.removeMoodleModuleTemplate(
      parseTemplateProfileId(profile),
      parseMoodleModuleTemplateKind(moduleKind),
    );
  }

  @Post("template-settings/:profile/duplicate")
  @HttpCode(HttpStatus.CREATED)
  async duplicateTemplateSettings(
    @Param("profile") profile: string,
    @Body() body: { label?: unknown; settings?: unknown },
  ) {
    return this.templateSettingsService.duplicate(
      parseTemplateProfileId(profile),
      body?.label,
      body?.settings,
    );
  }

  @Delete("template-settings/:profile")
  async deleteTemplateSettings(@Param("profile") profile: string) {
    return this.templateSettingsService.delete(parseTemplateProfileId(profile));
  }

  @Post("template-settings/:profile/reset")
  @HttpCode(HttpStatus.OK)
  async resetTemplateSettings(@Param("profile") profile: string) {
    return this.templateSettingsService.reset(parseTemplateProfileId(profile));
  }

  @Post("template-settings/preview")
  @HttpCode(HttpStatus.OK)
  async previewTemplateSettings(
    @Body()
    body: {
      group?: "content" | "questions" | "worksheet";
      key?: string;
      profile?: string;
      settings?: unknown;
    },
  ) {
    if (!body.profile || !body.group || !body.key?.trim()) {
      throw new BadRequestException("Missing template preview payload");
    }
    if (
      body.group !== "content"
      && body.group !== "questions"
      && body.group !== "worksheet"
    ) {
      throw new BadRequestException("Unknown template group");
    }
    return this.templateSettingsService.preview({
      group: body.group,
      key: body.key.trim(),
      profile: parseTemplateProfileId(body.profile),
      settings: body.settings,
    });
  }

  @Post("word-flow/drafts")
  @HttpCode(HttpStatus.OK)
  async saveWordFlowDraft(
    @Body()
    body: {
      approved?: boolean;
      designProfile?: TemplateDesignProfile;
      draftKey?: string;
      fileName?: string;
      issueStatus?: Record<string, string>;
      parsedLesson?: ParsedLesson;
      revision?: number;
      sourceFolderUrl?: string | null;
      sourceLessonId?: string | null;
      sourceOrigin?: "drive" | "file" | null;
      templateProfile?: string;
      templateScope?: string;
      templateVersion?: string;
      companionSource?: LessonCompanionSource | null;
    },
  ) {
    if (!body.draftKey?.trim() || !body.fileName?.trim() || !body.parsedLesson) {
      throw new BadRequestException("Missing Word flow draft payload");
    }
    const templateProfile = parseTemplateProfileId(
      body.templateProfile?.trim() || body.designProfile || "literature",
    );
    await this.templateSettingsService.get(templateProfile);

    return this.wordFlowDraftService.save({
      approved: body.approved,
      designProfile: body.designProfile,
      draftKey: body.draftKey,
      fileName: body.fileName,
      issueStatus: body.issueStatus,
      parsedLesson: body.parsedLesson,
      revision: body.revision,
      sourceFolderUrl: body.sourceFolderUrl,
      sourceLessonId: body.sourceLessonId,
      sourceOrigin: body.sourceOrigin,
      templateProfile,
      templateScope: body.templateScope,
      templateVersion: body.templateVersion,
      companionSource: body.companionSource,
    });
  }

  @Post("word-flow/drafts/query")
  @HttpCode(HttpStatus.OK)
  async queryWordFlowDrafts(
    @Body()
    body: {
      includeParsedLesson?: boolean;
      sourceFolderUrl?: string | null;
      sourceLessonIds?: unknown;
    },
  ) {
    const sourceLessonIds = Array.isArray(body.sourceLessonIds)
      ? body.sourceLessonIds.filter((value): value is string => typeof value === "string")
      : [];
    if (sourceLessonIds.length > 500) {
      throw new BadRequestException("Too many lesson ids in draft query");
    }

    return this.wordFlowDraftService.query({
      includeParsedLesson: body.includeParsedLesson === true,
      sourceFolderUrl: body.sourceFolderUrl,
      sourceLessonIds,
    });
  }

  @Post("word-flow/drafts/:draftId/publications")
  @HttpCode(HttpStatus.OK)
  async recordWordFlowDraftPublication(
    @Param("draftId") draftId: string,
    @Body()
    body: {
      cmid?: string | null;
      createdName?: string | null;
      createdUrl?: string;
      targetCreateUrl?: string;
    },
  ) {
    if (!body.createdUrl?.trim() || !body.targetCreateUrl?.trim()) {
      throw new BadRequestException("Missing Word flow publication payload");
    }

    try {
      return await this.wordFlowDraftService.recordPublication(draftId, {
        cmid: body.cmid?.trim() || null,
        createdName: body.createdName?.trim() || null,
        createdUrl: body.createdUrl.trim(),
        targetCreateUrl: body.targetCreateUrl.trim(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to record publication";
      throw new BadRequestException(message);
    }
  }

  @Post("word-flow/drafts/:draftId/approval")
  @HttpCode(HttpStatus.OK)
  async setWordFlowDraftApproval(
    @Param("draftId") draftId: string,
    @Body()
    body: {
      approved?: boolean;
      expectedRevision?: number;
      expectedSavedAt?: string;
    },
  ) {
    if (typeof body.approved !== "boolean") {
      throw new BadRequestException("Missing Word flow approval state");
    }

    try {
      return await this.wordFlowDraftService.setApproval(draftId, {
        approved: body.approved,
        expectedRevision: body.expectedRevision,
        expectedSavedAt: body.expectedSavedAt?.trim() || undefined,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to update approval";
      throw new BadRequestException(message);
    }
  }

  @Post("render/parsed-lesson")
  @HttpCode(HttpStatus.OK)
  async renderParsedLesson(
    @Body()
    body: {
      category?: string;
      designProfile?: TemplateDesignProfile;
      templateProfile?: string;
      parsedLesson?: ParsedLesson;
      previewOnly?: boolean;
      resolveRemoteUrls?: boolean;
      companionSource?: LessonCompanionSource | null;
      splitOptions?: {
        includeAreaOne?: number | boolean;
        pageStartIndex?: number;
      };
    },
  ) {
    if (!body.parsedLesson || !Array.isArray(body.parsedLesson.pages)) {
      throw new BadRequestException("Missing parsedLesson payload");
    }

    return this.parsedLessonRenderService.render({
      category: body.category,
      designProfile: body.designProfile,
      templateProfile: body.templateProfile,
      includeAreaOne: body.splitOptions?.includeAreaOne !== false,
      pageStartIndex: body.splitOptions?.pageStartIndex,
      parsedLesson: body.parsedLesson,
      previewOnly: body.previewOnly,
      resolveRemoteUrls: body.resolveRemoteUrls,
      companionSource: body.companionSource,
    });
  }

  @Post("render/moodle-sync-questions")
  @HttpCode(HttpStatus.OK)
  async syncMoodleQuestions(
    @Body()
    body: {
      clearWorksheetQuestionBankCategory?: boolean;
      editUrl?: string;
      moduleXml?: string;
      categoryValue?: string;
      clearExisting?: boolean;
      cookieHeader?: string;
      normalizePageNumbers?: boolean;
      questionPageNumbers?: Record<string, number>;
      relaxedMatching?: boolean;
      respectPageNumbers?: boolean;
      reuseImportedCategory?: string;
      skipQuestionBankMove?: boolean;
    },
  ) {
    if (!body.editUrl?.trim()) {
      throw new BadRequestException("Missing worksheet edit URL");
    }

    if (!body.moduleXml?.trim()) {
      throw new BadRequestException("Missing moduleXml payload");
    }

    try {
      return await this.moodleQuestionSyncService.syncQuestions({
        clearWorksheetQuestionBankCategory: body.clearWorksheetQuestionBankCategory,
        editUrl: body.editUrl.trim(),
        moduleXml: body.moduleXml,
        categoryValue: body.categoryValue,
        clearExisting: body.clearExisting,
        cookieHeader: body.cookieHeader,
        normalizePageNumbers: body.normalizePageNumbers,
        questionPageNumbers: body.questionPageNumbers,
        relaxedMatching: body.relaxedMatching,
        respectPageNumbers: body.respectPageNumbers,
        reuseImportedCategory: body.reuseImportedCategory,
        skipQuestionBankMove: body.skipQuestionBankMove,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to sync questions to Moodle";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-questions")
  @HttpCode(HttpStatus.OK)
  async listMoodleWorksheetQuestions(
    @Body()
    body: {
      cookieHeader?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      return await this.moodleQuestionSyncService.listQuestions({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to list worksheet questions";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-questions/delete")
  @HttpCode(HttpStatus.OK)
  async deleteMoodleWorksheetQuestions(
    @Body()
    body: {
      cookieHeader?: string;
      deleteAll?: boolean;
      removeIndices?: number[];
      slotIds?: number[];
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      return await this.moodleQuestionSyncService.deleteQuestions({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        deleteAll: body.deleteAll,
        removeIndices: body.removeIndices,
        slotIds: body.slotIds,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to delete worksheet questions";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-questions/create")
  @HttpCode(HttpStatus.OK)
  async createMoodleWorksheetQuestion(
    @Body()
    body: {
      addonPage?: number;
      cookieHeader?: string;
      defaultMark?: number;
      fieldValues?: Record<string, boolean | number | string | null>;
      questionName?: string;
      questionText?: string;
      questionType?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }
    if (!body.questionType?.trim()) {
      throw new BadRequestException("Missing question type");
    }
    if (!body.questionName?.trim()) {
      throw new BadRequestException("Missing question name");
    }

    try {
      return await this.moodleQuestionSyncService.createQuestion({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        addonPage: body.addonPage,
        questionType: body.questionType.trim(),
        questionName: body.questionName.trim(),
        questionText: body.questionText,
        defaultMark: body.defaultMark,
        fieldValues: body.fieldValues,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to create worksheet question";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-content-pages")
  @HttpCode(HttpStatus.OK)
  async listMoodleWorksheetContentPages(
    @Body()
    body: {
      cookieHeader?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      return await this.moodleQuestionSyncService.listContentPages({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to list worksheet content pages";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-content-pages/delete")
  @HttpCode(HttpStatus.OK)
  async deleteMoodleWorksheetContentPages(
    @Body()
    body: {
      contentIds?: number[];
      cookieHeader?: string;
      deleteAll?: boolean;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      return await this.moodleQuestionSyncService.deleteContentPages({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        deleteAll: body.deleteAll,
        contentIds: body.contentIds,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to delete worksheet content pages";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-content-pages/create")
  @HttpCode(HttpStatus.OK)
  async createMoodleWorksheetContentPage(
    @Body()
    body: {
      contentHtml?: string;
      contentName?: string;
      contentType?: string;
      cookieHeader?: string;
      pageNumber?: number;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }
    if (!body.contentName?.trim()) {
      throw new BadRequestException("Missing content name");
    }

    try {
      return await this.moodleQuestionSyncService.createContentPage({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        contentName: body.contentName.trim(),
        contentHtml: body.contentHtml ?? "",
        contentType: body.contentType,
        pageNumber: body.pageNumber,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to create worksheet content page";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-question-bank-questions/delete")
  @HttpCode(HttpStatus.OK)
  async deleteMoodleQuestionBankQuestions(
    @Body()
    body: {
      categoryValue?: string;
      cookieHeader?: string;
      qids?: number[];
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }
    if (!Array.isArray(body.qids) || body.qids.length === 0) {
      throw new BadRequestException("Missing question ids");
    }

    try {
      return await this.moodleQuestionSyncService.deleteQuestionBankQuestions({
        categoryValue: body.categoryValue,
        cookieHeader: body.cookieHeader,
        qids: body.qids,
        worksheetUrl: body.worksheetUrl.trim(),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to delete question bank questions";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-content-pages/update")
  @HttpCode(HttpStatus.OK)
  async updateMoodleWorksheetContentPage(
    @Body()
    body: {
      contentHtml?: string;
      contentId?: number;
      contentName?: string;
      contentType?: string;
      cookieHeader?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }
    if (!Number.isInteger(Number(body.contentId)) || Number(body.contentId) <= 0) {
      throw new BadRequestException("Missing or invalid contentId");
    }

    try {
      return await this.moodleQuestionSyncService.updateContentPage({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        contentId: Number(body.contentId),
        contentName: body.contentName,
        contentHtml: body.contentHtml ?? "",
        contentType: body.contentType,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update worksheet content page";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet-content-pages/update-batch")
  @HttpCode(HttpStatus.OK)
  async updateMoodleWorksheetContentPages(
    @Body()
    body: {
      contentPages?: Array<{
        contentHtml?: string;
        contentId?: number;
        contentName?: string;
        contentType?: string;
      }>;
      cookieHeader?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }
    if (!Array.isArray(body.contentPages) || body.contentPages.length === 0) {
      throw new BadRequestException("Missing contentPages payload");
    }

    try {
      return await this.moodleQuestionSyncService.updateContentPages({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        contentPages: body.contentPages.map((contentPage) => ({
          contentId: Number(contentPage.contentId),
          contentName: contentPage.contentName,
          contentHtml: contentPage.contentHtml ?? "",
          contentType: contentPage.contentType,
        })),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update worksheet content pages";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet/examiner-instructions")
  @HttpCode(HttpStatus.OK)
  async updateMoodleWorksheetExaminerInstructions(
    @Body()
    body: {
      cookieHeader?: string;
      templateProfile?: string;
      worksheetExaminerInstructions?: {
        cluster?: string | null;
        description?: string | null;
        imageUrl?: string | null;
        lessonType?: string | null;
        mishnaReference?: string | null;
        numbering?: string | null;
        pair?: string | null;
        unitName?: string | null;
        workTitle?: string | null;
      };
      worksheetName?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      const profileId = parseTemplateProfileId(body.templateProfile?.trim() || "literature");
      return await this.moodleQuestionSyncService.updateExaminerInstructions({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        templateProfile: profileId,
        worksheetExaminerInstructions: body.worksheetExaminerInstructions,
        worksheetName: body.worksheetName,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update worksheet examiner instructions";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-page-content")
  @HttpCode(HttpStatus.OK)
  async updateMoodlePageContent(
    @Body()
    body: {
      cookieHeader?: string;
      pageAutomationMeta?: {
        cluster?: string | null;
        lessonType?: string | null;
        numbering?: string | null;
        pair?: string | null;
        unitName?: string | null;
        workTitle?: string | null;
      };
      pageContentHtml?: string;
      pageName?: string;
      pageUrl?: string;
    },
  ) {
    if (!body.pageUrl?.trim()) {
      throw new BadRequestException("Missing page URL");
    }

    try {
      return await this.moodleQuestionSyncService.updatePageContent({
        pageUrl: body.pageUrl.trim(),
        cookieHeader: body.cookieHeader,
        pageAutomationMeta: body.pageAutomationMeta,
        pageContentHtml: body.pageContentHtml ?? "",
        pageName: body.pageName,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update Moodle page content";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-label-content")
  @HttpCode(HttpStatus.OK)
  async updateMoodleLabelContent(
    @Body()
    body: {
      cookieHeader?: string;
      labelAutomationMeta?: {
        cluster?: string | null;
        lessonType?: string | null;
        numbering?: string | null;
        pair?: string | null;
        unitName?: string | null;
        workTitle?: string | null;
      };
      labelContentHtml?: string;
      labelName?: string;
      labelUrl?: string;
    },
  ) {
    if (!body.labelUrl?.trim()) {
      throw new BadRequestException("Missing label URL");
    }

    try {
      return await this.moodleQuestionSyncService.updateLabelContent({
        labelUrl: body.labelUrl.trim(),
        cookieHeader: body.cookieHeader,
        labelAutomationMeta: body.labelAutomationMeta,
        labelContentHtml: body.labelContentHtml,
        labelName: body.labelName,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update Moodle label content";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-topic/create")
  @HttpCode(HttpStatus.OK)
  async createMoodleTopic(
    @Body()
    body: {
      clusterUrl?: string;
      cookieHeader?: string;
      topicName?: string;
      topicSummaryHtml?: string;
    },
  ) {
    if (!body.clusterUrl?.trim()) {
      throw new BadRequestException("Missing cluster URL");
    }
    if (!body.topicName?.trim()) {
      throw new BadRequestException("Missing topic name");
    }

    try {
      return await this.moodleQuestionSyncService.createTopic({
        clusterUrl: body.clusterUrl.trim(),
        cookieHeader: body.cookieHeader,
        topicName: body.topicName.trim(),
        topicSummaryHtml: body.topicSummaryHtml,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to create Moodle topic";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet/create-from-template")
  @HttpCode(HttpStatus.OK)
  async createMoodleWorksheetFromTemplate(
    @Body()
    body: {
      cookieHeader?: string;
      createWorksheetUrl?: string;
      sourceWorksheetUrl?: string;
      templateProfile?: string;
    },
  ) {
    if (!body.createWorksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet create URL");
    }

    try {
      const profileId = parseTemplateProfileId(body.templateProfile?.trim() || "literature");
      const storedTemplate = await this.templateSettingsService.getWorksheetTemplate(profileId);
      return await this.moodleQuestionSyncService.createWorksheetFromTemplate({
        createWorksheetUrl: body.createWorksheetUrl.trim(),
        sourceWorksheetUrl: body.sourceWorksheetUrl?.trim() || storedTemplate?.sourceUrl,
        templateProfile: profileId,
        cookieHeader: body.cookieHeader,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to create worksheet from template";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet/full-sync")
  @HttpCode(HttpStatus.OK)
  async syncMoodleWorksheet(
    @Body()
    body: {
      categoryValue?: string;
      clearWorksheetQuestionBankCategory?: boolean;
      contentPages?: Array<{
        contentHtml?: string;
        contentName?: string;
        contentType?: string;
        pageNumber?: number;
      }>;
      cookieHeader?: string;
      moduleXml?: string;
      normalizePageNumbers?: boolean;
      prepareExternalActivities?: boolean;
      relaxedMatching?: boolean;
      respectPageNumbers?: boolean;
      templateWorksheetUrl?: string;
      templateProfile?: string;
      worksheetExaminerInstructions?: {
        cluster?: string | null;
        description?: string | null;
        imageUrl?: string | null;
        lessonType?: string | null;
        mishnaReference?: string | null;
        numbering?: string | null;
        pair?: string | null;
        unitName?: string | null;
        workTitle?: string | null;
      };
      worksheetName?: string;
      worksheetUrl?: string;
    },
  ) {
    if (!body.worksheetUrl?.trim()) {
      throw new BadRequestException("Missing worksheet URL");
    }

    try {
      const profileId = parseTemplateProfileId(body.templateProfile?.trim() || "literature");
      const storedTemplate = await this.templateSettingsService.getWorksheetTemplate(profileId);
      return await this.moodleQuestionSyncService.syncWorksheet({
        worksheetUrl: body.worksheetUrl.trim(),
        cookieHeader: body.cookieHeader,
        moduleXml: body.moduleXml,
        contentPages: body.contentPages?.map((contentPage) => ({
          contentHtml: contentPage.contentHtml ?? "",
          contentName: contentPage.contentName?.trim() ?? "",
          contentType: contentPage.contentType,
          pageNumber: contentPage.pageNumber,
        })),
        categoryValue: body.categoryValue,
        clearWorksheetQuestionBankCategory: body.clearWorksheetQuestionBankCategory,
        normalizePageNumbers: body.normalizePageNumbers,
        prepareExternalActivities: body.prepareExternalActivities,
        relaxedMatching: body.relaxedMatching,
        respectPageNumbers: body.respectPageNumbers,
        templateProfile: profileId,
        templateWorksheetUrl: body.templateWorksheetUrl?.trim() || storedTemplate?.sourceUrl,
        worksheetExaminerInstructions: body.worksheetExaminerInstructions,
        worksheetName: body.worksheetName,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to fully sync worksheet";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet/batch-publish")
  @HttpCode(HttpStatus.OK)
  async publishMoodleWorksheetBatch(
    @Req() request: Request,
    @Body() body: SyncMoodleWorksheetBatchInput,
  ) {
    if (!isSecureCredentialRequest(request)) {
      throw new BadRequestException("Moodle credentials require HTTPS");
    }

    try {
      return await this.moodleQuestionSyncService.syncWorksheetBatch(
        normalizeMoodleWorksheetBatchInput(body),
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to publish Moodle worksheets";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-worksheet/publish-jobs")
  @HttpCode(HttpStatus.ACCEPTED)
  createMoodleWorksheetPublishJob(
    @Req() request: Request,
    @Body() body: SyncMoodleWorksheetBatchInput,
  ) {
    if (!isSecureCredentialRequest(request)) {
      throw new BadRequestException("Moodle credentials require HTTPS");
    }

    return this.moodleWorksheetPublishJobService.create(
      normalizeMoodleWorksheetBatchInput(body),
    );
  }

  @Get("render/moodle-worksheet/publish-jobs/:jobId")
  getMoodleWorksheetPublishJob(@Param("jobId") jobId: string) {
    const job = this.moodleWorksheetPublishJobService.get(jobId);
    if (!job) {
      throw new NotFoundException("Moodle worksheet publish job was not found");
    }
    return job;
  }

  @Post("render/moodle-teacher-guide/book-publish")
  @HttpCode(HttpStatus.OK)
  async publishMoodleTeacherGuideBook(
    @Req() request: Request,
    @Body() body: PublishMoodleTeacherGuideBookInput,
  ) {
    if (!isSecureCredentialRequest(request)) {
      throw new BadRequestException("Moodle credentials require HTTPS");
    }
    const username = body.credentials?.username?.trim() ?? "";
    const password = body.credentials?.password ?? "";
    if (!username || username.length > 256 || !password || password.length > 1024) {
      throw new BadRequestException("Missing or invalid Moodle credentials");
    }
    if (!body.targetCreateUrl?.trim()) {
      throw new BadRequestException("Missing worksheet create URL");
    }
    if (!body.workTitle?.trim()) {
      throw new BadRequestException("Missing teacher guide work title");
    }
    if (!Array.isArray(body.lessons)) {
      throw new BadRequestException("Missing teacher guide lessons");
    }

    try {
      return await this.moodleQuestionSyncService.publishTeacherGuideBook({
        beforeModuleId: body.beforeModuleId,
        credentials: { password, username },
        designProfile: body.designProfile,
        guideContentHtml: body.guideContentHtml,
        lessons: body.lessons,
        targetCreateUrl: body.targetCreateUrl.trim(),
        workTitle: body.workTitle.trim(),
      });
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Failed to publish Moodle teacher guide book";
      throw new BadRequestException(message);
    }
  }

  @Post("render/moodle-studenthood/ensure")
  @HttpCode(HttpStatus.OK)
  async ensureMoodleStudenthoodAssignment(
    @Req() request: Request,
    @Body() body: EnsureMoodleStudenthoodAssignmentInput,
  ) {
    if (!isSecureCredentialRequest(request)) {
      throw new BadRequestException("Moodle credentials require HTTPS");
    }
    const username = body.credentials?.username?.trim() ?? "";
    const password = body.credentials?.password ?? "";
    if (!username || username.length > 256 || !password || password.length > 1024) {
      throw new BadRequestException("Missing or invalid Moodle credentials");
    }
    if (!body.targetCreateUrl?.trim()) {
      throw new BadRequestException("Missing worksheet create URL");
    }
    if (!body.workTitle?.trim()) {
      throw new BadRequestException("Missing work title");
    }

    try {
      return await this.moodleQuestionSyncService.ensureStudenthoodAssignment({
        credentials: { password, username },
        targetCreateUrl: body.targetCreateUrl.trim(),
        workTitle: body.workTitle.trim(),
      });
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "Failed to ensure Moodle studenthood assignment";
      throw new BadRequestException(message);
    }
  }

  @Post("render/template-mbz")
  @HttpCode(HttpStatus.OK)
  @Header("Access-Control-Expose-Headers", "Content-Disposition, X-Mbz-Mode, X-Mbz-Warnings")
  @UseInterceptors(
    FileInterceptor("template", {
      limits: {
        fileSize: 20 * 1024 * 1024,
      },
    }),
  )
  async renderTemplateMbz(
    @UploadedFile() templateFile: Express.Multer.File | undefined,
    @Body()
    body: {
      moduleXml?: string;
      splitXml?: string;
      title?: string;
      category?: string;
    },
    @Res() response: Response,
  ): Promise<void> {
    if (!templateFile) {
      throw new BadRequestException("Missing template MBZ file");
    }

    let result: Awaited<ReturnType<TemplateMbzService["buildFromTemplate"]>>;
    try {
      result = await this.templateMbzService.buildFromTemplate({
        templateBuffer: templateFile.buffer,
        templateOriginalName: templateFile.originalname,
        moduleXml: body.moduleXml,
        splitXml: body.splitXml,
        title: body.title,
        category: body.category,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to build template MBZ";
      throw new BadRequestException(message);
    }

    response.setHeader("Content-Type", "application/gzip");
    response.setHeader("Content-Disposition", `attachment; filename="${result.fileName}"`);
    response.setHeader("Content-Length", String(result.buffer.length));
    response.setHeader("X-Mbz-Mode", result.mode);
    response.setHeader(
      "X-Mbz-Warnings",
      encodeURIComponent(JSON.stringify(result.warnings)),
    );

    response.status(HttpStatus.OK).send(result.buffer);
  }
}
