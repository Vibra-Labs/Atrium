/**
 * Writes the demo workspace described by demoSeedPlan.
 *
 * Lives in the API rather than in @atrium/database because the API is its only
 * runtime consumer, and a relative re-export from that package's TypeScript
 * source cannot be resolved by Node once the API is compiled. Here it is built
 * as part of the API; the CLI wrapper and the e2e setup run under Bun, which
 * imports it from this path directly.
 *
 * Idempotent, and deliberately non-destructive about identity: the
 * Organization and User rows are upserted and never deleted, so a reset that
 * runs while someone is clicking around does not invalidate their session.
 * Everything inside the workspace is replaced.
 */
import type { PrismaClient } from "@atrium/database";
import {
  DEFAULT_PURSUIT_PIPELINES,
  DEFAULT_PURSUIT_STAGES,
  DEFAULT_STATUSES,
} from "@atrium/shared";
import {
  DEMO_DEFAULT_CLIENT_EMAIL,
  DEMO_DEFAULT_OWNER_EMAIL,
  DEMO_EMAIL_DOMAIN,
} from "./demo-config";
import { demoSeedPlan, type DemoSeedPlan, type DemoUser } from "./demo-seed-plan";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The demo workspace's timezone. Fixed, so the seeded dates read the same for everyone. */
const DEMO_TIMEZONE = "America/New_York";

function at(offsetDays: number): Date {
  return new Date(Date.now() + offsetDays * DAY_MS);
}

/** Stable ids so a reseed reuses the same rows rather than accumulating them. */
function userId(slug: string, key: string): string {
  return `demo-${slug}-user-${key}`;
}

function orgId(slug: string): string {
  return `demo-${slug}-org`;
}

/**
 * Refuses to touch a workspace that is not the demo's.
 *
 * This runs before anything is deleted, and it lives here rather than in the
 * caller because this function is what does the deleting: the scheduled reset
 * had the check, `bun run db:seed:demo` did not, and that script defaults to
 * slug "demo" against whatever `DATABASE_URL` is set. Anyone whose real
 * workspace happened to be on that slug lost every project, invoice and
 * contact in it.
 *
 * The assertion is about the workspace's OWNER, not its slug — checking the
 * slug would be vacuous, since the row is looked up by slug. An owner on
 * `@demo.invalid` is something this seed guarantees and a real workspace
 * cannot have. Same contract as test/integration/guard.ts refusing a database
 * whose name does not end in `_test`. A workspace that does not exist yet is
 * fine: first boot has nothing to lose.
 */
async function assertDemoWorkspace(prisma: PrismaClient, slug: string): Promise<void> {
  const id: string = orgId(slug);

  // Another workspace on the demo's slug is checked separately, and first: the
  // upsert below would otherwise die on the slug's unique constraint, and
  // saying which workspace is in the way beats a raw Prisma error.
  const slugHolder = await prisma.organization.findUnique({
    where: { slug },
    select: { id: true },
  });
  if (slugHolder && slugHolder.id !== id) {
    throw new Error(
      `Refusing to seed the demo: the slug "${slug}" already belongs to ` +
        `workspace ${slugHolder.id}. Point DEMO_ORG_SLUG at a slug of its own.`,
    );
  }

  // By id, and only by id, because that is the row the seed upserts and
  // clearWorkspace empties. Looking it up with findFirst on
  // `OR: [{ id }, { slug }]` meant an unordered OR could return one row while
  // a different one got emptied — the check and the deletion have to be about
  // the same workspace or the check is decoration.
  const organization = await prisma.organization.findUnique({
    where: { id },
    select: {
      id: true,
      members: {
        where: { role: "owner" },
        select: { user: { select: { email: true } } },
      },
    },
  });
  if (!organization) return;

  const owners: string[] = organization.members.map((member) => member.user.email);
  const allDemoOwners: boolean =
    owners.length > 0 &&
    owners.every((email: string) => email.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN));
  if (allDemoOwners) return;

  throw new Error(
    `Refusing to seed the demo over "${slug}" (${organization.id}): its owners are ` +
      `${owners.join(", ") || "(none)"}, which is not a demo account. ` +
      `DEMO_ORG_SLUG looks like it is pointing at a real workspace.`,
  );
}

