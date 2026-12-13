import { Injectable } from "@nestjs/common";
import mammoth from "mammoth";
import { JSDOM } from "jsdom";
import { analyzeParsedLesson, type LessonDiagnostics } from "../word-lesson/integrity";
import {
  buildParsedLessonLabel,
  countLessonQuestions,
  summarizeParsedLessonQuestions,
  toStandaloneParsedLesson,
  type ParsedQuestionSummary,
} from "../word-lesson/helpers";
import {
  buildParsedLessonFromFolder,
  downloadGoogleDriveWordFile,
  fetchGoogleDriveFolderListing,
  flattenParsedLessonFiles,
  inferDriveFolderUnitName,
  inferLessonMetaFromFileName,
} from "../word-lesson/parse/googleDriveFolder";
import { parseLessonDocx } from "../word-lesson/parseLessonDocx";
import type { LessonMeta, ParsedLesson, ParsedLessonFile } from "../word-lesson/types";

type Payload = {
  count?: number;
  next?: string | null;
  previous?: string | null;
  results: unknown[];
  [key: string]: unknown;
};

type GoogleDriveLessonFile = {
  downloadUrl: string;
  fileId: string;
  fileName: string;
  index: number;
  messages: string[];
  textLength: number;
};

export type GoogleDriveLessonSource = {
  files: GoogleDriveLessonFile[];
  folderId: string;
  folderTitle: string;
  folderUrl: string;
  payloads: Payload[];
  source: "googleDriveFolder";
};

export type GoogleDriveParsedLessonSource = {
  diagnostics: LessonDiagnostics;
  fileId: string;
  fileIndex: number;
  fileName: string;
  id: string;
  lessonIndex: number;
  meta: LessonMeta;
  name: string;
  pageCount: number;
  parsedLesson: ParsedLesson;
  questionCount: number;
  questions: ParsedQuestionSummary[];
};

export type GoogleDriveParsedFolderSource = {
  diagnostics: LessonDiagnostics;
  files: GoogleDriveLessonFile[];
  folderId: string;
  folderTitle: string;
  folderUrl: string;
  lessons: GoogleDriveParsedLessonSource[];
  meta: LessonMeta;
  source: "googleDriveParsedFolder";
  totalQuestionCount: number;
};

type GoogleDriveFolderIndexFile = {
  downloadUrl: string;
  fileId: string;
  fileName: string;
  index: number;
};

export type GoogleDriveFolderIndexLessonSource = {
  fileId: string;
  fileIndex: number;
  fileName: string;
  id: string;
  lessonIndex: number;
  meta: LessonMeta;
  name: string;
  pageCount: null;
  questionCount: null;
};

export type GoogleDriveFolderIndexSource = {
  files: GoogleDriveFolderIndexFile[];
  folderId: string;
  folderTitle: string;
  folderUrl: string;
  lessons: GoogleDriveFolderIndexLessonSource[];
  meta: LessonMeta;
  source: "googleDriveFolderIndex";
  totalQuestionCount: null;
};

type RecordLike = Record<string, unknown>;

const GOOGLE_DRIVE_FOLDER_LABEL = "תיקיית Google Drive";

function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function stripDocxExtension(fileName: string): string {
  return fileName.replace(/\.docx$/i, "").trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractFolderId(folderUrl: string): string {
  const trimmed = folderUrl.trim();
  if (!trimmed) {
    throw new Error("Missing Google Drive folder URL");
  }

  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch?.[1]) {
    return folderMatch[1];
  }

  try {
    const parsed = new URL(trimmed);
    const rawId = parsed.searchParams.get("id")?.trim();
    if (rawId) {
      return rawId;
    }
  } catch {
    throw new Error("Invalid Google Drive folder URL");
  }

  throw new Error("Could not resolve Google Drive folder id from URL");
}

function normalizeDocHtml(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) {
    return "<p></p>";
  }

  return trimmed
    .replace(/<p>\s*<\/p>/gi, "")
    .replace(/<table/gi, '<table dir="rtl"')
    .trim() || "<p></p>";
}

function parseDriveLessonId(lessonId: string | null | undefined): {
  fileId: string;
  lessonOffset: number;
} | null {
  const match = String(lessonId ?? "").match(/:lesson:([^:]+):(\d+)$/u);
  if (!match?.[1]) {
    return null;
  }

  const lessonOffset = Number.parseInt(match[2] ?? "1", 10);

  return {
    fileId: match[1],
    lessonOffset: Number.isFinite(lessonOffset) && lessonOffset > 0 ? lessonOffset : 1,
  };
}

