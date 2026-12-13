import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import type { LessonCompanionSource, ParsedLesson } from "../word-lesson/types";
import type { TemplateDesignProfile } from "../word-lesson/template-settings/types";

export type SaveWordFlowDraftInput = {
  approved?: boolean;
  designProfile?: TemplateDesignProfile;
  draftKey: string;
  fileName: string;
  issueStatus?: Record<string, string>;
  parsedLesson: ParsedLesson;
  revision?: number;
  sourceFolderUrl?: string | null;
  sourceLessonId?: string | null;
  sourceOrigin?: "drive" | "file" | null;
  templateProfile?: string;
  templateScope?: string;
  templateVersion?: string;
  companionSource?: LessonCompanionSource | null;
};

export type WordFlowDraftPublication = {
  cmid: string | null;
  createdAt: string;
  createdName: string | null;
  createdUrl: string;
  revision: number;
  targetCreateUrl: string;
};

export type StoredWordFlowDraft = SaveWordFlowDraftInput & {
  approved: boolean;
  draftId: string;
  publications: WordFlowDraftPublication[];
  savedAt: string;
  version: 2;
};

export type WordFlowDraftSummary = {
  approved: boolean;
  designProfile: TemplateDesignProfile;
  draftId: string;
  fileName: string;
  meta: ParsedLesson["meta"];
  publications: WordFlowDraftPublication[];
  revision: number;
  savedAt: string;
  sourceFolderUrl: string | null;
  sourceLessonId: string | null;
  sourceOrigin: "drive" | "file" | null;
  templateProfile: string;
  summary: {
    contentBlockCount: number;
    pageCount: number;
    questionCount: number;
  };
};

function safeFilePart(value: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-")
    .replace(/\s+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 80);
  return normalized || "word-flow-draft";
}

@Injectable()
export class WordFlowDraftService {
  private readonly outputDirectory = path.resolve(
    process.env.WORD_FLOW_DRAFT_DIR ?? "output/word-flow-drafts",
  );

