CREATE VIEW IF NOT EXISTS v_generation_feed AS
SELECT g.id, g.group_id, g.user_prompt, g.prompt_used, g.variant_label, g.provider, g.model,
       g.size, g.is_preferred, g.asset_id, g.hidden, g.created_at,
       a.file_state, a.mime, a.bytes, a.width, a.height, a.thumb_file
FROM generations g LEFT JOIN assets a ON a.id = g.asset_id;

CREATE VIEW IF NOT EXISTS v_project_stats AS
SELECT p.id,
       (SELECT count(*) FROM snapshots s WHERE s.project_id = p.id AND s.kind <> 'autosave') AS snapshots,
       (SELECT count(*) FROM generations g WHERE g.project_id = p.id AND g.hidden = 0) AS generations
FROM projects p;
