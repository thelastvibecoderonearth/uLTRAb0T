import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';

let schemaEnsured = false;
let ensureInFlight: Promise<void> | null = null;

export async function ensurePlatformTables(pool: Pool): Promise<void> {
  if (schemaEnsured) return;
  if (ensureInFlight) return ensureInFlight;

  ensureInFlight = (async () => {
    try {
      // Enable gen_random_uuid() when supported (built-in on PostgreSQL 13+)
      await pool.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`).catch(() => {});

      // Core application tables (idempotent bootstrap for fresh Neon/Railway PostgreSQL databases; preserves all existing rows)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT,
          full_name TEXT,
          email TEXT UNIQUE,
          phone TEXT UNIQUE,
          password_hash TEXT,
          role TEXT NOT NULL DEFAULT 'user',
          status TEXT NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_connections (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL UNIQUE,
          phone_number TEXT,
          connection_method TEXT NOT NULL DEFAULT 'pairing_code',
          status TEXT NOT NULL DEFAULT 'disconnected',
          pairing_code TEXT,
          pairing_code_expires_at TIMESTAMPTZ,
          qr_code TEXT,
          qr_expires_at TIMESTAMPTZ,
          encrypted_creds TEXT,
          last_error TEXT,
          first_connected_at TIMESTAMPTZ,
          last_connected_at TIMESTAMPTZ,
          last_activity_at TIMESTAMPTZ,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool
        .query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS first_connected_at TIMESTAMPTZ`)
        .catch(() => {});
      await pool
        .query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb`)
        .catch(() => {});

      await pool.query(`
        CREATE TABLE IF NOT EXISTS whatsapp_auth_keys (
          session_id TEXT NOT NULL,
          key_type TEXT NOT NULL,
          key_id TEXT NOT NULL,
          encrypted_value TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (session_id, key_type, key_id)
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_providers (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name TEXT NOT NULL UNIQUE,
          provider_type TEXT NOT NULL DEFAULT 'openrouter',
          base_url TEXT NOT NULL DEFAULT 'https://openrouter.ai/api/v1',
          encrypted_api_key TEXT,
          default_model TEXT,
          priority INTEGER NOT NULL DEFAULT 10,
          enabled BOOLEAN NOT NULL DEFAULT true,
          last_status TEXT NOT NULL DEFAULT 'configured',
          last_error TEXT,
          last_checked_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_models (
          id TEXT PRIMARY KEY,
          provider_id UUID REFERENCES ai_providers(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          context_length INTEGER NOT NULL DEFAULT 128000,
          prompt_price_per_million NUMERIC(12, 6) NOT NULL DEFAULT 0,
          completion_price_per_million NUMERIC(12, 6) NOT NULL DEFAULT 0,
          enabled BOOLEAN NOT NULL DEFAULT true,
          is_default BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_personalities (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          bot_name TEXT NOT NULL DEFAULT 'Ultimate Bot',
          persona_preset TEXT NOT NULL DEFAULT 'smart_assistant',
          system_prompt TEXT NOT NULL DEFAULT 'You are a smart, warm WhatsApp AI assistant.',
          tone TEXT NOT NULL DEFAULT 'friendly',
          language TEXT NOT NULL DEFAULT 'auto',
          response_length TEXT NOT NULL DEFAULT 'balanced',
          welcome_message TEXT NOT NULL DEFAULT '',
          signature TEXT NOT NULL DEFAULT '',
          command_prefix TEXT NOT NULL DEFAULT '.',
          enable_web_search BOOLEAN NOT NULL DEFAULT true,
          enable_url_download BOOLEAN NOT NULL DEFAULT true,
          enable_group_replies BOOLEAN NOT NULL DEFAULT false,
          auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
          emergency_stop BOOLEAN NOT NULL DEFAULT false,
          max_history_messages INTEGER NOT NULL DEFAULT 10,
          model_id TEXT,
          personality_studio JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_messages (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          remote_jid TEXT NOT NULL,
          wa_message_id TEXT,
          direction TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (session_id, wa_message_id, direction)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_messages_session_jid_created
        ON bot_messages (session_id, remote_jid, created_at DESC)
      `).catch(() => {});

      // Self-healing unique index for pre-existing databases created without UNIQUE (session_id, wa_message_id, direction)
      const ensureBotMessagesUniqueSql = `
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1
            FROM pg_index i
            JOIN pg_class t ON t.oid = i.indrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE t.relname = 'bot_messages'
              AND n.nspname = current_schema()
              AND i.indisunique
              AND i.indpred IS NULL
              AND (
                SELECT array_agg(a.attname::text ORDER BY k.ord)
                FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
              ) = ARRAY['session_id', 'wa_message_id', 'direction']
          ) THEN
            CREATE UNIQUE INDEX uq_bot_messages_session_wa_dir
            ON bot_messages (session_id, wa_message_id, direction);
          END IF;
        END $$;
      `;
      try {
        await pool.query(ensureBotMessagesUniqueSql);
      } catch (err) {
        const pgCode = (err as { code?: string } | null)?.code;
        if (pgCode === '23505') {
          await pool.query(`
            DELETE FROM bot_messages
            WHERE id IN (
              SELECT id FROM (
                SELECT id,
                       ROW_NUMBER() OVER (
                         PARTITION BY session_id, wa_message_id, direction
                         ORDER BY created_at ASC, id ASC
                       ) AS rn
                FROM bot_messages
                WHERE wa_message_id IS NOT NULL
              ) dups
              WHERE dups.rn > 1
            )
          `);
          await pool.query(ensureBotMessagesUniqueSql);
        } else {
          throw err;
        }
      }

      await pool.query(`
        CREATE TABLE IF NOT EXISTS subscriptions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
          plan_id TEXT NOT NULL DEFAULT 'free-starter',
          status TEXT NOT NULL DEFAULT 'active',
          trial_ends_at TIMESTAMPTZ,
          current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          current_period_end TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '365 days'),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS payments (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id) ON DELETE SET NULL,
          plan_id TEXT,
          amount_kes INTEGER NOT NULL DEFAULT 0,
          phone_number TEXT,
          checkout_request_id TEXT,
          receipt_number TEXT,
          status TEXT NOT NULL DEFAULT 'PENDING',
          raw_response JSONB,
          confirmed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool
        .query(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`)
        .catch(() => {});

      await pool.query(`
        CREATE TABLE IF NOT EXISTS worker_jobs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          type TEXT NOT NULL,
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 5,
          locked_at TIMESTAMPTZ,
          last_error TEXT,
          run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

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
          menu_style INTEGER NOT NULL DEFAULT 3,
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

      // Core AI usage telemetry table (created idempotently for fresh databases)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS ai_usage (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id) ON DELETE SET NULL,
          provider_id UUID REFERENCES ai_providers(id) ON DELETE SET NULL,
          model_id TEXT NOT NULL DEFAULT '',
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          feature TEXT NOT NULL DEFAULT 'chat',
          estimated_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
          is_free BOOLEAN NOT NULL DEFAULT true,
          key_hash TEXT,
          key_label TEXT,
          status TEXT NOT NULL DEFAULT 'ok',
          latency_ms INTEGER NOT NULL DEFAULT 0,
          error_reason TEXT,
          cached BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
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

      // Knowledge docs & chunks tables for RAG (created idempotently for fresh databases)
      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_knowledge_docs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          file_name TEXT,
          doc_type TEXT NOT NULL DEFAULT 'text',
          char_count INTEGER NOT NULL DEFAULT 0,
          content_text TEXT NOT NULL DEFAULT '',
          source_type TEXT NOT NULL DEFAULT 'manual',
          collection TEXT NOT NULL DEFAULT 'general',
          status TEXT NOT NULL DEFAULT 'ready',
          page_count INTEGER NOT NULL DEFAULT 1,
          chunk_count INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT,
          last_indexed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_knowledge_chunks (
          id TEXT PRIMARY KEY,
          doc_id TEXT NOT NULL REFERENCES bot_knowledge_docs(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          chunk_index INTEGER NOT NULL DEFAULT 0,
          page_number INTEGER NOT NULL DEFAULT 1,
          collection TEXT NOT NULL DEFAULT 'general',
          content TEXT NOT NULL DEFAULT '',
          keywords TEXT NOT NULL DEFAULT '',
          token_estimate INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT,
          embedding_json JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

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
      // Includes both worker-native columns (worker_url, overall_status) and Vercel Drizzle columns (target_url, status).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS worker_integration_history (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          event_type TEXT NOT NULL,
          worker_url TEXT,
          target_url TEXT,
          overall_status TEXT NOT NULL DEFAULT 'unknown',
          status TEXT NOT NULL DEFAULT 'unknown',
          summary TEXT NOT NULL DEFAULT '',
          health_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
          route_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
          details JSONB NOT NULL DEFAULT '{}'::jsonb,
          worker_version TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS worker_url TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS target_url TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS overall_status TEXT NOT NULL DEFAULT 'unknown'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'unknown'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS health_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS route_summary JSONB NOT NULL DEFAULT '{}'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS worker_version TEXT`).catch(() => {});
      await pool.query(`
        UPDATE worker_integration_history
        SET target_url = COALESCE(target_url, worker_url),
            worker_url = COALESCE(worker_url, target_url),
            status = CASE WHEN (status IS NULL OR status = 'unknown') AND overall_status IS NOT NULL THEN overall_status ELSE COALESCE(status, 'unknown') END,
            overall_status = CASE WHEN (overall_status IS NULL OR overall_status = 'unknown') AND status IS NOT NULL THEN status ELSE COALESCE(overall_status, 'unknown') END
        WHERE (target_url IS NULL AND worker_url IS NOT NULL)
           OR (worker_url IS NULL AND target_url IS NOT NULL)
           OR ((status IS NULL OR status = 'unknown') AND overall_status IS NOT NULL AND overall_status <> 'unknown')
           OR ((overall_status IS NULL OR overall_status = 'unknown') AND status IS NOT NULL AND status <> 'unknown')
      `).catch(() => {});
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_worker_intel_history_created
        ON worker_integration_history (created_at DESC)
      `);

      // Worker AI Engineering reports & reviewable patch proposals
      // Includes both worker-native columns and Vercel Drizzle columns (summary, findings, target_url, worker_version, engine_used).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS worker_ai_reports (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          issue_key TEXT NOT NULL DEFAULT 'general',
          title TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'medium',
          status TEXT NOT NULL DEFAULT 'open',
          source TEXT NOT NULL DEFAULT 'deterministic',
          summary TEXT NOT NULL DEFAULT '',
          findings JSONB NOT NULL DEFAULT '[]'::jsonb,
          target_url TEXT,
          worker_version TEXT,
          engine_used TEXT,
          root_cause TEXT NOT NULL DEFAULT '',
          affected_files JSONB NOT NULL DEFAULT '[]'::jsonb,
          recommended_fix TEXT NOT NULL DEFAULT '',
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
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS issue_key TEXT NOT NULL DEFAULT 'general'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ALTER COLUMN issue_key SET DEFAULT 'general'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS summary TEXT NOT NULL DEFAULT ''`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS findings JSONB NOT NULL DEFAULT '[]'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS target_url TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS worker_version TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS engine_used TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS root_cause TEXT NOT NULL DEFAULT ''`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ALTER COLUMN root_cause SET DEFAULT ''`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS recommended_fix TEXT NOT NULL DEFAULT ''`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ALTER COLUMN recommended_fix SET DEFAULT ''`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'deterministic'`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS affected_files JSONB NOT NULL DEFAULT '[]'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS test_results JSONB NOT NULL DEFAULT '{}'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS remaining_issues JSONB NOT NULL DEFAULT '[]'::jsonb`).catch(() => {});
      await pool.query(`ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`).catch(() => {});
      await pool.query(`
        UPDATE worker_ai_reports
        SET summary = CASE WHEN (summary IS NULL OR summary = '') THEN COALESCE(NULLIF(root_cause, ''), NULLIF(recommended_fix, ''), title, '') ELSE summary END,
            findings = CASE WHEN findings IS NULL OR findings = '[]'::jsonb THEN
              jsonb_build_array(jsonb_build_object(
                'issueKey', COALESCE(issue_key, 'general'),
                'severity', COALESCE(severity, 'medium'),
                'title', COALESCE(title, ''),
                'rootCause', COALESCE(root_cause, ''),
                'recommendedFix', COALESCE(recommended_fix, ''),
                'affectedFiles', COALESCE(affected_files, '[]'::jsonb),
                'status', COALESCE(status, 'open')
              ))
            ELSE findings END,
            engine_used = COALESCE(engine_used, model_used, source, 'deterministic'),
            worker_version = COALESCE(worker_version, '3.0.0')
        WHERE (summary IS NULL OR summary = '')
           OR findings IS NULL
           OR findings = '[]'::jsonb
           OR engine_used IS NULL
           OR worker_version IS NULL
      `).catch(() => {});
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

      // Merged web SPA compatibility columns & tables (additive only, preserves all existing Neon rows)
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE bot_personalities ADD COLUMN IF NOT EXISTS personality_studio JSONB`).catch(() => {});

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_personality_versions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id TEXT NOT NULL,
          label TEXT NOT NULL,
          snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_personality_versions_user_created
        ON bot_personality_versions (user_id, created_at DESC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS bot_training_events (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'training',
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          proposed_patch JSONB,
          status TEXT NOT NULL DEFAULT 'logged',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_bot_training_events_user_mode
        ON bot_training_events (user_id, mode, created_at ASC)
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS password_recovery_tokens (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          method TEXT NOT NULL,
          code_hash TEXT,
          masked_phone TEXT,
          session_id TEXT,
          verified BOOLEAN NOT NULL DEFAULT false,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS plans (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          price_kes INTEGER NOT NULL DEFAULT 0,
          duration_days INTEGER NOT NULL DEFAULT 30,
          monthly_message_limit INTEGER NOT NULL DEFAULT 300,
          sort_order INTEGER NOT NULL DEFAULT 0,
          active BOOLEAN NOT NULL DEFAULT true
        )
      `);

      const planCount = await pool
        .query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM plans`)
        .catch(() => ({ rows: [{ cnt: '1' }] }));
      if (Number(planCount.rows[0]?.cnt || 0) === 0) {
        await pool
          .query(
            `INSERT INTO plans (id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active)
             VALUES
               ('free-starter', 'Free Starter', 'Included automatically on signup · Always-online 24/7 bot', 0, 365, 300, 1, true),
               ('starter', 'Starter Plan', 'For solo sellers & side hustles', 999, 30, 2500, 2, true),
               ('pro', 'Pro Automation', 'For active shops & service teams', 2499, 30, 15000, 3, true),
               ('enterprise', 'Enterprise Scale', 'For high-volume customer desks', 5999, 30, 100000, 4, true)
             ON CONFLICT (id) DO NOTHING`
          )
          .catch(() => {});
      }

      // Ensure default admin account exists (0746100508 -> 254746100508; never overwrites an existing password)
      const rawDefaultAdminPhone = (process.env.ADMIN_PHONE || '0746100508').trim();
      const adminDigits = rawDefaultAdminPhone.replace(/\D/g, '');
      const adminPhoneIntl =
        adminDigits.startsWith('0') && adminDigits.length === 10
          ? `254${adminDigits.slice(1)}`
          : adminDigits || '254746100508';
      const adminCandidates = Array.from(
        new Set(
          [adminDigits, adminPhoneIntl, adminPhoneIntl.startsWith('254') && adminPhoneIntl.length === 12 ? `0${adminPhoneIntl.slice(3)}` : ''].filter(Boolean)
        )
      );
      const existingAdmin = await pool
        .query<{ id: string; role: string; status: string }>(
          `SELECT id::text AS id, role, status
           FROM users
           WHERE regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($1::text[])
           LIMIT 1`,
          [adminCandidates]
        )
        .catch(() => ({ rows: [] as Array<{ id: string; role: string; status: string }> }));

      if (existingAdmin.rows[0]) {
        if (existingAdmin.rows[0].role !== 'admin' || existingAdmin.rows[0].status !== 'active') {
          await pool
            .query(`UPDATE users SET role = 'admin', status = 'active', updated_at = NOW() WHERE id = $1`, [
              existingAdmin.rows[0].id,
            ])
            .catch(() => {});
        }
      } else {
        const configuredPin = (process.env.ADMIN_PIN || process.env.WORKER_ADMIN_PIN || '').trim();
        let initialPasswordHash: string | null = null;
        if (configuredPin.length >= 4) {
          const salt = crypto.randomBytes(16).toString('hex');
          const derived = crypto.scryptSync(configuredPin, salt, 64).toString('hex');
          initialPasswordHash = `scrypt:${salt}:${derived}`;
        }
        await pool
          .query(
            `INSERT INTO users (id, name, full_name, phone, password_hash, role, status)
             VALUES ($1, 'Admin', 'Admin', $2, $3, 'admin', 'active')
             ON CONFLICT (phone) DO UPDATE SET role = 'admin', status = 'active', updated_at = NOW()`,
            [crypto.randomUUID(), adminPhoneIntl, initialPasswordHash]
          )
          .catch(() => {});
      }

      // Lean retention & 1,000-user query indexes (idempotent, non-destructive)
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_bot_messages_created_at ON bot_messages (created_at ASC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_bot_messages_user_created ON bot_messages (user_id, created_at DESC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_ai_usage_key_created ON ai_usage (key_hash, created_at DESC) WHERE key_hash IS NOT NULL`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_worker_jobs_status_updated ON worker_jobs (status, updated_at ASC)`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_wa_view_once_media_age ON whatsapp_view_once_items (captured_at ASC) WHERE media_data_b64 IS NOT NULL`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_wa_deleted_media_age ON whatsapp_deleted_messages (deleted_at ASC) WHERE media_data_b64 IS NOT NULL`).catch(() => {});

      // Once-per-account connection welcome tracking (idempotent, never re-sends on restart/reconnect)
      await pool.query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS welcome_sent_at TIMESTAMPTZ`).catch(() => {});
      await pool.query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS welcome_attempts INTEGER NOT NULL DEFAULT 0`).catch(() => {});
      await pool.query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS welcome_last_error TEXT`).catch(() => {});
      await pool.query(`ALTER TABLE bot_connections ADD COLUMN IF NOT EXISTS welcome_account_jid TEXT`).catch(() => {});
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_bot_connections_status ON bot_connections (status, updated_at DESC)`).catch(() => {});

      // Configurable per-account daily AI request limit for admin monitoring
      await pool.query(`ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS daily_ai_limit INTEGER`).catch(() => {});

      // Isolated per-account categorized personalized memory table
      await pool.query(`
        CREATE TABLE IF NOT EXISTS account_memories (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          account_session_id TEXT NOT NULL,
          remote_jid TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('preferences', 'personal_context', 'conversation_context', 'communication_style')),
          memory_key TEXT,
          content TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          relevance REAL NOT NULL DEFAULT 0.6,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (user_id, remote_jid, category, content_hash)
        )
      `).catch(() => {});
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_account_memories_lookup
        ON account_memories (user_id, remote_jid, relevance DESC, updated_at DESC)
      `).catch(() => {});
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_account_memories_session
        ON account_memories (user_id, account_session_id, updated_at DESC)
      `).catch(() => {});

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
