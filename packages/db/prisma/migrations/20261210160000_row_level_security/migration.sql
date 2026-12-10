-- Row-level security as a second layer under the API's own tenant filters.
--
-- The connection role (the table owner) is not subject to these policies, so the worker,
-- scheduler, migrations and the API's own cross-tenant paths (login, API key lookup,
-- outbox relay) are unaffected. API requests made on behalf of an organization switch to
-- `jobflow_tenant` for the length of a transaction and set `jobflow.organization_id`;
-- see packages/db/src/tenant.ts. Both settings are transaction-local.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jobflow_tenant') THEN
    CREATE ROLE jobflow_tenant NOLOGIN;
  END IF;
END
$$;

GRANT jobflow_tenant TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO jobflow_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jobflow_tenant;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jobflow_tenant;
REVOKE ALL ON "_prisma_migrations" FROM jobflow_tenant;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO jobflow_tenant;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO jobflow_tenant;

-- NULL when unset, so a forgotten tenant context matches no rows instead of erroring.
CREATE FUNCTION jobflow_current_organization() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('jobflow.organization_id', true), '')::uuid $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'Application', 'ApiKey', 'Queue', 'Job', 'JobExecution', 'JobEvent',
    'Schedule', 'AuditLog', 'IdempotencyRecord', 'Invitation'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO jobflow_tenant
         USING ("organizationId" = jobflow_current_organization())
         WITH CHECK ("organizationId" = jobflow_current_organization())',
      t
    );
  END LOOP;
END
$$;

-- Workers are written only by worker processes. Tenants can see their own and shared ones.
ALTER TABLE "Worker" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON "Worker" FOR SELECT TO jobflow_tenant
  USING ("organizationId" IS NULL OR "organizationId" = jobflow_current_organization());
