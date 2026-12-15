import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';

let schemaEnsured = false;
let ensureInFlight: Promise<void> | null = null;

export async function ensurePlatformTables(pool: Pool): Promise<void> {
  if (schemaEnsured) return;
  if (ensureInFlight) return ensureInFlight;

  ensureInFlight = (async () => {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_lid_mappings (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          lid_jid TEXT NOT NULL,
          phone_jid TEXT NOT NULL,
          phone_number TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'baileys',
          confidence INTEGER NOT NULL DEFAULT 100,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, lid_jid)
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_lid_map_phone
        ON whatsapp_lid_mappings (user_id, phone_jid)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_contacts (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT,
          primary_jid TEXT NOT NULL,
          lid_jid TEXT,
          phone_jid TEXT,
          phone_number TEXT,
          display_name TEXT,
          verified_name TEXT,
          notify_name TEXT,
          is_group BOOLEAN NOT NULL DEFAULT false,
          resolution_status TEXT NOT NULL DEFAULT 'unresolved_lid',
          status_watch_mode TEXT NOT NULL DEFAULT 'default',
          custom_notes TEXT,
          last_seen_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, primary_jid)
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_updated
        ON whatsapp_contacts (user_id, updated_at DESC)
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_lid
        ON whatsapp_contacts (user_id, lid_jid) WHERE lid_jid IS NOT NULL
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_phone
        ON whatsapp_contacts (user_id, phone_jid) WHERE phone_jid IS NOT NULL
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_status_preferences (
          user_id TEXT PRIMARY KEY,
          enabled BOOLEAN NOT NULL DEFAULT true,
          auto_view_status BOOLEAN NOT NULL DEFAULT true,
          auto_react_status BOOLEAN NOT NULL DEFAULT false,
          status_reaction_emojis JSONB NOT NULL DEFAULT '["❤️","🔥","😍","👏"]'::jsonb,
          status_reaction_mode TEXT NOT NULL DEFAULT 'rotate',
          monitor_mode TEXT NOT NULL DEFAULT 'all',
          auto_download_to_owner BOOLEAN NOT NULL DEFAULT false,
          notify_on_status BOOLEAN NOT NULL DEFAULT false,
          filter_images BOOLEAN NOT NULL DEFAULT true,
          filter_videos BOOLEAN NOT NULL DEFAULT true,
          filter_texts BOOLEAN NOT NULL DEFAULT true,
          watched_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
          excluded_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_status_items (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          status_wa_id TEXT NOT NULL,
          sender_raw_jid TEXT NOT NULL,
          sender_resolved_jid TEXT,
          sender_lid_jid TEXT,
          sender_phone_number TEXT,
          sender_name TEXT,
          media_type TEXT NOT NULL,
          text_content TEXT,
          caption TEXT,
          mimetype TEXT,
          file_length INTEGER,
          media_preview_b64 TEXT,
          raw_message_json JSONB,
          viewed_by_bot BOOLEAN NOT NULL DEFAULT false,
          viewed_at TIMESTAMPTZ,
          reacted_emoji TEXT,
          reacted_at TIMESTAMPTZ,
          downloaded_to_owner BOOLEAN NOT NULL DEFAULT false,
          notified_owner BOOLEAN NOT NULL DEFAULT false,
          posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (session_id, status_wa_id)
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_status_items_user_posted
        ON whatsapp_status_items (user_id, posted_at DESC)
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_status_items_expires
        ON whatsapp_status_items (expires_at ASC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_status_reactions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          status_item_id TEXT,
          status_wa_id TEXT NOT NULL,
          sender_jid TEXT NOT NULL,
          sender_name TEXT,
          emoji TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'auto',
          status_preview TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_status_reactions_user_created
        ON whatsapp_status_reactions (user_id, created_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_view_once_items (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          wa_message_id TEXT NOT NULL,
          chat_jid TEXT NOT NULL,
          sender_jid TEXT NOT NULL,
          sender_name TEXT,
          media_type TEXT NOT NULL,
          caption TEXT,
          mimetype TEXT,
          file_length INTEGER,
          media_data_b64 TEXT,
          forwarded_to_owner BOOLEAN NOT NULL DEFAULT false,
          captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (session_id, wa_message_id)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_view_once_user_captured
        ON whatsapp_view_once_items (user_id, captured_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_deleted_messages (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          wa_message_id TEXT NOT NULL,
          chat_jid TEXT NOT NULL,
          chat_label TEXT,
          sender_jid TEXT NOT NULL,
          sender_name TEXT,
          media_type TEXT NOT NULL DEFAULT 'text',
          text_content TEXT,
          mimetype TEXT,
          file_name TEXT,
          media_data_b64 TEXT,
          deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (session_id, wa_message_id)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_wa_deleted_msgs_user_deleted
        ON whatsapp_deleted_messages (user_id, deleted_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_user_settings (
          user_id TEXT PRIMARY KEY,
          command_prefix TEXT NOT NULL DEFAULT '.',
          bot_mode TEXT NOT NULL DEFAULT 'public',
          menu_style INTEGER NOT NULL DEFAULT 2,
          owner_name TEXT DEFAULT 'khamic inc',
          ai_enabled BOOLEAN NOT NULL DEFAULT true,
          auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
          ai_model TEXT,
          ai_image_model TEXT,
          ai_audio_model TEXT,
          ai_video_model TEXT,
          language TEXT NOT NULL DEFAULT 'auto',
          response_style TEXT NOT NULL DEFAULT 'natural',
          flirt_level TEXT NOT NULL DEFAULT 'off',
          persona_gender TEXT NOT NULL DEFAULT 'neutral',
          persona_age INTEGER,
          persona_vibe TEXT NOT NULL DEFAULT 'warm_human',
          memory_enabled BOOLEAN NOT NULL DEFAULT true,
          group_management_enabled BOOLEAN NOT NULL DEFAULT true,
          welcome_enabled BOOLEAN NOT NULL DEFAULT false,
          welcome_message TEXT,
          goodbye_enabled BOOLEAN NOT NULL DEFAULT false,
          goodbye_message TEXT,
          anti_link_enabled BOOLEAN NOT NULL DEFAULT false,
          anti_spam_enabled BOOLEAN NOT NULL DEFAULT false,
          anti_delete_enabled BOOLEAN NOT NULL DEFAULT true,
          view_once_enabled BOOLEAN NOT NULL DEFAULT true,
          view_once_auto_save BOOLEAN NOT NULL DEFAULT true,
          max_warnings INTEGER NOT NULL DEFAULT 3,
          status_viewer_enabled BOOLEAN NOT NULL DEFAULT true,
          media_tools_enabled BOOLEAN NOT NULL DEFAULT true,
          scheduling_enabled BOOLEAN NOT NULL DEFAULT true,
          utilities_enabled BOOLEAN NOT NULL DEFAULT true,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_scheduled_messages (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          remote_jid TEXT NOT NULL,
          content TEXT NOT NULL,
          send_at TIMESTAMPTZ NOT NULL,
          recurrence TEXT NOT NULL DEFAULT 'none',
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          sent_at TIMESTAMPTZ
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_scheduled_messages_due
        ON bot_scheduled_messages (status, send_at ASC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_group_warnings (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          group_jid TEXT NOT NULL,
          participant_jid TEXT NOT NULL,
          warning_count INTEGER NOT NULL DEFAULT 0,
          last_reason TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, group_jid, participant_jid)
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_failed_messages (
          id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
          user_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          remote_jid TEXT NOT NULL,
          content TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          last_error TEXT,
          error_message TEXT,
          locked_at TIMESTAMPTZ,
          next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_failed_messages_due
        ON bot_failed_messages (status, next_retry_at ASC)
      `);

      // Non-fatal compatibility columns if tables pre-existed
      await pool
        .query(`ALTER TABLE bot_failed_messages ADD COLUMN IF NOT EXISTS last_error TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_failed_messages ADD COLUMN IF NOT EXISTS error_message TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_failed_messages ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_failed_messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS anti_delete_enabled BOOLEAN NOT NULL DEFAULT true`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS view_once_enabled BOOLEAN NOT NULL DEFAULT true`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS view_once_auto_save BOOLEAN NOT NULL DEFAULT true`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_image_model TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_audio_model TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_video_model TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS bot_mode TEXT NOT NULL DEFAULT 'public'`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS menu_style INTEGER NOT NULL DEFAULT 2`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS owner_name TEXT DEFAULT 'khamic inc'`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ALTER COLUMN owner_name SET DEFAULT 'khamic inc'`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS auto_view_status BOOLEAN NOT NULL DEFAULT true`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS auto_react_status BOOLEAN NOT NULL DEFAULT false`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS status_reaction_emojis JSONB NOT NULL DEFAULT '["❤️","🔥","😍","👏"]'::jsonb`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS status_reaction_mode TEXT NOT NULL DEFAULT 'rotate'`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS viewed_by_bot BOOLEAN NOT NULL DEFAULT false`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS reacted_emoji TEXT`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_selection_mode TEXT NOT NULL DEFAULT 'auto'`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_task_models JSONB NOT NULL DEFAULT '{}'::jsonb`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS ai_last_switch JSONB`)
        .catch(() => {});

      await pool.query(`
        CREATE TABLE IF NOT EXISTS openrouter_model_registry (
          model_id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          provider_slug TEXT NOT NULL,
          description TEXT,
          input_modalities JSONB NOT NULL DEFAULT '[]'::jsonb,
          output_modalities JSONB NOT NULL DEFAULT '[]'::jsonb,
          supported_parameters JSONB NOT NULL DEFAULT '[]'::jsonb,
          context_length INTEGER NOT NULL DEFAULT 0,
          pricing_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          is_free_variant BOOLEAN NOT NULL DEFAULT false,
          is_zero_priced BOOLEAN NOT NULL DEFAULT false,
          free_verified BOOLEAN NOT NULL DEFAULT false,
          free_verification_note TEXT,
          in_standard_endpoint BOOLEAN NOT NULL DEFAULT false,
          in_all_modalities_endpoint BOOLEAN NOT NULL DEFAULT false,
          is_initial_candidate BOOLEAN NOT NULL DEFAULT false,
          api_contract TEXT NOT NULL DEFAULT 'chat',
          task_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
          status TEXT NOT NULL DEFAULT 'AVAILABLE',
          admin_enabled BOOLEAN NOT NULL DEFAULT true,
          preferred_rank INTEGER,
          fallback_priority INTEGER NOT NULL DEFAULT 100,
          first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          removed_at TIMESTAMPTZ,
          last_tested_at TIMESTAMPTZ,
          last_success_at TIMESTAMPTZ,
          last_latency_ms INTEGER,
          last_http_status INTEGER,
          last_failure_reason TEXT,
          test_category TEXT,
          success_count INTEGER NOT NULL DEFAULT 0,
          fail_count INTEGER NOT NULL DEFAULT 0,
          consecutive_failures INTEGER NOT NULL DEFAULT 0,
          cooldown_until TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_openrouter_registry_status_free
        ON openrouter_model_registry (status, free_verified, admin_enabled)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_model_test_history (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          model_id TEXT NOT NULL,
          test_category TEXT NOT NULL,
          endpoint_used TEXT NOT NULL,
          status TEXT NOT NULL,
          ok BOOLEAN NOT NULL DEFAULT false,
          http_status INTEGER,
          latency_ms INTEGER,
          pricing_snapshot JSONB,
          response_preview TEXT,
          error_reason TEXT,
          triggered_by TEXT NOT NULL DEFAULT 'scheduler',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_model_test_history_created
        ON ai_model_test_history (created_at DESC)
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_model_test_history_model
        ON ai_model_test_history (model_id, created_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_catalog_audit_log (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_type TEXT NOT NULL,
          model_id TEXT NOT NULL,
          summary TEXT NOT NULL,
          details JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_catalog_audit_log_created
        ON ai_catalog_audit_log (created_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS openrouter_api_keys (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          label TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          masked_key TEXT NOT NULL,
          encrypted_api_key TEXT NOT NULL,
          enabled BOOLEAN NOT NULL DEFAULT true,
          priority INTEGER NOT NULL DEFAULT 10,
          status TEXT NOT NULL DEFAULT 'UNTESTED',
          is_free_tier BOOLEAN NOT NULL DEFAULT true,
          daily_used INTEGER,
          daily_limit INTEGER,
          daily_remaining INTEGER,
          usage_total DOUBLE PRECISION,
          usage_daily DOUBLE PRECISION,
          limit_amount DOUBLE PRECISION,
          limit_remaining DOUBLE PRECISION,
          last_http_status INTEGER,
          last_error TEXT,
          last_checked_at TIMESTAMPTZ,
          last_used_at TIMESTAMPTZ,
          cooldown_until TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_openrouter_api_keys_active
        ON openrouter_api_keys (enabled, status, priority, daily_remaining)
      `);

      // Extend ai_usage idempotently for real per-feature, per-model, per-user cost & token analytics
      await pool.query(`ALTER TABLE ai_usage ALTER COLUMN user_id DROP NOT NULL`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS feature TEXT NOT NULL DEFAULT 'chat'`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS is_free BOOLEAN NOT NULL DEFAULT true`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS key_hash TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS key_label TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ok'`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS latency_ms INTEGER NOT NULL DEFAULT 0`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS error_reason TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS cached BOOLEAN NOT NULL DEFAULT false`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage (created_at DESC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created ON ai_usage (user_id, created_at DESC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_usage_feature_created ON ai_usage (feature, created_at DESC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_usage_model_created ON ai_usage (model_id, created_at DESC)`).catch(() => {});

      // Knowledge docs & chunks deduplication + hash-based change detection + optional vector cache
      await pool.query(`ALTER TABLE bot_knowledge_docs ADD COLUMN IF NOT EXISTS content_hash TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE bot_knowledge_docs ADD COLUMN IF NOT EXISTS last_indexed_at TIMESTAMPTZ`).catch(() => {});
      await pool.query(`ALTER TABLE bot_knowledge_chunks ADD COLUMN IF NOT EXISTS content_hash TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE bot_knowledge_chunks ADD COLUMN IF NOT EXISTS embedding_json JSONB`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_bot_knowledge_chunks_doc ON bot_knowledge_chunks (doc_id, chunk_index ASC)`).catch(() => {});

      // Safe TTL response cache (translations, static FAQ doc lookups, idempotent summaries)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_response_cache (
          cache_key TEXT PRIMARY KEY,
          scope TEXT NOT NULL,
          user_id TEXT,
          model_id TEXT,
          prompt_hash TEXT NOT NULL,
          context_hash TEXT,
          response_text TEXT NOT NULL,
          tokens_saved INTEGER NOT NULL DEFAULT 0,
          hit_count INTEGER NOT NULL DEFAULT 0,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_response_cache_expires
        ON ai_response_cache (expires_at ASC)
      `);

      // Budget & credit-protection spending alerts
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_budget_alerts (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          alert_type TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'warning',
          feature TEXT,
          user_id TEXT,
          model_id TEXT,
          message TEXT NOT NULL,
          details JSONB NOT NULL DEFAULT '{}'::jsonb,
          acknowledged BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_ai_budget_alerts_created
        ON ai_budget_alerts (created_at DESC)
      `);

      // Worker Intelligence Center: integration history & diagnostics audit log (never stores secrets)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS worker_integration_history (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_type TEXT NOT NULL,
          worker_url TEXT,
          overall_status TEXT NOT NULL DEFAULT 'unknown',
          summary TEXT NOT NULL,
          health_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
          route_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
          details JSONB NOT NULL DEFAULT '{}'::jsonb,
          worker_version TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_worker_intel_history_created
        ON worker_integration_history (created_at DESC)
      `);

      // Worker AI Engineering reports & reviewable patch proposals
      await pool.query(`
        CREATE TABLE IF NOT EXISTS worker_ai_reports (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          issue_key TEXT NOT NULL,
          title TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'medium',
          status TEXT NOT NULL DEFAULT 'open',
          source TEXT NOT NULL DEFAULT 'deterministic',
          root_cause TEXT NOT NULL,
          affected_files JSONB NOT NULL DEFAULT '[]'::jsonb,
          recommended_fix TEXT NOT NULL,
          patch_diff TEXT,
          patch_target_file TEXT,
          patch_search TEXT,
          patch_replace TEXT,
          test_results JSONB NOT NULL DEFAULT '{}'::jsonb,
          remaining_issues JSONB NOT NULL DEFAULT '[]'::jsonb,
          model_used TEXT,
          approved_by TEXT,
          applied_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_worker_ai_reports_status_created
        ON worker_ai_reports (status, created_at DESC)
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_worker_ai_reports_issue_key
        ON worker_ai_reports (issue_key, created_at DESC)
      `);

      // AI Long-Term Memory PDFs consolidated when worker is idle
      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_memory_pdfs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          remote_jid TEXT NOT NULL,
          contact_name TEXT,
          title TEXT NOT NULL,
          content_text TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          pdf_b64 TEXT NOT NULL,
          facts_count INTEGER NOT NULL DEFAULT 0,
          byte_size INTEGER NOT NULL DEFAULT 0,
          last_consolidated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, remote_jid)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_memory_pdfs_user_updated
        ON bot_memory_pdfs (user_id, last_consolidated_at DESC)
      `);

      schemaEnsured = true;
    } catch (err) {
      logger.error({ err }, 'Failed ensuring platform schema tables in Neon');
      throw err;
    } finally {
      ensureInFlight = null;
    }
  })();

  return ensureInFlight;
}
