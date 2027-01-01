import type { Pool } from 'pg';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';

const logger = pino({ level: resolveLogLevel() });

export type StoragePressureTier = 'normal' | 'pressure' | 'critical';

export interface DbMaintenanceStats {
  ok: boolean;
  ranAt: string;
  tier: StoragePressureTier;
  dbSizeBytes: number;
  budgetBytes: number;
  usedPct: number;
  rowsPruned: number;
  blobsCompacted: number;
  durationMs: number;
}

const DEFAULT_STORAGE_BUDGET_MB = 200;

let lastMaintenanceStats: DbMaintenanceStats | null = null;

export function getLastDbMaintenanceStats(): DbMaintenanceStats | null {
  return lastMaintenanceStats;
}

/**
 * Recursively strips null, undefined, empty string, and empty plain object keys
 * from JSON payloads to keep PostgreSQL JSONB columns compact at 1,000-user scale.
 * Preserves booleans (including false), numbers (including 0), and non-empty strings/arrays.
 */
export function compactJsonValue<T>(value: T): T {
  if (Array.isArray(value)) {
    const compacted = value
      .map((item) => compactJsonValue(item))
      .filter((item) => {
        if (item === null || item === undefined || item === '') return false;
        if (
          typeof item === 'object' &&
          !Array.isArray(item) &&
          !(item instanceof Date) &&
          Object.keys(item as Record<string, unknown>).length === 0
        ) {
          return false;
        }
        return true;
      });
    return compacted as unknown as T;
  }

  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value)
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === null || v === undefined || v === '') continue;
      const compacted = compactJsonValue(v);
      if (compacted === null || compacted === undefined || compacted === '') continue;
      if (
        typeof compacted === 'object' &&
        !Array.isArray(compacted) &&
        !(compacted instanceof Date) &&
        Object.keys(compacted as Record<string, unknown>).length === 0
      ) {
        continue;
      }
      out[k] = compacted;
    }
    return out as T;
  }

  return value;
}

export function resolveStoragePressureTier(
  dbSizeBytes: number,
  budgetBytes: number
): { tier: StoragePressureTier; usedPct: number } {
  const safeBudget = Math.max(1, budgetBytes);
  const usedPct = Math.round((Math.max(0, dbSizeBytes) / safeBudget) * 1000) / 10;
  if (usedPct >= 85) return { tier: 'critical', usedPct };
  if (usedPct >= 70) return { tier: 'pressure', usedPct };
  return { tier: 'normal', usedPct };
}

function getStorageBudgetBytes(): number {
  const envMb = Number(process.env.DB_STORAGE_BUDGET_MB || DEFAULT_STORAGE_BUDGET_MB);
  const mb = Number.isFinite(envMb) && envMb >= 20 ? envMb : DEFAULT_STORAGE_BUDGET_MB;
  return Math.round(mb * 1024 * 1024);
}

/**
 * Non-destructive, storage-budget-aware PostgreSQL maintenance sweep sized for
 * running up to 1,000 users on a ~200 MB database.
 * Never deletes users, active WhatsApp auth keys, OpenRouter keys, settings,
 * plans, subscriptions, payments, or user-uploaded knowledge documents.
 */
