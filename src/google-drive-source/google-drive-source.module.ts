import { Module } from "@nestjs/common";
import { GoogleDriveSourceController } from "./google-drive-source.controller";
import { GoogleDriveSourceService } from "./google-drive-source.service";

@Module({
  controllers: [GoogleDriveSourceController],
  providers: [GoogleDriveSourceService],
  exports: [GoogleDriveSourceService],
})
export class GoogleDriveSourceModule {}
