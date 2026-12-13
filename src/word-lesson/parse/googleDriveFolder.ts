import type { ParsedLesson, ParsedLessonFile, LessonMeta } from "../types";

const GOOGLE_DRIVE_FOLDER_LABEL = "תיקיית Google Drive";
const MAX_WORD_DOCUMENT_BYTES = 20 * 1024 * 1024;
const MAX_GOOGLE_DRIVE_FOLDER_DEPTH = 3;
const GOOGLE_DRIVE_REQUEST_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
  "Accept-Language": "he,en-US;q=0.9,en;q=0.8",
};

export interface GoogleDriveFolderWordFile {
  fileId: string;
  fileName: string;
  downloadUrl: string;
}

export interface GoogleDriveFolderListing {
  folderId: string;
  folderName: string | null;
  files: GoogleDriveFolderWordFile[];
  sourceUrl: string;
}

interface GoogleDriveChildFolder {
  folderId: string;
  folderName: string;
}

function isSupportedWordDocumentName(fileName: string): boolean {
  return /\.(docx|docm)$/i.test(fileName.trim());
}

function toDriveDownloadUrl(fileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

function toGoogleDocsExportUrl(fileId: string): string {
  return `https://docs.google.com/document/d/${encodeURIComponent(fileId)}/export?format=docx`;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function normalizeFileName(fileName: string): string {
  return decodeHtmlEntities(fileName).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function sanitizeJsonBaseName(fileName: string): string {
  const withoutExtension = fileName.replace(/\.(docx|docm)$/i, "").trim();
  return withoutExtension.length > 0 ? withoutExtension : "lesson";
}

function normalizeFileNameMetaValue(value: string | null | undefined): string | null {
  const normalized = String(value ?? "")
    .replace(/^[\s_.|–—-]+/u, "")
    .replace(/[\s_.|–—-]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 ? normalized : null;
}

function stripFileNameNoise(fileName: string): string {
  return normalizeFileName(fileName)
    .replace(/\.(docx|docm)$/i, "")
    .replace(/\s+\((?:\d+|copy|עותק)\)$/iu, "")
    .replace(/^[\s_.-]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeWorkCandidateKey(value: string): string {
  return normalizeFileNameMetaValue(value)
    ?.normalize("NFD")
    .replace(/[\u0591-\u05c7]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase("he") ?? "";
}

function isGenericLessonLabel(value: string): boolean {
  const normalized = normalizeWorkCandidateKey(value);
  return /^(?:פתיחה|מבוא|פתיחה ומבוא|קריאה|קריאה ועיון|עיון|העמקה|סיכום|משימות|שאלות|מדריך למורה)$/u.test(
    normalized,
  );
}

function inferExplicitWorkTitleFromFileName(fileName: string): string | null {
  const stem = stripFileNameNoise(fileName)
    .replace(/^\d+(?:[.\-]\d+)*(?=\D)/u, "")
    .trim();
  if (!stem) {
    return null;
  }

  const teacherGuideUnit = stem.match(
    /ליחידת\s+(.+?)(?:\s+מאת\s+.+?|\s+בתן\s+למילים|$)/u,
  )?.[1];
  const titledActivity = stem.match(
    /^(.+?)\s*[-–—|]\s*(?:משימות|שאלות|שאלת\s*AI|תרגול|בוחן|מדריך(?:\s+למורה)?|ניתוח)(?:\s|$)/iu,
  )?.[1];
  const sourceText = stem.match(
    /^(.+?)(?:[.\s_-]+)(?:השיר|הסיפור|היצירה|טקסט(?:\s+מקור)?)(?:docx)?$/iu,
  )?.[1];
  const explicitLesson = stem.match(
    /^(.+?)\s*(?:[-–—|_]\s*)?(?:שיעור|מפגש)\s*(?:מס(?:פר|׳)?\s*)?(?:\d+(?:[.\-]\d+)?|[א-ת])(?:\s|$)/u,
  )?.[1];

  const candidate = normalizeFileNameMetaValue(
    teacherGuideUnit ?? titledActivity ?? sourceText ?? explicitLesson,
  );
  return candidate && !isGenericLessonLabel(candidate) ? candidate : null;
}

function sanitizeFolderUnitName(folderName: string): string | null {
  return normalizeFileNameMetaValue(
    folderName
      .replace(/\s+(?:כותב(?:ת)?|כתיבה|נערך\s+על\s+ידי)\s*[:：-]?\s+.+$/u, "")
      .trim(),
  );
}

export function inferDriveFolderUnitName(
  folderName: string,
  fileNames: string[],
): string {
  const groupedCandidates = new Map<string, string[]>();
  for (const fileName of fileNames) {
    const candidate = inferExplicitWorkTitleFromFileName(fileName);
    const key = normalizeWorkCandidateKey(candidate ?? "");
    if (!candidate || !key) {
      continue;
    }
    const values = groupedCandidates.get(key) ?? [];
    values.push(candidate);
    groupedCandidates.set(key, values);
  }

  const bestCandidateGroup = [...groupedCandidates.entries()]
    .sort((left, right) => {
      if (right[1].length !== left[1].length) {
        return right[1].length - left[1].length;
      }
      const folderKey = normalizeWorkCandidateKey(folderName);
      const leftInFolder = folderKey.includes(left[0]) ? 1 : 0;
      const rightInFolder = folderKey.includes(right[0]) ? 1 : 0;
      if (rightInFolder !== leftInFolder) {
        return rightInFolder - leftInFolder;
      }
      return right[0].length - left[0].length;
    })[0]?.[1];

  if (bestCandidateGroup?.length) {
    return [...bestCandidateGroup].sort((left, right) => {
      const leftMarks = (left.normalize("NFD").match(/[\u0591-\u05c7]/gu) ?? []).length;
      const rightMarks = (right.normalize("NFD").match(/[\u0591-\u05c7]/gu) ?? []).length;
      return leftMarks - rightMarks || left.length - right.length;
    })[0];
  }

  return sanitizeFolderUnitName(folderName) ?? GOOGLE_DRIVE_FOLDER_LABEL;
}

function splitLessonNumberFromName(value: string | null): {
  lessonName: string | null;
  lessonNumber: string | null;
} {
  const normalized = normalizeFileNameMetaValue(value);
  if (!normalized) {
    return { lessonName: null, lessonNumber: null };
  }

  const numberedName = normalized.match(/^(?:שיעור\s*)?(\d+(?:[.\-]\d+)*)\s*[\.\)]?\s*(.+)$/u);
  if (numberedName?.[1]) {
    return {
      lessonName: normalizeFileNameMetaValue(numberedName[2]),
      lessonNumber: numberedName[1],
    };
  }

  return { lessonName: normalized, lessonNumber: null };
}

function extractTrailingLessonPart(value: string): {
  lessonName: string | null;
  unitName: string | null;
} {
  const trailingPart = value.match(/^(.*?)\s+((?:חלק|פרק|מפגש)\s+[א-תA-Za-z0-9]+)$/u);
  if (!trailingPart) {
    return {
      lessonName: null,
      unitName: normalizeFileNameMetaValue(value),
    };
  }

  return {
    lessonName: normalizeFileNameMetaValue(trailingPart[2]),
    unitName: normalizeFileNameMetaValue(trailingPart[1]),
  };
}

export function inferLessonMetaFromFileName(fileName: string): Pick<
  LessonMeta,
  "lessonName" | "lessonNumber" | "unitName"
> {
  const stem = stripFileNameNoise(fileName);
  const empty = {
    lessonName: null,
    lessonNumber: null,
    unitName: null,
  };
  if (!stem) {
    return empty;
  }

  const explicitLesson = stem.match(
    /^(.*?)\s*(?:[-–—|_]\s*)?(?:שיעור|מפגש)\s*(?:מס(?:פר|׳)?\s*)?(\d+(?:[.\-]\d+)?|[א-ת])(?:\s*[:.\-–—)]\s*|\s+)?(.*?)$/u,
  );
  if (explicitLesson?.[2]) {
    const unitName = normalizeFileNameMetaValue(explicitLesson[1]);
    const trailingLessonName = normalizeFileNameMetaValue(explicitLesson[3]);
    return {
      lessonName: trailingLessonName,
      lessonNumber: explicitLesson[2],
      unitName: unitName || normalizeFileNameMetaValue(stem.replace(explicitLesson[0], "")),
    };
  }

  const workNumberLesson = stem.match(/^(.+?)\s+(\d+(?:[.\-]\d+)*)\s+(.+)$/u);
  if (workNumberLesson?.[1] && workNumberLesson[2]) {
    return {
      lessonName: normalizeFileNameMetaValue(workNumberLesson[3]),
      lessonNumber: workNumberLesson[2],
      unitName: normalizeFileNameMetaValue(workNumberLesson[1]),
    };
  }

  const leadingNumber = stem.match(/^(\d+(?:[.\-]\d+)*)\s*([^\d].+)$/u);
  if (leadingNumber?.[1]) {
    const rest = normalizeFileNameMetaValue(leadingNumber[2]) ?? "";
    const trailing = extractTrailingLessonPart(rest);
    return {
      lessonName: trailing.lessonName ?? normalizeFileNameMetaValue(rest),
      lessonNumber: leadingNumber[1],
      unitName: trailing.lessonName ? trailing.unitName : null,
    };
  }

  const segments = stem
    .split(/\s*[-–—|]\s*/u)
    .map((segment) => normalizeFileNameMetaValue(segment))
    .filter((segment): segment is string => segment != null);
  if (segments.length >= 2) {
    const lesson = splitLessonNumberFromName(segments.slice(1).join(" - "));
    return {
      lessonName: lesson.lessonName,
      lessonNumber: lesson.lessonNumber,
      unitName: segments[0],
    };
  }

  return {
    ...empty,
    unitName: normalizeFileNameMetaValue(stem),
  };
}

function completeLessonMetaFromFileName(meta: LessonMeta, fileName: string, includeLessonSpecificMeta: boolean): LessonMeta {
  const inferred = inferLessonMetaFromFileName(fileName);
  return {
    ...meta,
    unitName: meta.unitName ?? inferred.unitName,
    lessonNumber: includeLessonSpecificMeta ? meta.lessonNumber ?? inferred.lessonNumber : meta.lessonNumber,
    lessonName: includeLessonSpecificMeta ? meta.lessonName ?? inferred.lessonName : meta.lessonName,
  };
}

function extractTextContent(value: string | null | undefined): string | null {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

function rowMentionsGoogleDocs(rowHtml: string): boolean {
  return /\bGoogle Docs\b/i.test(rowHtml) || /application\/vnd\.google-apps\.document/i.test(rowHtml);
}

function rowMentionsMicrosoftWord(rowHtml: string): boolean {
  return (
    /\bMicrosoft Word\b/i.test(rowHtml) ||
    /application\/(?:msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)/i.test(
      rowHtml,
    )
  );
}

function rowMentionsFolder(rowHtml: string): boolean {
  return /\bShared folder\b/i.test(rowHtml) || /\bfolder\b/i.test(rowHtml);
}

function buildFolderMeta(folderName: string | null, lessons: ParsedLessonFile[]): LessonMeta {
  const commonKeys: Array<keyof LessonMeta> = ["unitName", "cluster", "pair"];
  const sharedMeta = Object.fromEntries(
    commonKeys.map((key) => {
      const firstValue = lessons[0]?.meta[key] ?? null;
      const hasSingleValue = lessons.every((lesson) => lesson.meta[key] === firstValue);
      return [key, hasSingleValue ? firstValue : null];
    }),
  ) as Pick<LessonMeta, "unitName" | "cluster" | "pair">;

  return {
    ...sharedMeta,
    lessonNumber: null,
    lessonName: folderName,
    lessonType: GOOGLE_DRIVE_FOLDER_LABEL,
  };
}

function parseFolderTitle(html: string): string | null {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = extractTextContent(titleMatch?.[1]);
  if (!title) {
    return null;
  }

  return title
    .replace(/\s+[–-]\s+Google Drive$/u, "")
    .replace(/^‪|‬|‏/gu, "")
    .trim();
}

function extractFileNameFromRowHtml(rowHtml: string): string | null {
  const directNameMatch = rowHtml.match(/<strong[^>]*class="[^"]*\bDNoYtb\b[^"]*"[^>]*>([\s\S]*?)<\/strong>/i);
  const directName = extractTextContent(directNameMatch?.[1]);
  if (
    directName &&
    (isSupportedWordDocumentName(directName) ||
      rowMentionsMicrosoftWord(rowHtml) ||
      rowMentionsGoogleDocs(rowHtml) ||
      rowMentionsFolder(rowHtml))
  ) {
    const normalizedDirectName = normalizeFileName(directName);
    return rowMentionsMicrosoftWord(rowHtml) && !isSupportedWordDocumentName(normalizedDirectName)
      ? `${normalizedDirectName}.docx`
      : normalizedDirectName;
  }

  const ariaLabelMatch = rowHtml.match(/\baria-label="([^"]+)"/i);
  const ariaLabel = extractTextContent(ariaLabelMatch?.[1]);
  if (!ariaLabel) {
    return null;
  }

  const match = ariaLabel.match(/^(.*?\.(?:docx|docm))/i);
  if (match?.[1]) {
    return normalizeFileName(match[1]);
  }

  if (rowMentionsFolder(rowHtml)) {
    return normalizeFileName(ariaLabel.replace(/\s+Shared folder\b/i, ""));
  }

  if (rowMentionsGoogleDocs(rowHtml)) {
    return normalizeFileName(ariaLabel.replace(/\s+Google Docs\b.*$/i, ""));
  }

  if (rowMentionsMicrosoftWord(rowHtml)) {
    const wordName = normalizeFileName(ariaLabel.replace(/\s+Microsoft Word\b.*$/i, ""));
    return isSupportedWordDocumentName(wordName) ? wordName : `${wordName}.docx`;
  }

  return null;
}

export function extractGoogleDriveFolderId(folderUrl: string): string | null {
  const trimmed = String(folderUrl ?? "").trim();
  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase();
    if (!hostname.includes("drive.google.com")) {
      return null;
    }

    const folderPathMatch = url.pathname.match(/\/drive\/(?:mobile\/)?(?:u\/\d+\/)?folders\/([^/?#]+)/i);
    if (folderPathMatch?.[1]) {
      return folderPathMatch[1];
    }

    if (url.pathname.toLowerCase().endsWith("/folderview") || url.pathname.toLowerCase().endsWith("/embeddedfolderview")) {
      const queryId = extractTextContent(url.searchParams.get("id"));
      return queryId;
    }

    const openId = extractTextContent(url.searchParams.get("id"));
    if (openId) {
      return openId;
    }

    return null;
  } catch {
    return null;
  }
}

export function extractGoogleDriveWordFilesFromHtml(html: string): GoogleDriveFolderWordFile[] {
  return extractGoogleDriveRowsFromHtml(html).files;
}

function extractGoogleDriveRowsFromHtml(html: string): {
  files: GoogleDriveFolderWordFile[];
  folders: GoogleDriveChildFolder[];
} {
  const files = new Map<string, GoogleDriveFolderWordFile>();
  const folders = new Map<string, GoogleDriveChildFolder>();
  const rowPattern = /<tr\b(?=[^>]*\bdata-id="([^"]+)")(?=[^>]*\bdata-target="doc")[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowPattern.exec(html)) != null) {
    const fileId = extractTextContent(rowMatch[1]);
    const rowHtml = rowMatch[2];
    const fileName = extractFileNameFromRowHtml(rowHtml);
    const isGoogleDoc = rowMentionsGoogleDocs(rowHtml);
    const isWordFile = Boolean(
      fileName && (isSupportedWordDocumentName(fileName) || rowMentionsMicrosoftWord(rowHtml)),
    );
    const isFolder = Boolean(fileName && rowMentionsFolder(rowHtml) && !isGoogleDoc && !isWordFile);

    if (!fileId || !fileName) {
      continue;
    }

    if (isFolder) {
      folders.set(fileId, {
        folderId: fileId,
        folderName: normalizeFileName(fileName),
      });
      continue;
    }

    if (!isWordFile && !isGoogleDoc) {
      continue;
    }

    files.set(fileId, {
      fileId,
      fileName: normalizeFileName(fileName),
      downloadUrl: isGoogleDoc ? toGoogleDocsExportUrl(fileId) : toDriveDownloadUrl(fileId),
    });
  }

  const sortByName = <T extends { fileName?: string; folderName?: string }>(left: T, right: T) =>
    (left.fileName ?? left.folderName ?? "").localeCompare(right.fileName ?? right.folderName ?? "", "he", {
      numeric: true,
      sensitivity: "base",
    });

  return {
    files: Array.from(files.values()).sort(sortByName),
    folders: Array.from(folders.values()).sort(sortByName),
  };
}

export async function fetchGoogleDriveFolderListing(folderUrl: string): Promise<GoogleDriveFolderListing> {
  const trimmedUrl = String(folderUrl ?? "").trim();
  const folderId = extractGoogleDriveFolderId(trimmedUrl);
  if (!folderId) {
    throw new Error("Google Drive folder link is invalid. Use a shared folder URL.");
  }

  const visitedFolderIds = new Set<string>();
  const folderListing = await fetchGoogleDriveFolderListingById(folderId, trimmedUrl, 0, visitedFolderIds);

  return {
    ...folderListing,
    sourceUrl: trimmedUrl,
  };
}

async function fetchGoogleDriveFolderListingById(
  folderId: string,
  sourceUrl: string,
  depth: number,
  visitedFolderIds: Set<string>,
): Promise<GoogleDriveFolderListing> {
  if (visitedFolderIds.has(folderId)) {
    return {
      folderId,
      folderName: null,
      files: [],
      sourceUrl,
    };
  }

  visitedFolderIds.add(folderId);
  const response = await fetch(`https://drive.google.com/drive/mobile/folders/${encodeURIComponent(folderId)}?usp=sharing`, {
    redirect: "follow",
    headers: GOOGLE_DRIVE_REQUEST_HEADERS,
  });

  if (!response.ok) {
    throw new Error(`Failed to load Google Drive folder (${response.status}).`);
  }

  const html = await response.text();
  const { files, folders } = extractGoogleDriveRowsFromHtml(html);

  if (depth < MAX_GOOGLE_DRIVE_FOLDER_DEPTH) {
    for (const folder of folders) {
      const childListing = await fetchGoogleDriveFolderListingById(
        folder.folderId,
        `https://drive.google.com/drive/folders/${folder.folderId}`,
        depth + 1,
        visitedFolderIds,
      );
      files.push(...childListing.files);
    }
  }

  return {
    folderId,
    folderName: parseFolderTitle(html),
    files: files.sort((left, right) =>
      left.fileName.localeCompare(right.fileName, "he", { numeric: true, sensitivity: "base" }),
    ),
    sourceUrl,
  };
}

export async function downloadGoogleDriveWordFile(file: GoogleDriveFolderWordFile): Promise<Buffer> {
  const response = await fetch(file.downloadUrl, {
    redirect: "follow",
    headers: GOOGLE_DRIVE_REQUEST_HEADERS,
  });
  if (!response.ok) {
    throw new Error(`Failed to download "${file.fileName}" (${response.status}).`);
  }

  const contentLengthHeader = response.headers.get("content-length");
  const contentLength = Number.parseInt(contentLengthHeader ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_WORD_DOCUMENT_BYTES) {
    throw new Error(`"${file.fileName}" exceeds the 20MB limit.`);
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/html")) {
    throw new Error(`Google Drive did not return the Word file for "${file.fileName}". Make sure the file is shared publicly.`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) {
    throw new Error(`"${file.fileName}" is empty.`);
  }

  if (buffer.length > MAX_WORD_DOCUMENT_BYTES) {
    throw new Error(`"${file.fileName}" exceeds the 20MB limit.`);
  }

  return buffer;
}

export function flattenParsedLessonFiles(
  parsed: ParsedLesson,
  sourceFileName: string,
  lessonIndexOffset = 0,
): ParsedLessonFile[] {
  const jsonBaseName = sanitizeJsonBaseName(sourceFileName);
  const sourceLessons = parsed.lessons?.length
    ? parsed.lessons
    : [
        {
          lessonIndex: 1,
          fileName: `${jsonBaseName}.json`,
          meta: parsed.meta,
          pages: parsed.pages,
          sourceFormat: parsed.sourceFormat,
        },
      ];
  const includeLessonSpecificMeta = sourceLessons.length === 1;

  return sourceLessons.map((lesson, index) => ({
    lessonIndex: lessonIndexOffset + index + 1,
    fileName:
      sourceLessons.length > 1
        ? `${jsonBaseName}-lesson-${index + 1}.json`
        : `${jsonBaseName}.json`,
    meta: completeLessonMetaFromFileName(lesson.meta, sourceFileName, includeLessonSpecificMeta),
    pages: lesson.pages,
    sourceFormat: lesson.sourceFormat ?? parsed.sourceFormat,
  }));
}

export function buildParsedLessonFromFolder(
  folderName: string | null,
  lessons: ParsedLessonFile[],
): ParsedLesson {
  const sourceFormats = new Set(
    lessons.map((lesson) => lesson.sourceFormat).filter((value) => value !== undefined),
  );

  return {
    meta: buildFolderMeta(folderName, lessons),
    pages: lessons.flatMap((lesson) => lesson.pages),
    lessons,
    ...(sourceFormats.size === 1
      ? { sourceFormat: [...sourceFormats][0] }
      : {}),
  };
}
