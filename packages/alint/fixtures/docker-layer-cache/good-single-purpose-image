# Elasticsearch with the analysis plugins the full-text search mapping needs.
FROM docker.elastic.co/elasticsearch/elasticsearch:8.15.0
RUN bin/elasticsearch-plugin install --batch analysis-icu analysis-smartcn
COPY elasticsearch.yml /usr/share/elasticsearch/config/elasticsearch.yml
