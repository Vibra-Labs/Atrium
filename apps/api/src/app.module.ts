import { Module } from "@nestjs/common";
import type { MiddlewareConsumer, NestModule } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { SecondFactorGuard } from "./two-factor/second-factor.guard";
import { TwoFactorModule } from "./two-factor/two-factor.module";
import { SessionsModule } from "./sessions/sessions.module";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { LoggerModule } from "nestjs-pino";
import { IncomingMessage, ServerResponse } from "http";
import { PrismaModule } from "./prisma/prisma.module";
import { AuthModule } from "./auth/auth.module";
import { ProjectsModule } from "./projects/projects.module";
import { FilesModule } from "./files/files.module";
import { BrandingModule } from "./branding/branding.module";
import { MailModule } from "./mail/mail.module";
import { ClientsModule } from "./clients/clients.module";
import { OnboardingModule } from "./onboarding/onboarding.module";
import { UpdatesModule } from "./updates/updates.module";
import { NotesModule } from "./notes/notes.module";
import { FormsModule } from "./forms/forms.module";
import { TasksModule } from "./tasks/tasks.module";
import { InvoicesModule } from "./invoices/invoices.module";
import { SearchModule } from "./search/search.module";
import { SettingsModule } from "./settings/settings.module";
import { SetupModule } from "./setup/setup.module";
import { BillingModule } from "./billing/billing.module";
import { TrialModule } from "./trial/trial.module";
import { PlanOffersModule } from "./plan-offers/plan-offers.module";
import { DigestModule } from "./digest/digest.module";
import { DashboardLayoutModule } from "./dashboard-layout/dashboard-layout.module";
import { SidebarMenuModule } from "./sidebar-menu/sidebar-menu.module";
import { GettingStartedModule } from "./getting-started/getting-started.module";
import { AccountModule } from "./account/account.module";
import { DocumentsModule } from "./documents/documents.module";
import { ActivityModule } from "./activity/activity.module";
import { CommentsModule } from "./comments/comments.module";
import { LabelsModule } from "./labels/labels.module";
import { PaymentsModule } from "./payments/payments.module";
import { EmbedsModule } from "./embeds/embeds.module";
import { TimeEntriesModule } from "./time-entries/time-entries.module";
import { ReportsModule } from "./reports/reports.module";
import { CalendarModule } from "./calendar/calendar.module";
import { ApiKeysModule } from "./api-keys/api-keys.module";
import { IntegrationsModule } from "./integrations/integrations.module";
import { DemoCoreModule } from "./demo/demo-core.module";
import { DemoModule } from "./demo/demo.module";
import { DemoGuard } from "./demo/demo.guard";
import { McpModule } from "./mcp/mcp.module";
import { McpAuthModule } from "./mcp-auth/mcp-auth.module";
import { ContactSyncModule } from "./contact-sync/contact-sync.module";
import { ContactsModule } from "./contacts/contacts.module";
import { OrganizationModule } from "./organization/organization.module";
import { HealthController } from "./health.controller";
import { SessionMiddleware } from "./auth/session.middleware";
import { PreviewModeMiddleware } from "./auth/preview-mode.middleware";
import { PreviewModeGuard } from "./auth/preview-mode.guard";
import { AllExceptionsFilter } from "./common";
import { CsrfGuard } from "./common/guards/csrf.guard";
import { PlanGuard } from "./common/guards/plan.guard";
import { redactUrl } from "./common/helpers/redact-url";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        transport:
          process.env.NODE_ENV !== "production"
            ? { target: "pino-pretty", options: { colorize: true } }
            : undefined,
        level: process.env.LOG_LEVEL || "info",
        autoLogging: {
          ignore: (req: IncomingMessage) => req.url === "/api/health",
        },
        serializers: {
          req: (req: IncomingMessage) => ({
            method: req.method,
            // Query values and path tokens (magic links, signing links, reset tokens) stay out of logs.
            url: redactUrl(req.url),
          }),
          res: (res: ServerResponse) => ({
            statusCode: res.statusCode,
          }),
        },
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: parseInt(process.env.THROTTLE_LIMIT || "100", 10) }]),
    PrismaModule,
    ContactSyncModule,
    ContactsModule,
    AuthModule,
    ProjectsModule,
    FilesModule,
    BrandingModule,
    MailModule,
    ClientsModule,
    OnboardingModule,
    UpdatesModule,
    NotesModule,
    FormsModule,
    TasksModule,
    InvoicesModule,
    SearchModule,
    SettingsModule,
    SetupModule,
    BillingModule,
    TrialModule,
    PlanOffersModule,
    DigestModule,
    DashboardLayoutModule,
    SidebarMenuModule,
    GettingStartedModule,
    AccountModule,
    DocumentsModule,
    ActivityModule,
    CommentsModule,
    LabelsModule,
    PaymentsModule,
    EmbedsModule,
    TimeEntriesModule,
    ReportsModule,
    CalendarModule,
    ApiKeysModule,
    IntegrationsModule,
    McpModule,
    DemoCoreModule,
    DemoModule,
    McpAuthModule,
    OrganizationModule,
    TwoFactorModule,
    SessionsModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfGuard,
    },
    {
      provide: APP_GUARD,
      useClass: SecondFactorGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PlanGuard,
    },
    {
      provide: APP_GUARD,
      useClass: DemoGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PreviewModeGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(SessionMiddleware, PreviewModeMiddleware)
      .forRoutes("*");
  }
}
