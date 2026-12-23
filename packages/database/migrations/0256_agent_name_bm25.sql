-- Rebuild only existing pg_search indexes. Other providers may have removed them.
DO $$
DECLARE
  agent_index regclass;
BEGIN
  SELECT i.indexrelid INTO agent_index
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_am am ON am.oid = c.relam
  WHERE i.indrelid = to_regclass('agents')
    AND c.relname = 'agents_bm25_idx'
    AND am.amname = 'bm25';

  IF agent_index IS NOT NULL THEN
    EXECUTE format('DROP INDEX %s', agent_index);
    EXECUTE $bm25$
      CREATE INDEX agents_bm25_idx ON agents
      USING bm25 (id, name, title, description, slug, tags, system_role, user_id)
      WITH (
        key_field = 'id',
        text_fields = '{
          "name":        {"tokenizer": {"type": "icu", "stemmer": "English", "stopwords_language": "English"}},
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
