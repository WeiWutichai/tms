-- ตัวจำกัดอัตรา: นาฬิกาที่ควบคุมได้ใน test (fix/rate-limit-failopen-under-load — test โหลดสูงล้มเพราะ token เติมตามเวลาจริงระหว่างยิง)
-- เพิ่มพารามิเตอร์ p_now_ms (ค่าเริ่ม NULL = นาฬิกาของฐาน clock_timestamp() เหมือนเดิม — production ไม่ส่งค่านี้เลย)
-- แอปส่งค่าเฉพาะเมื่อ test หยุดเวลาของตัวจำกัด (RateLimitService.freezeAt — ใช้ไม่ได้ใน production) · ตรรกะ GCRA / sliding window เดิมทุกบรรทัด
-- เรียกแบบ 5 พารามิเตอร์ (โค้ดรุ่นก่อนระหว่าง deploy) ยังได้ฟังก์ชันนี้ผ่านค่าเริ่ม
DROP FUNCTION IF EXISTS tms_rate_limit_take(TEXT[], TEXT[], DOUBLE PRECISION[], INT[], INT[]);

CREATE FUNCTION tms_rate_limit_take(
  p_keys TEXT[], p_kinds TEXT[], p_period_ms DOUBLE PRECISION[], p_limit INT[], p_cost INT[],
  p_now_ms DOUBLE PRECISION DEFAULT NULL
) RETURNS TABLE (idx INT, allowed BOOLEAN, remaining INT, retry_ms BIGINT, reset_ms BIGINT, at_ms DOUBLE PRECISION)
LANGUAGE plpgsql SET lock_timeout = '200ms' AS $$
DECLARE
  n INT := coalesce(array_length(p_keys, 1), 0);
  now_ms DOUBLE PRECISION := coalesce(p_now_ms, floor(extract(epoch FROM clock_timestamp()) * 1000000) / 1000);
  i INT;
  r RECORD;
  per DOUBLE PRECISION; lim INT; cost INT;
  base DOUBLE PRECISION; nt DOUBLE PRECISION;
  live DOUBLE PRECISION[];
  c INT;
  ok BOOLEAN[] := '{}'; rem INT[] := '{}'; retry BIGINT[] := '{}'; rst BIGINT[] := '{}';
  new_tat DOUBLE PRECISION[] := '{}'; new_hits TEXT[] := '{}'; new_exp DOUBLE PRECISION[] := '{}';
  all_ok BOOLEAN := true;
BEGIN
  IF n = 0 THEN RETURN; END IF;
  INSERT INTO rate_limit_bucket ("key") SELECT k FROM unnest(p_keys) AS k ORDER BY k ON CONFLICT DO NOTHING;
  PERFORM 1 FROM rate_limit_bucket WHERE "key" = ANY (p_keys) ORDER BY "key" FOR UPDATE;
  FOR i IN 1..n LOOP
    per := p_period_ms[i]; lim := p_limit[i]; cost := p_cost[i];
    SELECT b.tat, b.hits INTO r FROM rate_limit_bucket b WHERE b."key" = p_keys[i];
    IF p_kinds[i] = 'g' THEN
      base := greatest(coalesce(r.tat, now_ms), now_ms);
      nt := base + cost * per;
      IF nt - now_ms <= lim * per + 0.001 THEN
        ok := ok || true;
        rem := rem || greatest(floor((lim * per - (nt - now_ms)) / per + 0.000001), 0)::INT;
        retry := retry || 0::BIGINT;
        rst := rst || ceil(nt - now_ms)::BIGINT;
      ELSE
        ok := ok || false; all_ok := false;
        rem := rem || greatest(floor((lim * per - (base - now_ms)) / per + 0.000001), 0)::INT;
        retry := retry || ceil(nt - now_ms - lim * per)::BIGINT;
        rst := rst || ceil(base - now_ms)::BIGINT;
      END IF;
      new_tat := new_tat || nt;
      new_hits := new_hits || NULL::TEXT;
      new_exp := new_exp || nt;
    ELSE
      SELECT coalesce(array_agg(t ORDER BY t), '{}') INTO live
        FROM unnest(coalesce(r.hits, '{}')) AS t WHERE t > now_ms - per;
      c := coalesce(array_length(live, 1), 0);
      IF c + cost <= lim THEN
        ok := ok || true;
        rem := rem || (lim - c - cost);
        retry := retry || 0::BIGINT;
        rst := rst || ceil(per)::BIGINT;
        FOR j IN 1..cost LOOP live := live || now_ms; END LOOP;
      ELSE
        ok := ok || false; all_ok := false;
        rem := rem || greatest(lim - c, 0);
        retry := retry || CASE WHEN cost > lim THEN ceil(per)::BIGINT
                               ELSE greatest(ceil(live[c + cost - lim] + per - now_ms), 1)::BIGINT END;
        rst := rst || CASE WHEN c = 0 THEN 0::BIGINT ELSE ceil(live[c] + per - now_ms)::BIGINT END;
      END IF;
      new_tat := new_tat || NULL::DOUBLE PRECISION;
      new_hits := new_hits || array_to_string(live, ',');
      new_exp := new_exp || coalesce(live[coalesce(array_length(live, 1), 0)] + per, now_ms);
    END IF;
  END LOOP;
  IF all_ok THEN
    FOR i IN 1..n LOOP
      UPDATE rate_limit_bucket
         SET tat = new_tat[i],
             hits = CASE WHEN p_kinds[i] = 'g' THEN NULL
                         ELSE string_to_array(nullif(new_hits[i], ''), ',')::DOUBLE PRECISION[] END,
             expires_at = to_timestamp(new_exp[i] / 1000)
       WHERE "key" = p_keys[i];
    END LOOP;
  END IF;
  FOR i IN 1..n LOOP
    idx := i - 1; allowed := all_ok AND ok[i]; remaining := rem[i]; retry_ms := retry[i]; reset_ms := rst[i];
    at_ms := now_ms;
    -- bucket ที่ผ่านแต่ตัวอื่นไม่ผ่าน = ไม่ถูกตัด → คงค่าก่อนตัด (remaining + cost)
    IF NOT all_ok AND ok[i] THEN remaining := rem[i] + p_cost[i]; END IF;
    RETURN NEXT;
  END LOOP;
END $$;

-- สิทธิ์เหมือน 0098: แอป (tms_app) เรียกไม่ได้ · ใช้ได้เฉพาะ role platform (pool แยกของตัวจำกัด)
REVOKE EXECUTE ON FUNCTION tms_rate_limit_take(TEXT[], TEXT[], DOUBLE PRECISION[], INT[], INT[], DOUBLE PRECISION) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION tms_rate_limit_take(TEXT[], TEXT[], DOUBLE PRECISION[], INT[], INT[], DOUBLE PRECISION) TO tms_platform';
  END IF;
END $$;
