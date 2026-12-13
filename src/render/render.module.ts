import { Module } from "@nestjs/common";
import { MoodleQuestionSyncService } from "./moodle-question-sync.service";
import { MoodleWorksheetPublishJobService } from "./moodle-worksheet-publish-job.service";
import { ParsedLessonRenderService } from "./parsed-lesson-render.service";
import { RenderController } from "./render.controller";
import { TemplateMbzService } from "./template-mbz.service";
import { TemplateSettingsService } from "./template-settings.service";
import { WordFlowDraftService } from "./word-flow-draft.service";
import { GoogleFontsService } from "./google-fonts.service";

@Module({
  controllers: [RenderController],
  providers: [
    ParsedLessonRenderService,
    TemplateMbzService,
    MoodleQuestionSyncService,
    MoodleWorksheetPublishJobService,
    TemplateSettingsService,
    WordFlowDraftService,
    GoogleFontsService,
  ],
})
export class RenderModule {}
