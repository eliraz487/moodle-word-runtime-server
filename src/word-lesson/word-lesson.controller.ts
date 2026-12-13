import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { buildAnnotatedLessonDocx } from "./annotateLessonDocx";
import { buildComparisonDocx } from "./comparisonDocx";
import { buildNewTemplateDocx } from "./newTemplateDocx";
import { parseLessonDocx } from "./parseLessonDocx";
import type { ParsedLesson } from "./types";

type ParseDocxResponse = {
  fileName: string;
  parsedLesson: ParsedLesson;
  sourceFormat: "bracket" | "color-coded" | "legacy-table" | "freeform";
  summary: {
    contentBlockCount: number;
    lessonCount: number;
    pageCount: number;
    questionCount: number;
  };
};

type NewTemplateDocxRequest = {
  fileName?: string;
  parsedLesson?: ParsedLesson;
};

type ComparisonDocxRequest = {
  fileName?: string;
  parsedLesson?: ParsedLesson;
};

const HEBREW_PATTERN = /[\u0590-\u05ff]/u;

function normalizeUploadedFileName(originalName: string): string {
  if (HEBREW_PATTERN.test(originalName)) {
    return originalName;
  }

  const decoded = Buffer.from(originalName, "latin1").toString("utf8");
  return HEBREW_PATTERN.test(decoded) ? decoded : originalName;
}

function toHeaderSafeAsciiFileName(fileName: string): string {
  const safeName = fileName
    .replace(/[^\x20-\x7E]+/g, "-")
    .replace(/["\\;]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();

  return safeName || "word-lesson-codex-review.docx";
}

function buildAttachmentContentDisposition(fileName: string): string {
  const asciiFileName = toHeaderSafeAsciiFileName(fileName);
  return `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

@Controller("word-lesson")
export class WordLessonController {
  @Post("parse-docx")
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: 40 * 1024 * 1024,
      },
    }),
  )
  async parseDocx(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ParseDocxResponse> {
    if (!file) {
      throw new BadRequestException("Missing DOCX file");
    }

    const fileName = normalizeUploadedFileName(file.originalname);
    const lowerName = fileName.toLowerCase();
    if (!lowerName.endsWith(".docx")) {
      throw new BadRequestException("Only .docx files are supported");
    }

    try {
      const parsedLesson = await parseLessonDocx(file.buffer);
      const pages = parsedLesson.lessons?.flatMap((lesson) => lesson.pages) ?? parsedLesson.pages;
      const questionCount = pages.reduce((sum, page) => sum + page.questions.length, 0);
      const contentBlockCount = pages.reduce(
        (sum, page) => sum + page.contentBlocks.length,
        0,
      );

      return {
        fileName,
        parsedLesson,
        sourceFormat: parsedLesson.sourceFormat ?? "legacy-table",
        summary: {
          contentBlockCount,
          lessonCount: parsedLesson.lessons?.length ?? 1,
          pageCount: pages.length,
          questionCount,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to parse DOCX file";
      throw new BadRequestException(message);
    }
  }

  @Post("annotate-docx")
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor("file", {
      limits: {
        fileSize: 40 * 1024 * 1024,
      },
    }),
  )
  async annotateDocx(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Res() response: Response,
  ): Promise<void> {
    if (!file) {
      throw new BadRequestException("Missing DOCX file");
    }

    const fileName = normalizeUploadedFileName(file.originalname);
    const lowerName = fileName.toLowerCase();
    if (!lowerName.endsWith(".docx")) {
      throw new BadRequestException("Only .docx files are supported");
    }

    try {
      const result = await buildAnnotatedLessonDocx(file.buffer, fileName);
      response.status(HttpStatus.OK);
      response.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      response.setHeader("Content-Disposition", buildAttachmentContentDisposition(result.fileName));
      response.setHeader("Content-Length", String(result.buffer.length));
      response.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Disposition, X-Review-Issue-Count, X-Review-Anchored-Comment-Count",
      );
      response.setHeader("X-Review-Issue-Count", String(result.issueCount));
      response.setHeader("X-Review-Anchored-Comment-Count", String(result.anchoredCommentCount));
      response.send(result.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to annotate DOCX file";
      throw new BadRequestException(message);
    }
  }

  @Post("new-template-docx")
  @HttpCode(HttpStatus.OK)
  async newTemplateDocx(
    @Body() body: NewTemplateDocxRequest,
    @Res() response: Response,
  ): Promise<void> {
    if (!body.parsedLesson) {
      throw new BadRequestException("Missing parsed lesson");
    }

    const fileName = body.fileName?.trim() || "word-lesson.docx";

    try {
      const result = await buildNewTemplateDocx(body.parsedLesson, fileName);
      response.status(HttpStatus.OK);
      response.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      response.setHeader("Content-Disposition", buildAttachmentContentDisposition(result.fileName));
      response.setHeader("Content-Length", String(result.buffer.length));
      response.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Disposition, X-New-Template-Issue-Count",
      );
      response.setHeader("X-New-Template-Issue-Count", String(result.issueCount));
      response.send(result.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create new template DOCX";
      throw new BadRequestException(message);
    }
  }

  @Post("comparison-docx")
  @HttpCode(HttpStatus.OK)
  async comparisonDocx(
    @Body() body: ComparisonDocxRequest,
    @Res() response: Response,
  ): Promise<void> {
    if (!body.parsedLesson) {
      throw new BadRequestException("Missing parsed lesson");
    }

    const fileName = body.fileName?.trim() || "word-lesson.docx";

    try {
      const result = await buildComparisonDocx(body.parsedLesson, fileName);
      response.status(HttpStatus.OK);
      response.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      response.setHeader("Content-Disposition", buildAttachmentContentDisposition(result.fileName));
      response.setHeader("Content-Length", String(result.buffer.length));
      response.setHeader(
        "Access-Control-Expose-Headers",
        "Content-Disposition, X-Comparison-Issue-Count, X-Comparison-Page-Count, X-Comparison-Question-Count",
      );
      response.setHeader("X-Comparison-Issue-Count", String(result.issueCount));
      response.setHeader("X-Comparison-Page-Count", String(result.pageCount));
      response.setHeader("X-Comparison-Question-Count", String(result.questionCount));
      response.send(result.buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create comparison DOCX";
      throw new BadRequestException(message);
    }
  }
}
