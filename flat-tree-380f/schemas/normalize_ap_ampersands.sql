-- Normalize AP names in live calibration data and saved locations.
-- Deploy write-time normalization first. Review the remaining aliases returned
-- by the final SELECT before resolving any conflicts by hand.

-- Rename a legacy location in place. Replace a plain-name placeholder only
-- when it has no saved location fields. Leave competing aliases for review.
UPDATE OR REPLACE ap_locations AS legacy
SET access_point = replace(trim(legacy.access_point), '&amp;', '&')
WHERE instr(legacy.access_point, '&amp;') > 0
  AND NOT EXISTS (
    SELECT 1
    FROM ap_locations AS other
    WHERE other.server = legacy.server
      AND other.access_point <> legacy.access_point
      AND replace(trim(other.access_point), '&amp;', '&') = replace(trim(legacy.access_point), '&amp;', '&')
      AND (
        other.access_point <> replace(trim(legacy.access_point), '&amp;', '&')
        OR trim(COALESCE(other.address, '')) <> ''
        OR trim(COALESCE(other.floor, '')) <> ''
        OR trim(COALESCE(other.room, '')) <> ''
        OR trim(COALESCE(other.notes, '')) <> ''
        OR other.latitude IS NOT NULL
        OR other.longitude IS NOT NULL
        OR other.location_accuracy_m IS NOT NULL
        OR trim(COALESCE(other.location_captured_at, '')) <> ''
        OR trim(COALESCE(other.location_source, '')) <> ''
        OR other.location_id IS NOT NULL
      )
  );

UPDATE calibrations
SET access_point = replace(trim(access_point), '&amp;', '&')
WHERE instr(access_point, '&amp;') > 0;

-- Any remaining encoded location needs a same-SID merge decision.
SELECT server, access_point AS saved_name,
       replace(trim(access_point), '&amp;', '&') AS canonical_name
FROM ap_locations
WHERE instr(access_point, '&amp;') > 0
ORDER BY server, canonical_name, saved_name;