  async save(input: SaveWordFlowDraftInput): Promise<{
    draftId: string;
    fileName: string;
    savedAt: string;
  }> {
    const draftKey = input.draftKey.trim();
    const fileName = input.fileName.trim();
    const hash = createHash("sha256").update(draftKey).digest("hex").slice(0, 16);
    const draftId = `${safeFilePart(fileName || draftKey)}-${hash}`;
    const savedAt = new Date().toISOString();
    const existingDraft = await this.readDraft(draftId);
    const storedDraft: StoredWordFlowDraft = {
      ...input,
      approved: input.approved === true,
      draftId,
      draftKey,
      fileName,
      publications: existingDraft?.publications ?? [],
      savedAt,
      version: 2,
    };

    await mkdir(this.outputDirectory, { recursive: true });
    await writeFile(
      path.join(this.outputDirectory, `${draftId}.json`),
      `${JSON.stringify(storedDraft, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(this.outputDirectory, "latest.json"),
      `${JSON.stringify(storedDraft, null, 2)}\n`,
      "utf8",
    );

    return {
      draftId,
      fileName: `${draftId}.json`,
      savedAt,
    };
  }

  async query(input: {
    includeParsedLesson?: boolean;
    sourceFolderUrl?: string | null;
    sourceLessonIds?: string[];
  }): Promise<{
    drafts: Array<StoredWordFlowDraft | WordFlowDraftSummary>;
  }> {
    const sourceFolderUrl = normalizeOptionalString(input.sourceFolderUrl);
    const sourceLessonIds = new Set(
      (input.sourceLessonIds ?? [])
        .map((value) => normalizeOptionalString(value))
        .filter((value): value is string => value !== null),
    );
    const drafts = await this.readAllDrafts();
    const matchingDrafts = drafts
      .filter((draft) => {
        const matchesLesson =
          sourceLessonIds.size === 0
          || (draft.sourceLessonId ? sourceLessonIds.has(draft.sourceLessonId) : false);
        const matchesFolder =
          !sourceFolderUrl || normalizeOptionalString(draft.sourceFolderUrl) === sourceFolderUrl;
        return matchesLesson && matchesFolder;
      })
      .sort((left, right) => right.savedAt.localeCompare(left.savedAt));

    return {
      drafts: input.includeParsedLesson
        ? matchingDrafts
        : matchingDrafts.map((draft) => summarizeDraft(draft)),
    };
  }

  async recordPublication(
    draftId: string,
    publication: Omit<WordFlowDraftPublication, "createdAt" | "revision">,
  ): Promise<WordFlowDraftSummary> {
    const draft = await this.readDraft(draftId);
    if (!draft) {
      throw new Error("Word flow draft was not found");
    }

    const nextPublication: WordFlowDraftPublication = {
      ...publication,
      createdAt: new Date().toISOString(),
      revision: draft.revision ?? 0,
      targetCreateUrl: normalizeUrl(publication.targetCreateUrl),
    };
    const targetCreateUrl = normalizeUrl(publication.targetCreateUrl);
    const publications = [
      ...draft.publications.filter(
        (entry) => normalizeUrl(entry.targetCreateUrl) !== targetCreateUrl,
      ),
      nextPublication,
    ];
    const nextDraft: StoredWordFlowDraft = {
      ...draft,
      publications,
    };

    await this.writeDraft(nextDraft);
    return summarizeDraft(nextDraft);
  }

  async setApproval(
    draftId: string,
    input: {
      approved: boolean;
      expectedRevision?: number;
      expectedSavedAt?: string;
    },
  ): Promise<WordFlowDraftSummary> {
    const draft = await this.readDraft(draftId);
    if (!draft) {
      throw new Error("Word flow draft was not found");
    }
    if (
      typeof input.expectedRevision === "number"
      && (draft.revision ?? 0) !== input.expectedRevision
    ) {
      throw new Error("Word flow draft changed since it was loaded");
    }
    if (input.expectedSavedAt && draft.savedAt !== input.expectedSavedAt) {
      throw new Error("Word flow draft changed since it was loaded");
    }

    const nextDraft: StoredWordFlowDraft = {
      ...draft,
      approved: input.approved,
      savedAt: new Date().toISOString(),
    };
    await this.writeDraft(nextDraft);
    return summarizeDraft(nextDraft);
  }

  private async readAllDrafts(): Promise<StoredWordFlowDraft[]> {
    await mkdir(this.outputDirectory, { recursive: true });
    const fileNames = await readdir(this.outputDirectory);
    const draftIds = fileNames
      .filter((fileName) => fileName.endsWith(".json") && fileName !== "latest.json")
      .map((fileName) => fileName.slice(0, -".json".length));
    const drafts = await Promise.all(draftIds.map((draftId) => this.readDraft(draftId)));
    return drafts.filter((draft): draft is StoredWordFlowDraft => draft !== null);
  }

  private async readDraft(draftId: string): Promise<StoredWordFlowDraft | null> {
    const normalizedDraftId = draftId.trim();
    if (!normalizedDraftId || path.basename(normalizedDraftId) !== normalizedDraftId) {
      return null;
    }

    try {
      const content = await readFile(
        path.join(this.outputDirectory, `${normalizedDraftId}.json`),
        "utf8",
      );
      const parsed = JSON.parse(content) as Partial<StoredWordFlowDraft> & SaveWordFlowDraftInput;
      if (!parsed.parsedLesson || !parsed.draftKey || !parsed.fileName || !parsed.savedAt) {
        return null;
      }

      return {
        ...parsed,
        approved: parsed.approved === true,
        designProfile: parsed.designProfile ?? "literature",
        draftId: normalizedDraftId,
        publications: Array.isArray(parsed.publications) ? parsed.publications : [],
        revision: parsed.revision ?? 0,
        sourceFolderUrl: parsed.sourceFolderUrl ?? null,
        sourceLessonId: parsed.sourceLessonId ?? null,
        sourceOrigin: parsed.sourceOrigin ?? null,
        templateProfile: parsed.templateProfile?.trim() || parsed.designProfile || "literature",
        companionSource: parsed.companionSource ?? null,
        version: 2,
      } as StoredWordFlowDraft;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || error instanceof SyntaxError) {
        return null;
      }
      throw error;
    }
  }

  private async writeDraft(draft: StoredWordFlowDraft): Promise<void> {
    await mkdir(this.outputDirectory, { recursive: true });
    await writeFile(
      path.join(this.outputDirectory, `${draft.draftId}.json`),
      `${JSON.stringify(draft, null, 2)}\n`,
      "utf8",
    );
    await writeFile(
      path.join(this.outputDirectory, "latest.json"),
      `${JSON.stringify(draft, null, 2)}\n`,
      "utf8",
    );
  }
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  const normalized = value?.trim() ?? "";
  return normalized || null;
}

function normalizeUrl(value: string): string {
  try {
    const parsed = new URL(value.trim());
    parsed.hash = "";
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return value.trim();
  }
}

function summarizeDraft(draft: StoredWordFlowDraft): WordFlowDraftSummary {
  const pages = draft.parsedLesson.lessons?.flatMap((lesson) => lesson.pages)
    ?? draft.parsedLesson.pages;

  return {
    approved: draft.approved,
    designProfile: draft.designProfile ?? "literature",
    draftId: draft.draftId,
    fileName: draft.fileName,
    meta: draft.parsedLesson.meta,
    publications: draft.publications,
    revision: draft.revision ?? 0,
    savedAt: draft.savedAt,
    sourceFolderUrl: draft.sourceFolderUrl ?? null,
    sourceLessonId: draft.sourceLessonId ?? null,
    sourceOrigin: draft.sourceOrigin ?? null,
    templateProfile: draft.templateProfile?.trim() || draft.designProfile || "literature",
    summary: {
      contentBlockCount: pages.reduce((count, page) => count + page.contentBlocks.length, 0),
      pageCount: pages.length,
      questionCount: pages.reduce((count, page) => count + page.questions.length, 0),
    },
  };
}
