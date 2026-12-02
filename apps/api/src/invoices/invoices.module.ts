import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { NotificationsModule } from "../notifications/notifications.module";
import { ContactSyncModule } from "../contact-sync/contact-sync.module";
import { FilesModule } from "../files/files.module";
import { InvoicesController } from "./invoices.controller";
import { InvoicesService } from "./invoices.service";
import { InvoicePdfService } from "./invoice-pdf.service";
import { InvoiceOverdueTask } from "./invoice-overdue.task";
import { RecurringInvoiceTask } from "./recurring-invoice.task";

@Module({
  imports: [ScheduleModule.forRoot(), NotificationsModule, FilesModule, ContactSyncModule],
  controllers: [InvoicesController],
  providers: [InvoicesService, InvoicePdfService, InvoiceOverdueTask, RecurringInvoiceTask],
  exports: [InvoicesService],
})
export class InvoicesModule {}
