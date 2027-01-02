-- What the account of the workers may do in LobeHub's database: read and write the rows of every
-- table, like LobeHub Server, also of tables that later versions add. It owns nothing, so it cannot
-- change or drop a table, and these rights are for this database only. An account of its own tells
-- its connections and queries apart from those of LobeHub Server.
--
-- Create the role first, then run
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f internal/agentruntime/store/grants.sql
-- as the role that owns the tables and creates new ones. Replace lobehub_agent_runtime if the role of
-- the workers has another name.

GRANT USAGE ON SCHEMA public TO lobehub_agent_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO lobehub_agent_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lobehub_agent_runtime;

-- This only covers what the role that runs it creates. When you run it as another one, say whose
-- tables are meant: ALTER DEFAULT PRIVILEGES FOR ROLE table_owner IN SCHEMA public …
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO lobehub_agent_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO lobehub_agent_runtime;
