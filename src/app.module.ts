import { Module } from "@nestjs/common";
import { GoogleDriveSourceModule } from "./google-drive-source/google-drive-source.module";
import { HealthController } from "./health.controller";
import { RenderModule } from "./render/render.module";
import { WordLessonModule } from "./word-lesson/word-lesson.module";
import { DiagnosticsModule } from "./diagnostics/diagnostics.module";

@Module({
  controllers: [HealthController],
  imports: [DiagnosticsModule, RenderModule, GoogleDriveSourceModule, WordLessonModule],
})
export class AppModule {}
