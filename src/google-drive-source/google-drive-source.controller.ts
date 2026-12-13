import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from "@nestjs/common";
import { GoogleDriveSourceService } from "./google-drive-source.service";

@Controller("google-drive-source")
export class GoogleDriveSourceController {
  constructor(
    @Inject(GoogleDriveSourceService)
    private readonly googleDriveSourceService: GoogleDriveSourceService,
  ) {}

  @Post("lesson")
  @HttpCode(HttpStatus.OK)
  async resolveLessonFolder(
    @Body() body: { folderUrl?: string },
  ) {
    const folderUrl = body.folderUrl?.trim() ?? "";
    if (!folderUrl) {
      throw new BadRequestException("Missing Google Drive folder URL");
    }

    try {
      return await this.googleDriveSourceService.resolveLessonFolder(folderUrl);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to resolve Google Drive lesson folder";
      throw new BadRequestException(message);
    }
  }

  @Post("parsed-folder")
  @HttpCode(HttpStatus.OK)
  async resolveParsedFolder(@Body() body: { folderUrl?: string }) {
    const folderUrl = body.folderUrl?.trim() ?? "";
    if (!folderUrl) {
      throw new BadRequestException("Missing Google Drive folder URL");
    }

    try {
      return await this.googleDriveSourceService.resolveParsedFolder(folderUrl);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to resolve parsed Google Drive folder";
      throw new BadRequestException(message);
    }
  }

  @Post("parsed-lesson")
  @HttpCode(HttpStatus.OK)
  async resolveParsedLesson(@Body() body: { fileName?: string; folderUrl?: string; lessonId?: string }) {
    const folderUrl = body.folderUrl?.trim() ?? "";
    if (!folderUrl) {
      throw new BadRequestException("Missing Google Drive folder URL");
    }

    try {
      return await this.googleDriveSourceService.resolveParsedLesson(
        folderUrl,
        body.lessonId?.trim() || null,
        body.fileName?.trim() || null,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to resolve parsed Google Drive lesson";
      throw new BadRequestException(message);
    }
  }

  @Post("folder-index")
  @HttpCode(HttpStatus.OK)
  async resolveFolderIndex(@Body() body: { folderUrl?: string }) {
    const folderUrl = body.folderUrl?.trim() ?? "";
    if (!folderUrl) {
      throw new BadRequestException("Missing Google Drive folder URL");
    }

    try {
      return await this.googleDriveSourceService.resolveFolderIndex(folderUrl);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Failed to resolve Google Drive folder index";
      throw new BadRequestException(message);
    }
  }
}
