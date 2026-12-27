-- Post-migration assertions for the CI job in
-- `.github/workflows/migrations.yml`.
--
-- `supabase db reset` already fails on any statement Postgres rejects,
-- so this is not about syntax. It's about the quieter failure: a
-- migration that applies cleanly and does nothing. Every DDL statement
-- in this repo is guarded with IF NOT EXISTS / ON CONFLICT so the files
-- can be re-run safely, and that same guard turns a typo'd object name
-- into a silent no-op with a green checkmark.
--
-- Keep this thin. It is a smoke test for "did the migrations actually
-- build the schema", not a spec of it — asserting every column here
-- would just be the migrations restated in a second place, drifting.
DO $$
BEGIN
  -- The core tables, from 001.
  IF to_regclass('public.messages') IS NULL THEN
    RAISE EXCEPTION 'public.messages is missing — migrations did not apply';
  END IF;
  IF to_regclass('public.whatsapp_config') IS NULL THEN
    RAISE EXCEPTION 'public.whatsapp_config is missing — migrations did not apply';
  END IF;

  -- Supabase provides the storage schema; migrations 016/020/023 write
  -- to it. If it is absent the bucket migrations silently accomplish
  -- nothing, which is precisely the case a plain "no errors" run hides.
  IF to_regclass('storage.buckets') IS NULL THEN
    RAISE EXCEPTION
      'storage.buckets is missing — the storage schema was not available when the bucket migrations ran';
  END IF;

  -- Buckets are UPSERTed, so their absence means the INSERT never ran.
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'chat-media') THEN
    RAISE EXCEPTION 'the chat-media bucket row was not created (migration 023)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'flow-media') THEN
    RAISE EXCEPTION 'the flow-media bucket row was not created (migration 016)';
  END IF;

  -- Account scoping (017) is load-bearing for every RLS policy.
  IF to_regclass('public.accounts') IS NULL THEN
    RAISE EXCEPTION 'public.accounts is missing — migration 017 did not apply';
  END IF;

  -- The BSUID index (040) is the only thing stopping a username-only
  -- WhatsApp sender from forking a new contact per inbound message. A
  -- typo in its name would apply cleanly and guarantee nothing.
  IF to_regclass('public.idx_contacts_account_wa_user_id') IS NULL THEN
    RAISE EXCEPTION
      'idx_contacts_account_wa_user_id is missing — migration 040 did not apply';
  END IF;

  -- 041 repairs create_broadcast_with_recipients, which 037/038 shipped
  -- with an ambiguous bare `RETURNING id, contact_id` (SQLSTATE 42702 on
  -- first call — plpgsql resolves names at execution, not CREATE, so a
  -- plain replay can't catch it). Assert the qualified form is what's
  -- actually installed.
  IF pg_get_functiondef(
       'public.create_broadcast_with_recipients(uuid,uuid,text,text,text,integer,uuid[],jsonb)'::regprocedure
     ) NOT LIKE '%RETURNING id, broadcast_recipients.contact_id%' THEN
    RAISE EXCEPTION
      'create_broadcast_with_recipients still has the ambiguous RETURNING — migration 041 did not apply';
  END IF;

  IF to_regprocedure(
       'public.create_broadcast_with_recipients(uuid,uuid,text,text,text,integer,uuid[],jsonb[])'
     ) IS NOT NULL THEN
    RAISE EXCEPTION
      'the JSONB[] overload of create_broadcast_with_recipients still exists — migration 049 did not apply';
  END IF;

  -- The failure-reason columns (042) are only ever written by the
  -- status webhook, which uses an untyped update — a missing column
  -- there is a runtime PostgREST error on every failed send, not a
  -- compile error.
  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages'
      AND column_name IN ('error_code', 'error_title', 'error_details')
  ) <> 3 THEN
    RAISE EXCEPTION
      'messages.error_code/error_title/error_details are missing — migration 042 did not apply';
  END IF;

  -- Scheduled broadcasts (043). Every Google-side trigger is guarded by
  -- schedule_version; without the column every guarded UPDATE is a
  -- PostgREST error, and without 'cancelled' in the status CHECK every
  -- cancel fails.
  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'broadcasts'
      AND column_name IN ('schedule_status', 'schedule_version', 'timezone', 'execution_result')
  ) <> 4 THEN
    RAISE EXCEPTION 'broadcasts scheduling columns are missing — migration 043 did not apply';
  END IF;
  IF pg_get_constraintdef(
       (SELECT oid FROM pg_constraint
        WHERE conname = 'broadcasts_status_check' AND conrelid = 'public.broadcasts'::regclass)
     ) NOT LIKE '%cancelled%' THEN
    RAISE EXCEPTION 'broadcasts_status_check does not allow cancelled — migration 043 did not apply';
  END IF;

  -- 045: profiles.role grants SYSTEM admin in the admin portal. Without
  -- this trigger any user can self-promote through PostgREST.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'enforce_profile_system_role'
      AND tgrelid = 'public.profiles'::regclass
  ) THEN
    RAISE EXCEPTION 'enforce_profile_system_role trigger is missing — migration 045 did not apply';
  END IF;

  -- 045: feature entitlements — column, its write guard, and the
  -- restrictive policies that stop direct PostgREST writes.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name = 'disabled_features'
  ) THEN
    RAISE EXCEPTION 'accounts.disabled_features is missing — migration 045 did not apply';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'enforce_account_features_admin_only'
      AND tgrelid = 'public.accounts'::regclass
  ) THEN
    RAISE EXCEPTION 'enforce_account_features_admin_only trigger is missing — migration 045 did not apply';
  END IF;
  -- Every gated table keeps BOTH write gates (045/049 + 056/058/059).
  -- Checked per table: a bare count drifted as later migrations added
  -- gates (073 adds an update-only gate on callback_requests).
  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY['ai_configs', 'api_keys', 'automations', 'broadcasts', 'deals', 'flows', 'pipelines',
                      'pipeline_stages', 'webhook_endpoints', 'window_keepalive_settings',
                      'delivery_settings', 'language_settings', 'journeys']) AS t(tbl)
    CROSS JOIN unnest(ARRAY['feature_gate_insert', 'feature_gate_update']) AS p(pol)
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = t.tbl AND policyname = p.pol AND permissive = 'RESTRICTIVE'
    )
  ) THEN
    RAISE EXCEPTION 'a gated table is missing a feature_gate insert/update policy — migration 045/049 did not apply';
  END IF;

  -- 046: button-click analytics. The UNIQUE message_id is what stops a
  -- replayed webhook delivery from counting a tap twice.
  IF to_regclass('public.button_clicks') IS NULL THEN
    RAISE EXCEPTION 'public.button_clicks is missing — migration 046 did not apply';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'button_clicks'
      AND indexdef ILIKE '%UNIQUE%(message_id)%'
  ) THEN
    RAISE EXCEPTION 'button_clicks.message_id is not unique — migration 046 did not apply';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'button_clicks'
      AND policyname = 'feature_gate_select' AND permissive = 'RESTRICTIVE'
  ) THEN
    RAISE EXCEPTION 'button_clicks feature gate policy is missing — migration 046 did not apply';
  END IF;

  -- 048: smart sending. Both triggers are what make the retry and the
  -- engagement signals happen at all; without them everything applies
  -- cleanly and nothing is ever retried or scored.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'schedule_limited_retry'
      AND tgrelid = 'public.broadcast_recipients'::regclass
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'track_recipient_engagement'
      AND tgrelid = 'public.broadcast_recipients'::regclass
  ) THEN
    RAISE EXCEPTION 'smart-sending triggers are missing — migration 048 did not apply';
  END IF;
  IF to_regprocedure('public.claim_limited_retries(integer)') IS NULL THEN
    RAISE EXCEPTION 'claim_limited_retries is missing — migration 048 did not apply';
  END IF;

  -- 049: multilingual inbox. The webhook writes these columns on every
  -- translated / transcribed message.
  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages'
      AND column_name IN ('detected_language', 'translated_text', 'original_text', 'transcript', 'transcript_summary', 'transcript_status')
  ) <> 6 OR to_regclass('public.language_settings') IS NULL THEN
    RAISE EXCEPTION 'multilingual columns / language_settings missing — migration 049 did not apply';
  END IF;

  -- 050: journeys. The partial unique index is what stops a contact
  -- being enrolled twice at once; the claim function drives the tick.
  IF to_regclass('public.journeys') IS NULL
     OR to_regclass('public.idx_journey_enrollments_live') IS NULL
     OR to_regprocedure('public.claim_journey_enrollments(integer)') IS NULL THEN
    RAISE EXCEPTION 'journeys schema incomplete — migration 050 did not apply';
  END IF;

  -- 054: journeys as workflows. The webhook trigger looks journeys up
  -- by token, the run history reads journey_events.data, and the tick
  -- claims due schedules.
  IF (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public'
      AND ((table_name = 'journeys' AND column_name IN ('webhook_token', 'next_scheduled_at'))
        OR (table_name = 'journey_events' AND column_name = 'data'))
  ) <> 3
     OR to_regclass('public.idx_journeys_webhook_token') IS NULL
     OR to_regprocedure('public.claim_scheduled_journeys(integer)') IS NULL THEN
    RAISE EXCEPTION 'journey workflow schema incomplete — migration 054 did not apply';
  END IF;

  -- 059: callback follow-ups. The Callbacks API counts "No answer" marks
  -- and the tick stamps reminders.
  IF (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'callback_requests'
      AND column_name IN ('no_answer_count', 'reminded_at')
  ) <> 2 THEN
    RAISE EXCEPTION 'callback follow-up columns missing — migration 059 did not apply';
  END IF;

  -- 060: failed messages + health. A missing default-off trigger would
  -- silently give the feature to every new account.
  IF to_regclass('public.lead_sync_issues') IS NULL
     OR to_regclass('public.system_heartbeats') IS NULL
     OR to_regclass('public.health_summaries') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_accounts_default_off_features') THEN
    RAISE EXCEPTION 'failed messages / health schema incomplete — migration 060 did not apply';
  END IF;

  -- 061: a lost lead writing back is stored as a 'lead_returned'
  -- notification; without the type the insert fails silently (best effort).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'notifications_type_check' AND pg_get_constraintdef(oid) LIKE '%lead_returned%'
  ) THEN
    RAISE EXCEPTION 'notification type lead_returned missing — migration 061 did not apply';
  END IF;

  -- 062: custom roles. Without the sync trigger a member could hold a
  -- custom role whose base role differs from their account_role.
  IF to_regclass('public.account_custom_roles') IS NULL
     OR to_regprocedure('public.my_area_level(text)') IS NULL
     OR to_regprocedure('public.set_member_access(uuid, account_role_enum, uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'profiles_custom_role_sync')
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'perm_gate_insert' AND tablename = 'contacts') THEN
    RAISE EXCEPTION 'custom roles schema incomplete — migration 062 did not apply';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND cmd IN ('SELECT', 'ALL')
      AND (roles && ARRAY['public', 'anon']::name[])
      AND (qual LIKE '%avatars%' OR qual LIKE '%flow-media%' OR qual LIKE '%chat-media%')
  ) THEN
    RAISE EXCEPTION
      'a storage SELECT policy on avatars/flow-media/chat-media still applies to anon — migration 043 did not apply';
  END IF;
  IF (
    SELECT COUNT(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd = 'SELECT'
      AND roles = ARRAY['authenticated']::name[]
      AND policyname IN (
        'Users can read their own avatar',
        'Members can read flow media',
        'Members can read chat media'
      )
  ) <> 3 THEN
    RAISE EXCEPTION
      'the scoped storage SELECT policies are missing — migration 043 did not apply';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'public._bcast_bump(uuid,text,integer)',
      'public.recompute_broadcast_counts(uuid)',
      'public.claim_ai_reply_slot(uuid,integer)',
      'public.record_webhook_failure(uuid,integer)',
      'public.merge_duplicate_contacts()',
      'public.merge_duplicate_conversations()'
    ]::regprocedure[]) AS f(fn)
    WHERE has_function_privilege('anon', f.fn, 'EXECUTE')
       OR has_function_privilege('authenticated', f.fn, 'EXECUTE')
       OR NOT has_function_privilege('service_role', f.fn, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION
      'an internal SECURITY DEFINER function is still executable by anon/authenticated — migration 044 did not apply';
  END IF;

  -- 045 widens the automation_pending_executions status CHECK. It is a
  -- DROP + ADD by name, so a wrong constraint name would leave the old
  -- CHECK in place and every "wait for reply" park would be rejected at
  -- runtime, not at migration time.
  IF pg_get_constraintdef(
       (SELECT oid FROM pg_constraint
        WHERE conname = 'automation_pending_executions_status_check')
     ) NOT LIKE '%awaiting_reply%' THEN
    RAISE EXCEPTION
      'automation_pending_executions_status_check does not allow awaiting_reply — migration 045 did not apply';
  END IF;
  IF to_regclass('public.idx_automation_pending_awaiting_reply') IS NULL THEN
    RAISE EXCEPTION
      'idx_automation_pending_awaiting_reply is missing — migration 045 did not apply';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_default LIKE '%uuid_generate_v%'
  ) THEN
    RAISE EXCEPTION
      'a public column default still calls uuid-ossp; use gen_random_uuid() so a fresh hosted db push does not hit 42883';
  END IF;

  IF to_regprocedure('public.dashboard_overview(integer,text)') IS NULL THEN
    RAISE EXCEPTION 'public.dashboard_overview(integer, text) is missing — migration 059 did not apply';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'messages_track_conversation_times') THEN
    RAISE EXCEPTION 'messages_track_conversation_times trigger is missing — migration 059 did not apply';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'conversations_stamp_closed_at')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'deals_stamp_closed_at') THEN
    RAISE EXCEPTION 'closed_at triggers are missing — migration 059 did not apply';
  END IF;
  IF has_function_privilege('anon', 'public.dashboard_overview(integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can execute dashboard_overview — migration 059 grants are wrong';
  END IF;

  -- 114: account checked once per query.
  IF to_regprocedure('public.my_account_id()') IS NULL THEN
    RAISE EXCEPTION 'my_account_id() is missing — migration 114 did not apply';
  END IF;
  IF has_function_privilege('anon', 'public.my_account_id()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon can execute my_account_id — migration 114 grants are wrong';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'conversations' AND policyname = 'conversations_select' AND qual LIKE '%my_account_id%') THEN
    RAISE EXCEPTION 'conversations_select does not use my_account_id — migration 114 did not apply';
  END IF;

  -- 115: nightly retention.
  IF to_regclass('public.journey_event_totals') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.journey_event_totals'::regclass) THEN
    RAISE EXCEPTION 'journey_event_totals is missing or has RLS off — migration 115 did not apply';
  END IF;
  IF has_function_privilege('authenticated', 'public.run_retention(integer,integer,integer,integer,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.run_retention(integer,integer,integer,integer,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'app users can execute run_retention — migration 115 grants are wrong';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'nightly-retention') THEN
    RAISE EXCEPTION 'nightly-retention cron job is missing — migration 115 did not apply';
  END IF;

  -- 116/117: lead archive. Private files, members read their own
  -- account's list, only the server picks leads, never a paying lead.
  IF to_regclass('public.lead_archives') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.lead_archives'::regclass)
     OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'lead-archives' AND public = false) THEN
    RAISE EXCEPTION 'lead archive table/bucket missing or open — migration 116 did not apply';
  END IF;
  IF has_function_privilege('authenticated', 'public.lead_archive_candidates(uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'app users can execute lead_archive_candidates — migration 116 grants are wrong';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'lead_archive_candidates' AND prosrc LIKE '%payment_installments%') THEN
    RAISE EXCEPTION 'lead_archive_candidates still archives part-paid leads — migration 117 did not apply';
  END IF;

  -- 118: WhatsApp token / balance alerts. Members read, only the server writes.
  IF to_regclass('public.whatsapp_monitor') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.whatsapp_monitor'::regclass)
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'whatsapp_monitor' AND cmd = 'SELECT')
     OR EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'whatsapp_monitor' AND cmd <> 'SELECT') THEN
    RAISE EXCEPTION 'whatsapp_monitor missing or writable by members — migration 118 did not apply';
  END IF;

  -- 122: removing a payment / assigning a caller reaches conversions.
  IF (SELECT count(*) FROM pg_trigger WHERE tgname IN (
        'resync_conversion_on_installment_delete', 'resync_conversion_on_record_delete',
        'resync_conversion_on_paid_tag_delete', 'conversion_gets_first_caller')) <> 4 THEN
    RAISE EXCEPTION 'payment sync triggers missing — migration 122 did not apply';
  END IF;

  -- 123: AI chats are private to their owner; members never write them.
  IF (SELECT count(*) FROM pg_policies WHERE tablename IN ('ai_chats', 'ai_chat_messages') AND cmd = 'SELECT' AND qual LIKE '%auth.uid()%') <> 2
     OR EXISTS (SELECT 1 FROM pg_policies WHERE tablename IN ('ai_chats', 'ai_chat_messages', 'ai_chat_trash') AND cmd <> 'SELECT')
     OR has_table_privilege('authenticated', 'public.ai_chats', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('authenticated', 'public.ai_chat_trash', 'SELECT')
     OR EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'ai-chats' AND public) THEN
    RAISE EXCEPTION 'AI chats are missing or not private — migration 123 did not apply';
  END IF;

  RAISE NOTICE 'schema verification passed';
END
$$;

-- Two things this file has already been burned by, both verified in CI
-- rather than assumed:
--
-- 1. It must contain EXACTLY ONE statement. `supabase db query --file`
--    sends the whole file as a prepared statement, and a second
--    top-level statement fails with the distinctly unhelpful "cannot
--    insert multiple commands into a prepared statement" (commit
--    f91a6c8). Add assertions INSIDE the DO block above; do not append
--    a second one.
--
-- 2. A RAISE in here really does fail the job. A deliberately false
--    assertion (commit 42c7db0, run 31579334056) surfaced as
--    `failed to execute query: error: ...` and exited 1. This is not a
--    decorative green tick.
