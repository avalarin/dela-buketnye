\set ON_ERROR_STOP on
\getenv app_password DEV_APP_PASSWORD
\getenv migration_password DEV_MIGRATION_PASSWORD

REVOKE ALL ON DATABASE shop FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SELECT 'CREATE ROLE dev_app LOGIN CONNECTION LIMIT 12' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dev_app') \gexec
SELECT 'CREATE ROLE dev_migrate LOGIN CONNECTION LIMIT 3' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dev_migrate') \gexec
ALTER ROLE dev_app PASSWORD :'app_password';
ALTER ROLE dev_migrate PASSWORD :'migration_password';
GRANT CONNECT ON DATABASE shop TO dev_app, dev_migrate;
ALTER ROLE dev_app IN DATABASE shop SET search_path = dev;
ALTER ROLE dev_migrate IN DATABASE shop SET search_path = dev;
ALTER ROLE dev_app SET statement_timeout = '5s';
ALTER ROLE dev_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE dev_migrate SET statement_timeout = '60s';
ALTER ROLE dev_migrate SET lock_timeout = '10s';

CREATE SCHEMA IF NOT EXISTS prod;
REVOKE ALL ON SCHEMA prod FROM PUBLIC, dev_app, dev_migrate;
CREATE SCHEMA IF NOT EXISTS dev AUTHORIZATION dev_migrate;
REVOKE ALL ON SCHEMA dev FROM PUBLIC;
GRANT USAGE ON SCHEMA dev TO dev_app;
ALTER DEFAULT PRIVILEGES FOR ROLE dev_migrate IN SCHEMA dev GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dev_app;
ALTER DEFAULT PRIVILEGES FOR ROLE dev_migrate IN SCHEMA dev GRANT USAGE, SELECT ON SEQUENCES TO dev_app;
