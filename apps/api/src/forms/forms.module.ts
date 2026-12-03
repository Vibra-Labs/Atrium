import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { FormsController } from "./forms.controller";
import { FormsService } from "./forms.service";
import { FormTemplatesController } from "./form-templates.controller";
import { FormTemplatesService } from "./form-templates.service";

@Module({
  imports: [NotificationsModule],
  controllers: [FormsController, FormTemplatesController],
  providers: [FormsService, FormTemplatesService],
})
export class FormsModule {}