async function clearWorkspace(prisma: PrismaClient, organizationId: string): Promise<void> {
  // Ordered by dependency. Organization and User rows are left alone on purpose,
  // so a reset that lands mid-visit does not invalidate anyone's session.
  //
  // Notification and ClientProfile carry an organizationId but no FK relation,
  // so nothing cascades them: left out, they accumulate visitor-typed text and
  // links to deleted projects forever — the opposite of what the reset is for.
  // SystemSettings is not deleted (the workspace needs one) but is reset: the
  // 2FA requirement lives there, and left on it would gate every later
  // visitor behind an enrollment screen that no reset clears.
  // A timezone is set here so nothing tries to sync one. The dashboard fills a
  // missing workspace timezone from the browser, which the demo refuses — and
  // should: SystemSettings survives a reset, so the first visitor's zone would
  // stick for every visitor after them.
  await prisma.systemSettings.upsert({
    where: { organizationId },
    update: { requireTwoFactor: false, timezone: DEMO_TIMEZONE },
    create: { organizationId, requireTwoFactor: false, timezone: DEMO_TIMEZONE },
  });
  await prisma.notification.deleteMany({ where: { organizationId } });
  await prisma.clientProfile.deleteMany({ where: { organizationId } });
  await prisma.timeEntry.deleteMany({ where: { organizationId } });
  await prisma.invoice.deleteMany({ where: { organizationId } });
  await prisma.document.deleteMany({ where: { organizationId } });
  await prisma.project.deleteMany({ where: { organizationId } });
  await prisma.contact.deleteMany({ where: { organizationId } });
  await prisma.company.deleteMany({ where: { organizationId } });
  await prisma.leadSource.deleteMany({ where: { organizationId } });
  await prisma.label.deleteMany({ where: { organizationId } });
  await prisma.pursuitStage.deleteMany({ where: { organizationId } });
  await prisma.pursuitPipeline.deleteMany({ where: { organizationId } });
  await prisma.projectStatus.deleteMany({ where: { organizationId } });
}

async function upsertUsers(
  prisma: PrismaClient,
  slug: string,
  organizationId: string,
  users: DemoUser[],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const user of users) {
    const id: string = userId(slug, user.key);
    await prisma.user.upsert({
      where: { id },
      // twoFactorEnabled is reset explicitly: User rows survive a reset on
      // purpose (so do live sessions), so anything a visitor enabled on the
      // account would otherwise outlive the workspace it was enabled in.
      update: {
        name: user.name,
        email: user.email,
        emailVerified: true,
        twoFactorEnabled: false,
      },
      create: { id, name: user.name, email: user.email, emailVerified: true },
    });
    await prisma.twoFactor.deleteMany({ where: { userId: id } });
    await prisma.passkey.deleteMany({ where: { userId: id } });
    await prisma.member.upsert({
      where: { id: `${id}-member` },
      // The per-member preferences are reset too. The Member row itself has to
      // survive (deleting it would drop the membership and the session with
      // it), so anything a visitor changed here — a hidden dashboard card, a
      // digest toggle — would otherwise persist for everyone who came after.
      update: {
        role: user.role,
        dashboardHidden: [],
        weeklyUpdateReminders: true,
        mondayDigest: true,
        scheduledEmailsPausedAt: null,
      },
      create: { id: `${id}-member`, organizationId, userId: id, role: user.role },
    });
    ids.set(user.key, id);
  }
  return ids;
}

