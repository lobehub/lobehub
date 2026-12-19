-- Custom SQL migration file, put your code below! --
-- Agents are shown by their display `name` ahead of the role `title`, so search must match it.
-- Rebuild agents_bm25_idx with `name` only where the pg_search index is still in use: databases
-- without the extension, or already cut over to Elasticsearch and cleaned up, keep no BM25 index.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_search')
    AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'agents_bm25_idx') THEN
    EXECUTE 'DROP INDEX IF EXISTS agents_bm25_idx';
    EXECUTE $bm25$
      CREATE INDEX agents_bm25_idx ON agents
      USING bm25 (id, name, title, description, slug, tags, system_role, user_id)
      WITH (
        key_field = 'id',
        text_fields = '{
          "name":        {"tokenizer": {"type": "icu"}},
          "title":       {"tokenizer": {"type": "icu", "stemmer": "English", "stopwords_language": "English"}},
          "description": {"tokenizer": {"type": "icu", "stemmer": "English", "stopwords_language": "English"}},
          "slug":        {"tokenizer": {"type": "icu"}},
          "system_role": {"tokenizer": {"type": "icu", "stemmer": "English", "stopwords_language": "English"}},
          "user_id":     {"fast": true, "tokenizer": {"type": "keyword"}}
        }',
        json_fields = '{
          "tags": {"tokenizer": {"type": "icu"}}
        }'
      )
    $bm25$;
  END IF;
END $$;
