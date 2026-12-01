import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { FormsController } from "./forms.controller";
import { FormsService } from "./forms.service";

@Module({
  imports: [NotificationsModule],
  controllers: [FormsController],
  providers: [FormsService],
})
export class FormsModule {}