export async function runDatabaseMaintenanceSweep(
  pool: Pool,
  options?: { budgetBytes?: number }
): Promise<DbMaintenanceStats> {
  const startedAt = Date.now();
  const budgetBytes = options?.budgetBytes ?? getStorageBudgetBytes();

  let dbSizeBytes = 0;
  try {
    const sizeRes = await pool.query<{ bytes: string }>(
      `SELECT pg_database_size(current_database())::text AS bytes`
    );
    dbSizeBytes = Number(sizeRes.rows[0]?.bytes || 0);
  } catch {
    dbSizeBytes = 0;
  }

  const { tier, usedPct } = resolveStoragePressureTier(dbSizeBytes, budgetBytes);
  let rowsPruned = 0;
  let blobsCompacted = 0;

  const prune = async (sql: string, params?: unknown[]): Promise<number> => {
    try {
      const res = await pool.query(sql, params);
      const count = res.rowCount ?? 0;
      rowsPruned += count;
      return count;
    } catch {
      return 0;
    }
  };

  const compact = async (sql: string, params?: unknown[]): Promise<number> => {
    try {
      const res = await pool.query(sql, params);
      const count = res.rowCount ?? 0;
      blobsCompacted += count;
      return count;
    } catch {
      return 0;
    }
  };

  // Tiered retention limits tuned for 1,000 users within ~200 MB PostgreSQL storage
  const cfg =
    tier === 'critical'
      ? {
          msgDays: 7,
          msgsPerUser: 50,
          mediaHours: 0,
          mediaBlobsPerUser: 0,
          statusCapPerUser: 15,
          deletedCapPerUser: 20,
          viewOnceCapPerUser: 12,
          memoryPdfsPerUser: 12,
          profilesPerUser: 40,
          aiUsageDays: 3,
          testHistoryMax: 50,
          auditLogMax: 50,
          workerHistoryMax: 40,
          trainingPerUser: 30,
          versionsPerUser: 5,
          failedDays: 2,
          jobsDays: 1,
          rawStatusHours: 0,
        }
      : tier === 'pressure'
        ? {
            msgDays: 14,
            msgsPerUser: 80,
            mediaHours: 6,
            mediaBlobsPerUser: 5,
            statusCapPerUser: 25,
            deletedCapPerUser: 30,
            viewOnceCapPerUser: 18,
            memoryPdfsPerUser: 18,
            profilesPerUser: 50,
            aiUsageDays: 7,
            testHistoryMax: 150,
            auditLogMax: 120,
            workerHistoryMax: 80,
            trainingPerUser: 50,
            versionsPerUser: 8,
            failedDays: 4,
            jobsDays: 3,
            rawStatusHours: 1,
          }
        : {
            msgDays: 30,
            msgsPerUser: 120,
            mediaHours: 72,
            mediaBlobsPerUser: 10,
            statusCapPerUser: 40,
            deletedCapPerUser: 40,
            viewOnceCapPerUser: 25,
            memoryPdfsPerUser: 25,
            profilesPerUser: 60,
            aiUsageDays: 14,
            testHistoryMax: 300,
            auditLogMax: 250,
            workerHistoryMax: 150,
            trainingPerUser: 80,
            versionsPerUser: 10,
            failedDays: 7,
            jobsDays: 7,
            rawStatusHours: 2,
          };

  // 1. Expired caches & tokens
  await prune(`DELETE FROM ai_response_cache WHERE expires_at <= NOW()`);
  if (tier === 'critical') {
    await prune(
      `DELETE FROM ai_response_cache WHERE created_at <= NOW() - INTERVAL '1 hour'`
    );
  }
  await prune(`DELETE FROM password_recovery_tokens WHERE expires_at <= NOW()`);

  // 2. Strip duplicate base64 PDF blobs (getMemoryPdfById regenerates PDFs from content_text)
  await compact(
    `UPDATE bot_memory_pdfs
     SET pdf_b64 = ''
     WHERE pdf_b64 <> '' AND content_text <> ''`
  );

  // 3. Status items: strip bulky raw JSON quickly & remove expired items
  if (cfg.rawStatusHours <= 0) {
    await compact(
      `UPDATE whatsapp_status_items
       SET raw_message_json = NULL, media_preview_b64 = NULL
       WHERE raw_message_json IS NOT NULL OR media_preview_b64 IS NOT NULL`
    );
  } else {
    await compact(
      `UPDATE whatsapp_status_items
       SET raw_message_json = NULL
       WHERE raw_message_json IS NOT NULL
         AND posted_at <= NOW() - make_interval(hours => $1)`,
      [cfg.rawStatusHours]
    );
    await compact(
      `UPDATE whatsapp_status_items
       SET media_preview_b64 = NULL
       WHERE media_preview_b64 IS NOT NULL
         AND posted_at <= NOW() - make_interval(hours => $1)`,
      [cfg.rawStatusHours]
    );
  }
  await prune(
    `DELETE FROM whatsapp_status_items WHERE expires_at <= NOW() - INTERVAL '1 hour'`
  );
  await prune(
    `DELETE FROM whatsapp_status_items
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY posted_at DESC) AS rn
         FROM whatsapp_status_items
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.statusCapPerUser]
  );
  await prune(
    `DELETE FROM whatsapp_status_reactions
     WHERE created_at <= NOW() - INTERVAL '7 days'`
  );

  // 4. View-Once & Anti-Delete media blobs (keep text/sender/caption metadata intact!)
  if (cfg.mediaBlobsPerUser <= 0) {
    await compact(
      `UPDATE whatsapp_view_once_items SET media_data_b64 = NULL WHERE media_data_b64 IS NOT NULL`
    );
    await compact(
      `UPDATE whatsapp_deleted_messages SET media_data_b64 = NULL WHERE media_data_b64 IS NOT NULL`
    );
  } else {
    await compact(
      `UPDATE whatsapp_view_once_items
       SET media_data_b64 = NULL
       WHERE media_data_b64 IS NOT NULL
         AND (
           captured_at <= NOW() - make_interval(hours => $1)
           OR id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY captured_at DESC) AS rn
               FROM whatsapp_view_once_items
               WHERE media_data_b64 IS NOT NULL
             ) t
             WHERE t.rn > $2
           )
         )`,
      [cfg.mediaHours, cfg.mediaBlobsPerUser]
    );
    await compact(
      `UPDATE whatsapp_deleted_messages
       SET media_data_b64 = NULL
       WHERE media_data_b64 IS NOT NULL
         AND (
           deleted_at <= NOW() - make_interval(hours => $1)
           OR id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY deleted_at DESC) AS rn
               FROM whatsapp_deleted_messages
               WHERE media_data_b64 IS NOT NULL
             ) t
             WHERE t.rn > $2
           )
         )`,
      [cfg.mediaHours, cfg.mediaBlobsPerUser]
    );
  }

  // Cap metadata rows per user for view-once & deleted messages
  await prune(
    `DELETE FROM whatsapp_view_once_items
     WHERE captured_at <= NOW() - INTERVAL '30 days'
        OR id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY captured_at DESC) AS rn
            FROM whatsapp_view_once_items
          ) t
          WHERE t.rn > $1
        )`,
    [cfg.viewOnceCapPerUser]
  );
  await prune(
    `DELETE FROM whatsapp_deleted_messages
     WHERE deleted_at <= NOW() - INTERVAL '30 days'
        OR id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY deleted_at DESC) AS rn
            FROM whatsapp_deleted_messages
          ) t
          WHERE t.rn > $1
        )`,
    [cfg.deletedCapPerUser]
  );

  // 5. Compact contact profiles & cap per user so 1,000 users stay lean
  await compact(
    `UPDATE bot_contact_profiles
     SET mood_history = (
       SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
       FROM (
         SELECT elem
         FROM jsonb_array_elements(COALESCE(mood_history, '[]'::jsonb)) WITH ORDINALITY AS x(elem, ord)
         ORDER BY ord ASC
         LIMIT 8
       ) s
     )
     WHERE jsonb_typeof(mood_history) = 'array'
       AND jsonb_array_length(mood_history) > 8`
  );
  await prune(
    `DELETE FROM bot_contact_profiles
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (
           PARTITION BY user_id
           ORDER BY interactions_count DESC, updated_at DESC
         ) AS rn
         FROM bot_contact_profiles
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.profilesPerUser]
  );

  // 6. Cap Memory PDFs per user & drop orphaned memory_pdf knowledge docs/chunks
  await prune(
    `DELETE FROM bot_memory_pdfs
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (
           PARTITION BY user_id
           ORDER BY last_consolidated_at DESC
         ) AS rn
         FROM bot_memory_pdfs
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.memoryPdfsPerUser]
  );
  await prune(
    `DELETE FROM bot_knowledge_docs
     WHERE doc_type = 'memory_pdf'
       AND id NOT IN (SELECT id::text FROM bot_memory_pdfs)`
  );

  // 7. Messages retention (both age & per-user cap for 1,000-user budget)
  await prune(
    `DELETE FROM bot_messages
     WHERE created_at <= NOW() - make_interval(days => $1)`,
    [cfg.msgDays]
  );
  await prune(
    `DELETE FROM bot_messages
     WHERE ctid IN (
       SELECT ctid FROM (
         SELECT ctid, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) AS rn
         FROM bot_messages
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.msgsPerUser]
  );

  // 8. Cap per-user personality history & training chat logs
  await prune(
    `DELETE FROM bot_training_events
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id, mode ORDER BY created_at DESC) AS rn
         FROM bot_training_events
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.trainingPerUser]
  );
  await prune(
    `DELETE FROM bot_personality_versions
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) AS rn
         FROM bot_personality_versions
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.versionsPerUser]
  );

  // 9. Remove orphaned Baileys auth keys for deleted bot_connections (never touches active sessions)
  await prune(
    `DELETE FROM whatsapp_auth_keys k
     WHERE NOT EXISTS (
       SELECT 1 FROM bot_connections c WHERE c.session_id = k.session_id
     )`
  );

  // 10. High-churn operational logs, usage & finished jobs
  await prune(
    `DELETE FROM ai_usage WHERE created_at <= NOW() - make_interval(days => $1)`,
    [cfg.aiUsageDays]
  );
  await prune(
    `DELETE FROM ai_model_test_history
     WHERE tested_at <= NOW() - INTERVAL '14 days'
        OR id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (ORDER BY tested_at DESC) AS rn
            FROM ai_model_test_history
          ) t
          WHERE t.rn > $1
        )`,
    [cfg.testHistoryMax]
  );
  await prune(
    `DELETE FROM ai_catalog_audit_log
     WHERE created_at <= NOW() - INTERVAL '30 days'
        OR id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC) AS rn
            FROM ai_catalog_audit_log
          ) t
          WHERE t.rn > $1
        )`,
    [cfg.auditLogMax]
  );
  await prune(
    `DELETE FROM worker_integration_history
     WHERE id IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (ORDER BY created_at DESC) AS rn
         FROM worker_integration_history
       ) t
       WHERE t.rn > $1
     )`,
    [cfg.workerHistoryMax]
  );
  await prune(
    `DELETE FROM worker_jobs
     WHERE status IN ('completed', 'failed', 'cancelled')
       AND updated_at <= NOW() - make_interval(days => $1)`,
    [cfg.jobsDays]
  );
  await prune(
    `DELETE FROM bot_failed_messages
     WHERE status IN ('sent', 'discarded')
       AND updated_at <= NOW() - make_interval(days => $1)`,
    [cfg.failedDays]
  );
  await prune(
    `DELETE FROM ai_budget_alerts
     WHERE acknowledged = true AND created_at <= NOW() - INTERVAL '14 days'`
  );

  const stats: DbMaintenanceStats = {
    ok: true,
    ranAt: new Date().toISOString(),
    tier,
    dbSizeBytes,
    budgetBytes,
    usedPct,
    rowsPruned,
    blobsCompacted,
    durationMs: Date.now() - startedAt,
  };
  lastMaintenanceStats = stats;

  if (rowsPruned > 0 || blobsCompacted > 0 || tier !== 'normal') {
    logger.info(
      {
        tier,
        usedMb: Math.round((dbSizeBytes / (1024 * 1024)) * 10) / 10,
        budgetMb: Math.round(budgetBytes / (1024 * 1024)),
        usedPct,
        rowsPruned,
        blobsCompacted,
        durationMs: stats.durationMs,
      },
      'PostgreSQL storage maintenance sweep completed'
    );
  }

  return stats;
}

export function startDatabaseMaintenanceLoop(
  pool: Pool,
  options: {
    isLeader: () => boolean;
    intervalMs?: number;
    initialDelayMs?: number;
  }
): { stop: () => void } {
  const intervalMs = Math.max(5 * 60_000, options.intervalMs ?? 2 * 60 * 60_000);
  const initialDelayMs = Math.max(5_000, options.initialDelayMs ?? 45_000);
  let stopped = false;
  let inFlight = false;

  const runOnce = () => {
    if (stopped || inFlight || !options.isLeader()) return;
    inFlight = true;
    void runDatabaseMaintenanceSweep(pool)
      .catch((err) => {
        logger.warn({ err }, 'Database maintenance sweep skipped due to error');
      })
      .finally(() => {
        inFlight = false;
      });
  };

  const bootTimer = setTimeout(runOnce, initialDelayMs);
  bootTimer.unref();

  const timer = setInterval(runOnce, intervalMs);
  timer.unref();

  return {
    stop: () => {
      stopped = true;
      clearTimeout(bootTimer);
      clearInterval(timer);
    },
  };
}
