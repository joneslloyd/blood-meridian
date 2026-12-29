SELECT COUNT(*) as cnt FROM metrics
SELECT MIN(timestamp) as oldest FROM metrics
SELECT * FROM metrics ORDER BY timestamp DESC, id DESC LIMIT 100000
SELECT * FROM metrics WHERE timestamp >= 1798530850000 AND timestamp < 1798530870000 AND model = 'claude-sonnet-5-5' ORDER BY timestamp DESC, id DESC LIMIT 50
SELECT * FROM metrics WHERE sdk_session_id = 'sdk-1' AND error IS NULL AND (request_source IS NULL OR request_source != 'cache-keepalive') ORDER BY timestamp DESC, id DESC LIMIT 1
SELECT * FROM diagnostic_logs ORDER BY timestamp DESC, id DESC LIMIT 100
SELECT * FROM diagnostic_logs WHERE timestamp >= 0 AND category = 'lineage' ORDER BY timestamp DESC, id DESC LIMIT 100
SELECT * FROM metrics ORDER BY id
SELECT request_id FROM metrics WHERE timestamp BETWEEN 1798530829644 AND 1798530840000
PRAGMA table_info(metrics)
PRAGMA table_info(diagnostic_logs)
