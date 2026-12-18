-- Apply once as the project's Postgres administrator. Set the login password
-- interactively with psql's \password talant_app after this transaction.
BEGIN;
DO $bootstrap$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'talant_app') THEN
        CREATE ROLE talant_app LOGIN;
    END IF;
END
$bootstrap$;

CREATE SCHEMA IF NOT EXISTS talant;
REVOKE ALL ON SCHEMA talant FROM PUBLIC;
DO $bootstrap$
DECLARE
    api_role name;
BEGIN
    FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
    LOOP
        EXECUTE format('REVOKE ALL ON SCHEMA talant FROM %I', api_role);
    END LOOP;
END
$bootstrap$;
GRANT USAGE, CREATE ON SCHEMA talant TO talant_app;
ALTER ROLE talant_app SET search_path TO talant;
COMMIT;
