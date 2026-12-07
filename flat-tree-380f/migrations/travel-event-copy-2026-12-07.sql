-- Copy reviewed legacy bookings to their matching visits. Original rows remain intact.
-- Only copy an unchanged set of legacy rows into an empty event travel list.
WITH mapping(job_id, event_id, expected_count, expected_updated_at) AS (VALUES
  (11, 418, 3, '2026-10-16 19:25:21'),
  (17, 316, 5, '2026-10-10 17:02:37'),
  (33, 331, 2, '2026-10-10 17:03:38'),
  (35, 414, 4, '2026-11-03 18:40:49'),
  (48, 346, 7, '2026-12-07 17:15:46'),
  (57, 317, 9, '2026-10-02 18:19:02'),
  (66, 335, 3, '2026-12-05 17:39:44'),
  (71, 318, 3, '2026-10-29 00:07:43'),
  (81, 337, 3, '2026-11-17 03:27:05'),
  (116, 350, 1, '2026-10-17 19:13:21'),
  (137, 351, 3, '2026-12-04 18:01:46'),
  (157, 345, 1, '2026-11-03 18:35:06'),
  (158, 375, 13, '2026-10-06 02:25:52'),
  (440, 314, 4, '2026-09-23 20:07:04')
)
INSERT INTO calendar_event_travel_items (event_id, kind, technician, status, details, notes, updated_at)
SELECT m.event_id, t.kind, t.technician, t.status, t.details, t.notes, t.updated_at
FROM mapping m JOIN travel_items t ON t.job_info_id = m.job_id
JOIN calendar_events e ON e.id = m.event_id AND e.job_info_id = m.job_id
WHERE (SELECT count(*) FROM travel_items x WHERE x.job_info_id = m.job_id) = m.expected_count
  AND NOT EXISTS (SELECT 1 FROM travel_items x WHERE x.job_info_id = m.job_id AND x.updated_at IS NOT m.expected_updated_at)
  AND NOT EXISTS (SELECT 1 FROM calendar_event_travel_items x WHERE x.event_id = m.event_id);
