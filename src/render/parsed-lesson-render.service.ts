import { Inject, Injectable } from "@nestjs/common";
import { analyzeParsedLesson, type LessonDiagnostics } from "../word-lesson/integrity";
import {
  type PageEmbedArtifact,
  buildModuleArtifactsFromParsedLessonAsync,
} from "../word-lesson/lessonModuleArtifacts";
import type { LessonCompanionSource, ParsedLesson } from "../word-lesson/types";
import type { TemplateDesignProfile } from "../word-lesson/template-settings/types";
import { buildSplitScreenXml, type SplitScreenXmlItem } from "./split-screen-xml";
import { TemplateSettingsService } from "./template-settings.service";

type RenderParsedLessonInput = {
  category?: string;
  designProfile?: TemplateDesignProfile;
  templateProfile?: string;
  parsedLesson: ParsedLesson;
  pageStartIndex?: number;
  includeAreaOne?: boolean;
  previewOnly?: boolean;
  resolveRemoteUrls?: boolean;
  companionSource?: LessonCompanionSource | null;
};

type RenderParsedLessonOutput = {
  diagnostics: LessonDiagnostics;
  moduleXml: string;
  previewPages: PageEmbedArtifact[];
  splitXml: string;
};

function buildCategoryPath(category?: string): string {
  const trimmed = (category ?? "").trim();
  if (!trimmed) {
    return "$course$/Imported/WordLesson";
  }

  if (trimmed.startsWith("$course$/")) {
    return trimmed;
  }

  return `$course$/Imported/${trimmed}`;
}

@Injectable()
export class ParsedLessonRenderService {
  constructor(
    @Inject(TemplateSettingsService)
    private readonly templateSettingsService: TemplateSettingsService,
  ) {}

  async render(input: RenderParsedLessonInput): Promise<RenderParsedLessonOutput> {
    const parsedLesson = input.parsedLesson;
    const diagnostics = analyzeParsedLesson(parsedLesson);
    const pageStartIndex =
      Number.isInteger(input.pageStartIndex) && Number(input.pageStartIndex) >= 1
        ? Number(input.pageStartIndex)
        : 1;
    const contentArea = input.includeAreaOne !== false ? 1 : 2;
    const requestedTemplateProfile = input.templateProfile?.trim();
    const templateState = await this.templateSettingsService.get(
      requestedTemplateProfile || input.designProfile || "literature",
    );
    const designProfile = templateState.baseProfile;
    const templateSettings = templateState.settings;

    const artifacts = await buildModuleArtifactsFromParsedLessonAsync(parsedLesson, {
      categoryPath: buildCategoryPath(input.category),
      contentPlacementMode:
        parsedLesson.sourceFormat === "color-coded" || parsedLesson.sourceFormat === "freeform" || parsedLesson.sourceFormat === "bracket"
          ? "sourcePages"
          : "questionAdjacent",
      includePageDescriptionQuestions: false,
      designProfile,
      previewOnly: input.previewOnly,
      resolveRemoteUrls: input.resolveRemoteUrls,
      templateSettings,
      companionSource: input.companionSource,
    });

    const splitXml = input.previewOnly
      ? ""
      : buildSplitScreenXml(
          artifacts.splitPageEmbeds
            .map((page, index) => {
              const contentHtml = page.contentHtml?.trim() ?? "";
              const items: SplitScreenXmlItem[] = [
                {
                  area: contentArea,
                  html: contentHtml || "<p></p>",
                  id: `parsed-page-${index + 1}-${page.sourcePageNumbers.join("-") || page.pageNumber}-content`,
                  index: 1,
                  widgetType: "parsedWordContent",
                },
              ];

              return {
                items,
                pageNumber: pageStartIndex + page.pageNumber - 1,
                sourcePayloadIndex: index,
                sourceSlide: page.sourcePageNumbers[0] ?? page.pageNumber,
              };
            })
            .filter((page) => page.items.length > 0),
        );

    return {
      diagnostics,
      moduleXml: artifacts.moduleXml,
      previewPages: input.previewOnly
        ? artifacts.pageEmbeds.map(({ fileName, html, pageNumber, pageTitle }) => ({
            fileName,
            html,
            pageNumber,
            pageTitle,
          }))
        : artifacts.pageEmbeds,
      splitXml,
    };
  }
}
