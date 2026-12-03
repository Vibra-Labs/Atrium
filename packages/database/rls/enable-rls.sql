-- =============================================================================
-- Enable Row Level Security on all Atrium tables
-- =============================================================================
-- This script is IDEMPOTENT -- safe to run multiple times.
--
-- Purpose: Lock down Supabase's PostgREST surface. The `anon` and
-- `authenticated` roles lose all direct table access. The `postgres`
-- superuser (used by Prisma / the API) bypasses RLS automatically.
--
-- No permissive policies are created, so even if RLS is enabled, the
-- anon/authenticated roles have zero access through PostgREST.
-- =============================================================================

BEGIN;

-- ─── Enable RLS on every table ──────────────────────────────────────────────
-- ALTER TABLE ... ENABLE ROW LEVEL SECURITY is a no-op if already enabled.
-- Every table in schema.prisma must be listed here (enforced by enable-rls.spec.ts).

ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "two_factor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "passkey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "verification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "member" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invitation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "api_key" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_client" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_resource" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_client_resource" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_refresh_token" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_access_token" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_consent" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "oauth_client_assertion" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_grant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_pending_grant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_client" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_update" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "decision_option" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "decision_vote" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "comment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_line_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_note" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_form" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "form_template" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "form_answer_revision" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "client_profile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "branding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "system_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_status" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_version" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_response" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "signature_field" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_audit_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_access_token" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription_plan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plan_offer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notification" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "push_subscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "activity_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "file_label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "member_label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "company" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_source" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pursuit_pipeline" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pursuit_stage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_note" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_label" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_contact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_contact_gap" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_entry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_destination" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_delivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_pursuit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_pursuit_event" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_cost_line" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pending_project_access" ENABLE ROW LEVEL SECURITY;

-- ─── Revoke direct access from anon and authenticated roles ─────────────────
-- REVOKE is idempotent -- revoking a privilege that was never granted is a no-op.

REVOKE ALL ON "user" FROM anon, authenticated;
REVOKE ALL ON "session" FROM anon, authenticated;
REVOKE ALL ON "two_factor" FROM anon, authenticated;
REVOKE ALL ON "passkey" FROM anon, authenticated;
REVOKE ALL ON "account" FROM anon, authenticated;
REVOKE ALL ON "verification" FROM anon, authenticated;
REVOKE ALL ON "organization" FROM anon, authenticated;
REVOKE ALL ON "member" FROM anon, authenticated;
REVOKE ALL ON "invitation" FROM anon, authenticated;
REVOKE ALL ON "api_key" FROM anon, authenticated;
REVOKE ALL ON "oauth_client" FROM anon, authenticated;
REVOKE ALL ON "oauth_resource" FROM anon, authenticated;
REVOKE ALL ON "oauth_client_resource" FROM anon, authenticated;
REVOKE ALL ON "oauth_refresh_token" FROM anon, authenticated;
REVOKE ALL ON "oauth_access_token" FROM anon, authenticated;
REVOKE ALL ON "oauth_consent" FROM anon, authenticated;
REVOKE ALL ON "oauth_client_assertion" FROM anon, authenticated;
REVOKE ALL ON "mcp_grant" FROM anon, authenticated;
REVOKE ALL ON "mcp_pending_grant" FROM anon, authenticated;
REVOKE ALL ON "project" FROM anon, authenticated;
REVOKE ALL ON "project_client" FROM anon, authenticated;
REVOKE ALL ON "file" FROM anon, authenticated;
REVOKE ALL ON "project_update" FROM anon, authenticated;
REVOKE ALL ON "task" FROM anon, authenticated;
REVOKE ALL ON "decision_option" FROM anon, authenticated;
REVOKE ALL ON "decision_vote" FROM anon, authenticated;
REVOKE ALL ON "comment" FROM anon, authenticated;
REVOKE ALL ON "invoice" FROM anon, authenticated;
REVOKE ALL ON "invoice_line_item" FROM anon, authenticated;
REVOKE ALL ON "project_note" FROM anon, authenticated;
REVOKE ALL ON "project_form" FROM anon, authenticated;
REVOKE ALL ON "form_template" FROM anon, authenticated;
REVOKE ALL ON "form_answer_revision" FROM anon, authenticated;
REVOKE ALL ON "client_profile" FROM anon, authenticated;
REVOKE ALL ON "branding" FROM anon, authenticated;
REVOKE ALL ON "system_settings" FROM anon, authenticated;
REVOKE ALL ON "project_status" FROM anon, authenticated;
REVOKE ALL ON "document" FROM anon, authenticated;
REVOKE ALL ON "document_version" FROM anon, authenticated;
REVOKE ALL ON "document_response" FROM anon, authenticated;
REVOKE ALL ON "signature_field" FROM anon, authenticated;
REVOKE ALL ON "document_audit_event" FROM anon, authenticated;
REVOKE ALL ON "document_access_token" FROM anon, authenticated;
REVOKE ALL ON "subscription_plan" FROM anon, authenticated;
REVOKE ALL ON "subscription" FROM anon, authenticated;
REVOKE ALL ON "plan_offer" FROM anon, authenticated;
REVOKE ALL ON "notification" FROM anon, authenticated;
REVOKE ALL ON "push_subscription" FROM anon, authenticated;
REVOKE ALL ON "activity_log" FROM anon, authenticated;
REVOKE ALL ON "label" FROM anon, authenticated;
REVOKE ALL ON "project_label" FROM anon, authenticated;
REVOKE ALL ON "task_label" FROM anon, authenticated;
REVOKE ALL ON "file_label" FROM anon, authenticated;
REVOKE ALL ON "member_label" FROM anon, authenticated;
REVOKE ALL ON "company" FROM anon, authenticated;
REVOKE ALL ON "lead_source" FROM anon, authenticated;
REVOKE ALL ON "pursuit_pipeline" FROM anon, authenticated;
REVOKE ALL ON "pursuit_stage" FROM anon, authenticated;
REVOKE ALL ON "contact" FROM anon, authenticated;
REVOKE ALL ON "contact_note" FROM anon, authenticated;
REVOKE ALL ON "contact_event" FROM anon, authenticated;
REVOKE ALL ON "contact_label" FROM anon, authenticated;
REVOKE ALL ON "project_contact" FROM anon, authenticated;
REVOKE ALL ON "project_contact_gap" FROM anon, authenticated;
REVOKE ALL ON "time_entry" FROM anon, authenticated;
REVOKE ALL ON "integration_destination" FROM anon, authenticated;
REVOKE ALL ON "integration_delivery" FROM anon, authenticated;
REVOKE ALL ON "project_pursuit" FROM anon, authenticated;
REVOKE ALL ON "project_pursuit_event" FROM anon, authenticated;
REVOKE ALL ON "project_cost_line" FROM anon, authenticated;
REVOKE ALL ON "pending_project_access" FROM anon, authenticated;

COMMIT;