@Injectable()
export class GoogleDriveSourceService {
  private readonly cache = new Map<
    string,
    { expiresAt: number; value: GoogleDriveLessonSource }
  >();
  private readonly parsedCache = new Map<
    string,
    { expiresAt: number; value: GoogleDriveParsedFolderSource }
  >();
  private readonly parsedLessonCache = new Map<
    string,
    { expiresAt: number; value: GoogleDriveParsedLessonSource }
  >();
  private readonly parsedLessonInFlight = new Map<
    string,
    Promise<GoogleDriveParsedLessonSource>
  >();
  private readonly folderIndexCache = new Map<
    string,
    { expiresAt: number; value: GoogleDriveFolderIndexSource }
  >();

  async resolveLessonFolder(folderUrl: string): Promise<GoogleDriveLessonSource> {
    const folderId = extractFolderId(folderUrl);
    const normalizedFolderUrl = `https://drive.google.com/drive/folders/${folderId}`;
    const cached = this.cache.get(folderId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const folderHtml = await this.fetchText(normalizedFolderUrl);
    const { files, folderTitle } = this.extractFolderFiles(folderHtml, folderId);

    if (files.length === 0) {
      throw new Error("No public DOCX files were found in the Google Drive folder");
    }

    const payloads: Payload[] = [];
    const resolvedFiles: GoogleDriveLessonFile[] = [];

    for (const [index, file] of files.entries()) {
      const downloadUrl = this.buildDownloadUrl(file.fileId);
      const docBuffer = await this.fetchBuffer(downloadUrl);
      const conversion = await mammoth.convertToHtml({ buffer: docBuffer });
      const html = normalizeDocHtml(conversion.value);
      const text = htmlToPlainText(html);
      const itemIndex = index + 1;

      payloads.push({
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: `drive-doc-${file.fileId}`,
            index: itemIndex,
            area: 0,
            slide: itemIndex,
            data: {
              type: "textParagraph1Question",
              title: stripDocxExtension(file.fileName),
              html,
            },
            source: {
              driveDownloadUrl: downloadUrl,
              driveFileId: file.fileId,
              driveFolderId: folderId,
              fileName: file.fileName,
              kind: "googleDriveDocx",
            } satisfies RecordLike,
          },
        ],
      });

      resolvedFiles.push({
        downloadUrl,
        fileId: file.fileId,
        fileName: file.fileName,
        index: itemIndex,
        messages: conversion.messages.map((message) => message.message),
        textLength: text.length,
      });
    }

    const resolvedSource: GoogleDriveLessonSource = {
      files: resolvedFiles,
      folderId,
      folderTitle,
      folderUrl: normalizedFolderUrl,
      payloads,
      source: "googleDriveFolder",
    };

    this.cache.set(folderId, {
      expiresAt: Date.now() + 5 * 60_000,
      value: resolvedSource,
    });

