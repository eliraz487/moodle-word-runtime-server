import { Module } from "@nestjs/common";
import { WordLessonController } from "./word-lesson.controller";

@Module({
  controllers: [WordLessonController],
})
export class WordLessonModule {}