async function pinToPlan(
  prisma: PrismaClient,
  organizationId: string,
  planSlug: string,
): Promise<void> {
  const plan = await prisma.subscriptionPlan.findUnique({ where: { slug: planSlug } });
  if (!plan) {
    throw new Error(
      `The demo needs the "${planSlug}" plan. Run the main seed first (bun run db:seed).`,
    );
  }
  // No trial fields: a trial would expire and quietly cripple the demo.
  await prisma.subscription.upsert({
    where: { organizationId },
    update: { planId: plan.id, status: "active", trialEndedAt: null },
    create: { organizationId, planId: plan.id, status: "active" },
  });
}

export async function seedDemo(
  prisma: PrismaClient,
  slug: string,
  options: { ownerEmail?: string; clientEmail?: string } = {},
): Promise<{ organizationId: string }> {
  await assertDemoWorkspace(prisma, slug);

  const plan: DemoSeedPlan = demoSeedPlan(
    slug,
    options.ownerEmail ?? DEMO_DEFAULT_OWNER_EMAIL,
    options.clientEmail ?? DEMO_DEFAULT_CLIENT_EMAIL,
  );

  // Keyed on the stable id, not the slug. A slug that drifted (a rename, a
  // half-finished seed) would make a slug-keyed upsert miss and take the
  // create branch with an id the existing row still holds — a unique
  // violation that breaks every reset from then on. Upserting by id instead
  // puts the slug back where it belongs.
  const organization = await prisma.organization.upsert({
    where: { id: orgId(slug) },
    update: { name: plan.organization.name, slug, setupCompleted: true },
    create: {
      id: orgId(slug),
      name: plan.organization.name,
      slug,
      setupCompleted: true,
    },
    select: { id: true },
  });
  const organizationId: string = organization.id;

  await clearWorkspace(prisma, organizationId);
  const users: Map<string, string> = await upsertUsers(prisma, slug, organizationId, plan.users);
  await pinToPlan(prisma, organizationId, plan.planSlug);

  const ownerId: string = users.get("owner")!;

  // Recreated, not just cleared: without statuses, assertStatus 400s on every
  // status change and the status chips have nothing to render — and the only
  // other thing that restores defaults is a boot-time backfill, so the demo
  // would stay broken until the next API restart.
  await prisma.projectStatus.createMany({
    data: DEFAULT_STATUSES.map((status) => ({ ...status, organizationId })),
    skipDuplicates: true,
  });

  // Every field `PUT /branding` accepts, not just the ones the seed sets: a
  // logo URL a visitor typed outlives the reset otherwise, and
  // `GET /branding/:slug` is @Public — so one visitor's URL is fetched by the
  // browser of every later one, collecting their IP and user agent.
  const branding = {
    logoUrl: null,
    logoKey: null,
    hideLogo: false,
    primaryColor: "#1f6feb",
    accentColor: "#f0883e",
  } as const;
  await prisma.branding.upsert({
    where: { organizationId },
    update: branding,
    create: { organizationId, ...branding },
  });

  // Recreated for the same reason as the project statuses: a visitor can
  // delete these, and only `pipelineFor` heals a workspace with no pipelines.
  // The contracts board lists through `findAll`, which does not — so without
  // this the board stays empty until the API restarts.
  await prisma.pursuitPipeline.create({
    data: {
      organizationId,
      name: DEFAULT_PURSUIT_PIPELINES[0]!,
      order: 0,
      stages: {
        create: DEFAULT_PURSUIT_STAGES.map((stage, order) => ({
          organizationId,
          name: stage.name,
          slug: stage.slug,
          order,
        })),
      },
    },
  });

  const companies = new Map<string, string>();
  for (const name of plan.companies) {
    const company = await prisma.company.create({
      data: { organizationId, name },
      select: { id: true },
    });
    companies.set(name, company.id);
  }

  for (const contact of plan.contacts) {
    await prisma.contact.create({
      data: {
        organizationId,
        name: contact.name,
        email: contact.email,
        status: contact.status,
        jobTitle: contact.jobTitle,
        companyId: contact.company ? (companies.get(contact.company) ?? null) : null,
        userId: contact.email === plan.users[1].email ? users.get("client") : null,
      },
    });
  }

  const projects = new Map<string, string>();
  for (const spec of plan.projects) {
    const project = await prisma.project.create({
      data: {
        organizationId,
        name: spec.name,
        description: spec.description,
        status: spec.status,
        startDate: at(spec.startOffsetDays),
        endDate: at(spec.endOffsetDays),
      },
      select: { id: true },
    });
    projects.set(spec.key, project.id);
    for (const clientKey of spec.clientKeys) {
      await prisma.projectClient.create({
        data: { projectId: project.id, userId: users.get(clientKey)! },
      });
    }
  }

  for (const update of plan.updates) {
    await prisma.projectUpdate.create({
      data: {
        organizationId,
        projectId: projects.get(update.projectKey)!,
        authorId: users.get(update.authorKey)!,
        content: update.content,
        createdAt: at(update.createdOffsetDays),
      },
    });
  }

  for (const task of plan.tasks) {
    await prisma.task.create({
      data: {
        organizationId,
        projectId: projects.get(task.projectKey)!,
        title: task.title,
        status: task.status,
        order: task.order,
        assigneeId: task.assigneeKey ? users.get(task.assigneeKey) : null,
        requestedById: task.requestedByKey ? users.get(task.requestedByKey) : null,
        dueDate: task.dueOffsetDays === null ? null : at(task.dueOffsetDays),
        closedAt: task.status === "done" ? at(-1) : null,
      },
    });
  }

  for (const invoice of plan.invoices) {
    const total: number = invoice.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    );
    await prisma.invoice.create({
      data: {
        organizationId,
        projectId: projects.get(invoice.projectKey)!,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        dueDate: at(invoice.dueOffsetDays),
        paidAt: invoice.status === "paid" ? at(invoice.dueOffsetDays - 2) : null,
        paidAmount: invoice.status === "paid" ? total : null,
        lineItems: { create: invoice.items },
      },
    });
  }

  for (const doc of plan.documents) {
    const projectId: string = projects.get(doc.projectKey)!;
    const file = await prisma.file.create({
      data: {
        organizationId,
        projectId,
        uploadedById: ownerId,
        filename: doc.filename,
        mimeType: "application/pdf",
        sizeBytes: 182_000,
        // No storageKey: uploads are off in the demo and nothing serves these bytes.
      },
      select: { id: true },
    });
    const document = await prisma.document.create({
      data: {
        organizationId,
        projectId,
        uploadedById: ownerId,
        fileId: file.id,
        type: doc.type,
        title: doc.title,
        status: doc.status,
        requiresSignature: doc.requiresSignature,
        sentAt: at(-11),
      },
      select: { id: true },
    });
    if (doc.requiresSignature) {
      await prisma.signatureField.create({
        data: {
          documentId: document.id,
          pageNumber: 0,
          x: 0.12,
          y: 0.78,
          width: 0.3,
          height: 0.06,
          label: "Client signature",
          signerOrder: 1,
        },
      });
    }
    const events: string[] = doc.status === "signed" ? ["created", "sent", "viewed", "signed"] : ["created", "sent"];
    for (const [index, action] of events.entries()) {
      await prisma.documentAuditEvent.create({
        data: {
          documentId: document.id,
          action,
          userId: action === "signed" ? users.get("client") : ownerId,
          createdAt: at(-11 + index),
        },
      });
    }
  }

  for (const entry of plan.timeEntries) {
    const startedAt: Date = at(entry.startedOffsetDays);
    await prisma.timeEntry.create({
      data: {
        organizationId,
        projectId: projects.get(entry.projectKey)!,
        userId: users.get(entry.userKey)!,
        description: entry.description,
        startedAt,
        endedAt: new Date(startedAt.getTime() + entry.durationSec * 1000),
        durationSec: entry.durationSec,
      },
    });
  }

  return { organizationId };
}
