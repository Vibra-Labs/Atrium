import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { ActivityModule } from "../activity/activity.module";
import { FilesModule } from "../files/files.module";
import { FormsController } from "./forms.controller";
import { FormsService } from "./forms.service";
import { FormTemplatesController } from "./form-templates.controller";
import { FormTemplatesService } from "./form-templates.service";

@Module({
  imports: [NotificationsModule, ActivityModule, FilesModule],
  controllers: [FormsController, FormTemplatesController],
  providers: [FormsService, FormTemplatesService],
})
export class FormsModule {}