    return resolvedSource;
  }

  async resolveParsedFolder(folderUrl: string): Promise<GoogleDriveParsedFolderSource> {
    const folderId = extractFolderId(folderUrl);
    const normalizedFolderUrl = `https://drive.google.com/drive/folders/${folderId}`;
    const cached = this.parsedCache.get(folderId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const listing = await fetchGoogleDriveFolderListing(normalizedFolderUrl);
    if (listing.files.length === 0) {
      throw new Error("No public Word or Google Docs files were found in the Google Drive folder");
    }

    const lessons: GoogleDriveParsedLessonSource[] = [];
    const parsedLessonFiles: ParsedLessonFile[] = [];
    const resolvedFiles: GoogleDriveLessonFile[] = [];
    let lessonCountOffset = 0;

    for (const [fileIndex, file] of listing.files.entries()) {
      const buffer = await downloadGoogleDriveWordFile(file);
      const parsed = await parseLessonDocx(buffer);
      const textLength = JSON.stringify(parsed).length;
      const flattenedLessons = flattenParsedLessonFiles(
        parsed,
        file.fileName,
        lessonCountOffset,
      );

      flattenedLessons.forEach((lesson, lessonOffset) => {
        const parsedLesson = toStandaloneParsedLesson(lesson);
        const lessonId = `${folderId}:lesson:${file.fileId}:${lessonOffset + 1}`;
        const questions = summarizeParsedLessonQuestions(lessonId, parsedLesson);
        const diagnostics = analyzeParsedLesson(parsedLesson);

        lessons.push({
          diagnostics,
          fileId: file.fileId,
          fileIndex: fileIndex + 1,
          fileName: file.fileName,
          id: lessonId,
          lessonIndex: lesson.lessonIndex,
          meta: lesson.meta,
          name: buildParsedLessonLabel(
            lesson.meta,
            stripDocxExtension(file.fileName) || `שיעור ${lesson.lessonIndex}`,
          ),
          pageCount: parsedLesson.pages.length,
          parsedLesson,
          questionCount: countLessonQuestions(parsedLesson),
          questions,
        });

        parsedLessonFiles.push(lesson);
      });

      resolvedFiles.push({
        downloadUrl: file.downloadUrl,
        fileId: file.fileId,
        fileName: file.fileName,
        index: fileIndex + 1,
        messages: [],
        textLength,
      });
      lessonCountOffset += flattenedLessons.length;
    }

    const folderParsedLesson = buildParsedLessonFromFolder(
      listing.folderName,
      parsedLessonFiles,
    );
    const resolvedSource: GoogleDriveParsedFolderSource = {
      diagnostics: analyzeParsedLesson(folderParsedLesson),
      files: resolvedFiles,
      folderId,
      folderTitle: listing.folderName ?? `Google Drive Folder ${folderId}`,
      folderUrl: normalizedFolderUrl,
      lessons,
      meta: folderParsedLesson.meta,
      source: "googleDriveParsedFolder",
      totalQuestionCount: lessons.reduce(
        (total, lesson) => total + lesson.questionCount,
        0,
      ),
    };

    this.parsedCache.set(folderId, {
      expiresAt: Date.now() + 5 * 60_000,
      value: resolvedSource,
    });

    return resolvedSource;
  }

  async resolveParsedLesson(
    folderUrl: string,
    requestedLessonId?: string | null,
    requestedFileName?: string | null,
  ): Promise<GoogleDriveParsedLessonSource> {
    const directLesson = parseDriveLessonId(requestedLessonId);
    if (directLesson) {
      const cacheKey = `direct:${directLesson.fileId}:${directLesson.lessonOffset}:${requestedFileName ?? ""}`;
      return this.resolveParsedLessonWithCache(cacheKey, () =>
        this.resolveDirectParsedLesson(
          directLesson.fileId,
          directLesson.lessonOffset,
          requestedLessonId ?? `${directLesson.fileId}:lesson:${directLesson.fileId}:1`,
          requestedFileName,
        ),
      );
    }

    const folderIndex = await this.resolveFolderIndex(folderUrl);
    const targetLesson =
      folderIndex.lessons.find((lesson) => lesson.id === requestedLessonId) ??
      folderIndex.lessons[0];

    if (!targetLesson) {
      throw new Error("No public Word or Google Docs files were found in the Google Drive folder");
    }

    const cacheKey = `${folderIndex.folderId}:${targetLesson.id}`;
    return this.resolveParsedLessonWithCache(cacheKey, async () => {
      const file = folderIndex.files.find((candidate) => candidate.fileId === targetLesson.fileId);
      if (!file) {
        throw new Error("Selected lesson file was not found in the Google Drive folder index");
      }

      const buffer = await downloadGoogleDriveWordFile(file);
      const parsed = await parseLessonDocx(buffer);
      const flattenedLessons = flattenParsedLessonFiles(
        parsed,
        file.fileName,
        Math.max(0, targetLesson.lessonIndex - 1),
      );
      const requestedLessonOffset = Number.parseInt(
        targetLesson.id.match(/:(\d+)$/u)?.[1] ?? "1",
        10,
      );
      const lesson = flattenedLessons[requestedLessonOffset - 1] ?? flattenedLessons[0];

      if (!lesson) {
        throw new Error(`No readable lesson was found in "${file.fileName}"`);
      }

      const parsedLesson = toStandaloneParsedLesson(lesson);
      const lessonId = targetLesson.id;
      return {
        diagnostics: analyzeParsedLesson(parsedLesson),
        fileId: file.fileId,
        fileIndex: file.index,
        fileName: file.fileName,
        id: lessonId,
        lessonIndex: targetLesson.lessonIndex,
        meta: lesson.meta,
        name: buildParsedLessonLabel(
          lesson.meta,
          stripDocxExtension(file.fileName) || `שיעור ${targetLesson.lessonIndex}`,
        ),
        pageCount: parsedLesson.pages.length,
        parsedLesson,
        questionCount: countLessonQuestions(parsedLesson),
        questions: summarizeParsedLessonQuestions(lessonId, parsedLesson),
      };
    });
  }

  private async resolveParsedLessonWithCache(
    cacheKey: string,
    factory: () => Promise<GoogleDriveParsedLessonSource>,
  ): Promise<GoogleDriveParsedLessonSource> {
    const cached = this.parsedLessonCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const inFlight = this.parsedLessonInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const promise = factory()
      .then((resolvedLesson) => {
        this.parsedLessonCache.set(cacheKey, {
          expiresAt: Date.now() + 10 * 60_000,
          value: resolvedLesson,
        });
        return resolvedLesson;
      })
      .finally(() => {
        this.parsedLessonInFlight.delete(cacheKey);
      });

    this.parsedLessonInFlight.set(cacheKey, promise);
    return promise;
  }

  private async resolveDirectParsedLesson(
    fileId: string,
    lessonOffset: number,
    lessonId: string,
    requestedFileName?: string | null,
  ): Promise<GoogleDriveParsedLessonSource> {
    const fileName = requestedFileName?.trim() || "שיעור Drive.docx";
    const buffer = await this.downloadSingleDriveFile(fileId, fileName);
    const parsed = await parseLessonDocx(buffer);
    const flattenedLessons = flattenParsedLessonFiles(parsed, fileName, 0);
    const lesson = flattenedLessons[lessonOffset - 1] ?? flattenedLessons[0];

    if (!lesson) {
      throw new Error(`No readable lesson was found in "${fileName}"`);
    }

    const parsedLesson = toStandaloneParsedLesson(lesson);

    return {
      diagnostics: analyzeParsedLesson(parsedLesson),
      fileId,
      fileIndex: 1,
      fileName,
      id: lessonId,
      lessonIndex: lesson.lessonIndex,
      meta: lesson.meta,
      name: buildParsedLessonLabel(
        lesson.meta,
        stripDocxExtension(fileName) || `שיעור ${lesson.lessonIndex}`,
      ),
      pageCount: parsedLesson.pages.length,
      parsedLesson,
      questionCount: countLessonQuestions(parsedLesson),
      questions: summarizeParsedLessonQuestions(lessonId, parsedLesson),
    };
  }

  private async downloadSingleDriveFile(fileId: string, fileName: string): Promise<Buffer> {
    const googleDocsExportFile = {
      downloadUrl: `https://docs.google.com/document/d/${encodeURIComponent(fileId)}/export?format=docx`,
      fileId,
      fileName,
    };

    if (!/\.(docx|docm)$/i.test(fileName.trim())) {
      return downloadGoogleDriveWordFile(googleDocsExportFile);
    }

    try {
      return await downloadGoogleDriveWordFile({
        downloadUrl: this.buildDownloadUrl(fileId),
        fileId,
        fileName,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? "");
      if (!/did not return the Word file|Failed to download/i.test(message)) {
        throw error;
      }

      return downloadGoogleDriveWordFile(googleDocsExportFile);
    }
  }

  async resolveFolderIndex(folderUrl: string): Promise<GoogleDriveFolderIndexSource> {
    const requestedFolderId = extractFolderId(folderUrl);
    const cached = this.folderIndexCache.get(requestedFolderId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const listing = await fetchGoogleDriveFolderListing(
      `https://drive.google.com/drive/folders/${requestedFolderId}`,
    );
    const folderId = listing.folderId;
    const listingCache = this.folderIndexCache.get(folderId);
    if (listingCache && listingCache.expiresAt > Date.now()) {
      return listingCache.value;
    }

    if (listing.files.length === 0) {
      throw new Error("No public Word or Google Docs files were found in the Google Drive folder");
    }

    const normalizedFolderUrl = `https://drive.google.com/drive/folders/${folderId}`;
    const folderTitle = listing.folderName ?? `Google Drive Folder ${folderId}`;
    const folderUnitName = inferDriveFolderUnitName(
      folderTitle,
      listing.files.map((file) => file.fileName),
    );
    const lessons = listing.files.map((file, fileIndex): GoogleDriveFolderIndexLessonSource => {
      const inferred = inferLessonMetaFromFileName(file.fileName);
      const meta: LessonMeta = {
        cluster: null,
        lessonName: inferred.lessonName,
        lessonNumber: inferred.lessonNumber,
        lessonType: null,
        pair: null,
        unitName: folderUnitName,
      };
      const lessonIndex = fileIndex + 1;

      return {
        fileId: file.fileId,
        fileIndex: lessonIndex,
        fileName: file.fileName,
        id: `${folderId}:lesson:${file.fileId}:1`,
        lessonIndex,
        meta,
        name: buildParsedLessonLabel(
          meta,
          stripDocxExtension(file.fileName) || `שיעור ${lessonIndex}`,
        ),
        pageCount: null,
        questionCount: null,
      };
    });

    const resolvedSource: GoogleDriveFolderIndexSource = {
      files: listing.files.map((file, fileIndex) => ({
        downloadUrl: file.downloadUrl,
        fileId: file.fileId,
        fileName: file.fileName,
        index: fileIndex + 1,
      })),
      folderId,
      folderTitle,
      folderUrl: normalizedFolderUrl,
      lessons,
      meta: {
        cluster: null,
        lessonName: folderTitle,
        lessonNumber: null,
        lessonType: GOOGLE_DRIVE_FOLDER_LABEL,
        pair: null,
        unitName: folderUnitName,
      },
      source: "googleDriveFolderIndex",
      totalQuestionCount: null,
    };

    this.folderIndexCache.set(folderId, {
      expiresAt: Date.now() + 30 * 60_000,
      value: resolvedSource,
    });

    return resolvedSource;
  }

  private extractFolderFiles(
    folderHtml: string,
    folderId: string,
  ): { files: Array<{ fileId: string; fileName: string }>; folderTitle: string } {
    const dom = new JSDOM(folderHtml);
    const { document } = dom.window;
    const titleText = document.title.replace(/\s+–\s+Google Drive$/i, "").trim();
    const filesFromDom = Array.from(document.querySelectorAll("tr[data-id]"))
      .map((row) => {
        const fileId = row.getAttribute("data-id")?.trim() ?? "";
        const fileName =
          row.querySelector("strong.DNoYtb")?.textContent?.trim() ??
          row.querySelector("[data-tooltip]")?.getAttribute("data-tooltip")?.trim() ??
          "";
        return { fileId, fileName };
      })
      .filter((file) => file.fileId && /\.docx$/i.test(file.fileName));

    if (filesFromDom.length > 0) {
      return {
        files: this.deduplicateFiles(filesFromDom),
        folderTitle: titleText || `Google Drive Folder ${folderId}`,
      };
    }

    const filePattern = /data-id="([^"]+)"[\s\S]*?<strong class="DNoYtb">([\s\S]*?)<\/strong>/g;
    const filesFromRegex: Array<{ fileId: string; fileName: string }> = [];
    for (const match of folderHtml.matchAll(filePattern)) {
      const fileId = match[1]?.trim() ?? "";
      const fileName = decodeHtmlEntities(match[2] ?? "").trim();
      if (fileId && /\.docx$/i.test(fileName)) {
        filesFromRegex.push({ fileId, fileName });
      }
    }

    return {
      files: this.deduplicateFiles(filesFromRegex),
      folderTitle: titleText || `Google Drive Folder ${folderId}`,
    };
  }

  private deduplicateFiles(
    files: Array<{ fileId: string; fileName: string }>,
  ): Array<{ fileId: string; fileName: string }> {
    const seen = new Set<string>();
    return files.filter((file) => {
      const key = `${file.fileId}::${file.fileName}`;
      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  }

  private buildDownloadUrl(fileId: string): string {
    return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
  }

  private async fetchText(url: string): Promise<string> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch Google Drive folder: ${response.status}`);
    }

    return response.text();
  }

  private async fetchBuffer(url: string): Promise<Buffer> {
    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(`Failed to download Google Drive file: ${response.status}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
      throw new Error("Downloaded Google Drive file is empty");
    }

    return buffer;
  }
}
