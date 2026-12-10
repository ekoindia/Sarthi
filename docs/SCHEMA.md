# TARA — database schema

Generated from the migrations (102 tables). Primary-key columns are marked with *. Re-generate with `node scripts/gen_schema_doc.js`.

## Tenancy, people and access

A business is the tenant. Every other table carries business_id (or hangs off one that does).

### `_migrations`
`name* text`, `applied_at integer`

### `activity_log`
`id* text`, `business_id text`, `actor_user_id text`, `actor_role text`, `action text`, `summary text`, `detail text`, `created_at integer`

Links: business_id → business

### `app_setting`
`key* text`, `value text`, `updated_at integer`, `updated_by text`

### `business`
`id* text`, `external_ref text`, `name text`, `status text`, `default_currency text`, `default_timezone text`, `default_locale text`, `contact_email text`, `notes text`, `nudge_frequency_cap integer`, `default_channels_allowed text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

### `business_picklist_value`
`id* text`, `business_id text`, `picklist_key text`, `value text`, `is_active integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: business_id → business

### `business_setting`
`business_id* text`, `key* text`, `value text`, `updated_at integer`, `updated_by text`

Links: business_id → business

### `data_source_credential`
`business_id* text`, `key* text`, `label text`, `secret_key text`, `updated_at integer`, `updated_by text`

Links: business_id → business

### `login_attempt`
`account text`, `at integer`

### `user`
`id* text`, `business_id text`, `role text`, `email text`, `password_hash text`, `status text`, `rm_name text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`

Links: business_id → business

### `user_audit_log`
`id* text`, `business_id text`, `actor_user_id text`, `actor_role text`, `target_entity_type text`, `target_entity_id text`, `action text`, `changes text`, `created_at integer`

Links: business_id → business

## Partners (CSPs) and their goals

Who the partners are, what each is working towards, and whether we may contact them.

### `contact_consent`
`business_id* text`, `channel* text`, `contact* text`, `status text`, `reason text`, `source text`, `created_at integer`, `created_by text`

Links: business_id → business

### `csp_branch`
`external_ref* text`, `csp_name text`, `branch_code text`, `branch_name text`, `district text`, `state text`, `rbo text`, `lho text`, `lho_source text`, `rbo_source text`

### `goal`
`id* text`, `business_id text`, `external_ref text`, `micro_entrepreneur_id text`, `product_activity_id text`, `title text`, `goal_type text`, `metric text`, `target_value integer`, `unit text`, `baseline_value integer`, `baseline_as_of text`, `direction text`, `period text`, `period_anchor_day integer`, `recurs_until text`, `due_date text`, `starts_on text`, `status text`, `priority text`, `current_period_start text`, `current_period_end text`, `progress_value integer`, `progress_pct integer`, `pace_status text`, `progress_updated_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`, `agent_target_value integer`, `agent_target_effective_period text`

Links: product_activity_id → product_activity, micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `goal_target_revision`
`id* text`, `business_id text`, `goal_id text`, `micro_entrepreneur_id text`, `decided_period_key text`, `previous_target integer`, `new_target integer`, `effective_period_key text`, `reason text`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, goal_id → goal, business_id → business

### `import_batch`
`id* text`, `business_id text`, `entity_type text`, `file_name text`, `uploaded_by text`, `uploaded_at integer`, `status text`, `total_rows integer`, `valid_rows integer`, `failed_rows integer`, `committed_at integer`

Links: business_id → business

### `import_batch_row`
`id* text`, `import_batch_id text`, `row_number integer`, `raw_row text`, `row_status text`, `error_reason text`, `diff_preview text`, `target_external_ref text`, `target_entity_id text`

Links: import_batch_id → import_batch

### `me_context_snapshot`
`micro_entrepreneur_id* text`, `business_id text`, `current_progress_reading integer`, `current_progress_reading_metric text`, `current_progress_reading_at text`, `prior_progress_reading integer`, `prior_progress_reading_at text`, `performance_trend_label text`, `latest_achievement_summary text`, `latest_achievement_at text`, `awards text`, `context_completeness_score integer`, `context_completeness_total integer`, `context_completeness_missing text`, `context_refreshed_at integer`, `context_refresh_status text`, `context_refresh_source text`, `context_refresh_error text`, `created_at integer`, `updated_at integer`

Links: business_id → business, micro_entrepreneur_id → micro_entrepreneur

### `me_tag`
`micro_entrepreneur_id* text`, `business_id text`, `tag* text`

Links: business_id → business, micro_entrepreneur_id → micro_entrepreneur

### `message_hold`
`nudge_id* text`, `business_id text`, `micro_entrepreneur_id text`, `shape text`, `problems text`, `attempts integer`, `first_held_at integer`, `last_held_at integer`

### `micro_entrepreneur`
`id* text`, `business_id text`, `external_ref text`, `full_name text`, `phone_e164 text`, `email text`, `whatsapp_opt_in integer`, `sms_opt_in integer`, `email_opt_in integer`, `call_opt_in integer`, `preferred_channel text`, `preferred_language text`, `status text`, `tenure_start text`, `geo_state text`, `geo_city text`, `tier text`, `quiet_hours text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`, `latest_achievement_summary text`, `latest_achievement_at text`, `awards text`, `rm_name text`, `dc_name text`

Links: business_id → business

### `product_activity`
`id* text`, `business_id text`, `external_ref text`, `name text`, `kind text`, `default_metric text`, `default_unit text`, `description text`, `is_active integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: business_id → business

### `progress_event`
`id* text`, `business_id text`, `external_ref text`, `goal_id text`, `micro_entrepreneur_id text`, `occurred_on text`, `recorded_at integer`, `value integer`, `value_kind text`, `unit text`, `period_key text`, `source text`, `note text`, `superseded_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: micro_entrepreneur_id → micro_entrepreneur, goal_id → goal, business_id → business

### `progress_event_correction_log`
`id* text`, `business_id text`, `goal_id text`, `superseded_event_id text`, `new_event_id text`, `reason text`, `corrected_by text`, `corrected_at integer`

Links: new_event_id → progress_event, superseded_event_id → progress_event, goal_id → goal, business_id → business

### `working_holiday`
`business_id* text`, `date* text`, `name text`, `created_at integer`, `created_by text`

## SBI database copy (daily source sync)

TARA's own copy of the rack's SBI database. Filled once a day at 09:50 IST.

### `source_sync_issue`
`id* text`, `run_id text`, `business_id text`, `kind text`, `code text`, `detail text`, `created_at integer`

### `source_sync_run`
`id* text`, `business_id text`, `trigger text`, `status text`, `counts text`, `error text`, `started_at integer`, `finished_at integer`

### `src_bc_payment`
`business_id* text`, `code* text`, `month* text`, `total_comm real`, `payable_to_csp real`, `csp_paid text`, `penalty real`, `pay_issue text`

### `src_bc_product`
`business_id* text`, `code* text`, `month* text`, `product* text`, `txns integer`, `commission real`

### `src_csp`
`business_id* text`, `code* text`, `name text`, `category text`, `rm_name text`, `district text`, `branch_code text`, `branch_name text`, `state text`, `mobile text`, `circle text`, `synced_at integer`

### `src_daily`
`business_id* text`, `code* text`, `date* text`, `pmjjby integer`, `pmsby integer`, `pmjdy integer`, `apy integer`, `passbook integer`, `txn_count integer`, `txn_gtv real`, `matm integer`

### `src_month_actual`
`business_id* text`, `code* text`, `month* text`, `pmjjby integer`, `pmsby integer`, `pmjdy integer`, `apy integer`, `passbook integer`, `rd integer`, `fd integer`, `matm integer`, `txn_count integer`, `txn_gtv real`

### `src_month_target`
`business_id* text`, `code* text`, `month* text`, `pmjjby integer`, `pmsby integer`, `pmjdy integer`, `apy integer`, `passbook integer`, `rd integer`, `fd integer`, `matm integer`, `comm_target real`

### `src_scheme_snapshot`
`business_id* text`, `code* text`, `period_from text`, `period_to text`, `apy integer`, `pmjjby integer`, `pmsby integer`

## Calling Sheet copy (hourly)

The Google Calling Sheet as tables: contacts, hierarchy, calling log. Copied every hour 9 am-8 pm IST.

### `csp_sheet_snapshot`
`business_id* text`, `external_ref* text`, `micro_entrepreneur_id text`, `data text`, `field_count integer`, `synced_at integer`

Links: business_id → business

### `csp_sheet_snapshot_run`
`id* text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `row_count integer`, `column_count integer`, `error text`

### `sheet_call_log`
`business_id* text`, `code* text`, `call_date* text`, `status text`, `call_type text`, `call_count integer`, `owner text`, `remarks text`

### `sheet_csp`
`business_id* text`, `code* text`, `email text`, `mobile text`, `alt_mobile text`, `gender text`, `category text`, `population text`, `terminal_status text`, `full_address text`, `rm_name text`, `rm_email text`, `rm_mobile text`, `dc_name text`, `dc_email text`, `dc_mobile text`, `ao_name text`, `ao_email text`, `branch_code text`, `branch_name text`, `branch_email text`, `rbo text`, `rbo_email text`, `circle text`, `lho_email text`, `circle_head_email text`, `district text`, `state text`, `matm_status text`, `passbook_printer_status text`, `gps_dongle_status text`, `total_accounts integer`, `total_balance real`, `avg_balance real`, `amount_to_deposit real`, `message text`, `priority text`, `status text`, `remarks text`, `terminal_remarks text`, `last_login_date text`, `synced_at integer`, `csp_name text`, `extra text`

### `sheet_person`
`business_id* text`, `role* text`, `name* text`, `email text`, `mobile text`, `csp_count integer`, `synced_at integer`

### `sheet_sync`
`id* text`, `business_id text`, `name text`, `enabled integer`, `data_source text`, `conditions text`, `identity_field text`, `full_name_field text`, `phone_field text`, `email_field text`, `product_external_ref text`, `product_name text`, `metric text`, `unit text`, `goal_type text`, `period text`, `target_value integer`, `target_field text`, `value_field text`, `cadence text`, `time_of_day text`, `last_run_started_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`, `product_kind text`, `tier_field text`, `geo_state_field text`, `rm_name_field text`, `dc_name_field text`

Links: business_id → business

### `sheet_sync_run`
`id* text`, `sheet_sync_id text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `matched_count integer`, `created_me_count integer`, `updated_me_count integer`, `created_goal_count integer`, `recorded_count integer`, `error text`

Links: business_id → business, sheet_sync_id → sheet_sync

### `sheet_sync_run_detail`
`id* text`, `sheet_sync_run_id text`, `recipient_label text`, `status text`, `error text`, `created_at integer`

Links: sheet_sync_run_id → sheet_sync_run

## Agents: planning, nudges and sending

The planner/nudger, what it decided to say, and what actually went out.

### `agent_chat`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `agent_key text`, `role text`, `body text`, `created_by text`, `created_at integer`

### `agent_eval_node`
`business_id* text`, `as_of* text`, `level* text`, `node_key* text`, `node_name text`, `parent_key text`, `csps integer`, `sent integer`, `failed integer`, `matured integer`, `acted integer`, `base_windows integer`, `base_acted integer`

### `agent_eval_run`
`id* text`, `business_id text`, `as_of text`, `trigger text`, `status text`, `started_at integer`, `finished_at integer`, `duration_ms integer`, `csps integer`, `messages integer`, `error text`

### `agent_eval_version`
`business_id* text`, `as_of* text`, `template* text`, `sent integer`, `failed integer`, `matured integer`, `acted integer`

### `agent_feed`
`id* text`, `business_id text`, `message text`, `created_by text`, `created_at integer`

### `agent_feed_target`
`feed_id* text`, `micro_entrepreneur_id* text`, `external_ref text`, `csp_name text`, `rm_name text`, `phone text`, `status text`, `handed_off_at integer`

Links: feed_id → agent_feed

### `agent_feedback`
`id* text`, `business_id text`, `scope text`, `agent_plan_id text`, `goal_id text`, `micro_entrepreneur_id text`, `segment_key text`, `instruction text`, `directive_type text`, `effective_from text`, `effective_until text`, `status text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: micro_entrepreneur_id → micro_entrepreneur, goal_id → goal, agent_plan_id → agent_plan, business_id → business

### `agent_feedback_applied_plan`
`agent_feedback_id* text`, `agent_plan_id* text`, `applied_at integer`

Links: agent_plan_id → agent_plan, agent_feedback_id → agent_feedback

### `agent_insight_knowledge`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `product_activity_id text`, `insight_run_id text`, `assessment text`, `severity text`, `recommendation_instruction text`, `recommendation_directive_type text`, `created_at integer`, `created_by text`

Links: insight_run_id → agent_insight_run, product_activity_id → product_activity, micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `agent_insight_run`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `run_at integer`, `status text`, `summary_json text`, `raw_output text`, `recommendations_json text`, `feedback_ids_json text`, `error text`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `agent_plan`
`id* text`, `business_id text`, `goal_id text`, `micro_entrepreneur_id text`, `version integer`, `status text`, `planned_for text`, `rationale text`, `recommended_channel text`, `nudge_count_in_window integer`, `is_new_since_review integer`, `acknowledged_by text`, `acknowledged_at integer`, `acknowledged_version integer`, `superseded_by text`, `last_planned_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `grounded_in text`, `is_generic_fallback integer`, `withheld_reason text`

Links: superseded_by → agent_plan, micro_entrepreneur_id → micro_entrepreneur, goal_id → goal, business_id → business

### `csp_focus_digest_action`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `day_key text`, `focus_product text`, `action text`, `detail text`, `created_at integer`, `created_by text`, `variant_key text`, `progress_value_at_send integer`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `csp_focus_plan`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `version integer`, `status text`, `planned_for text`, `focus_goal_id text`, `focus_reason text`, `rationale text`, `considered text`, `acknowledged_by text`, `acknowledged_at integer`, `acknowledged_version integer`, `superseded_by text`, `last_planned_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`

Links: superseded_by → csp_focus_plan, focus_goal_id → goal, micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `csp_inactivity_action`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `checkpoint_days integer`, `days_inactive integer`, `action text`, `detail text`, `escalated integer`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `csp_inactivity_escalation`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `checkpoint_days integer`, `escalated_to text`, `contact_name text`, `contact_email text`, `action text`, `detail text`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `csp_inactivity_state`
`micro_entrepreneur_id* text`, `business_id text`, `last_checkpoint_days integer`, `updated_at integer`

Links: business_id → business, micro_entrepreneur_id → micro_entrepreneur

### `csp_rural_commission_action`
`id* text`, `business_id text`, `micro_entrepreneur_id text`, `month_key text`, `phase text`, `login_days integer`, `login_target integer`, `txn_count integer`, `txn_target integer`, `eligible integer`, `action text`, `detail text`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `daily_plan_export`
`id* text`, `business_id text`, `plan_date text`, `generated_at integer`, `status text`, `nudge_count integer`, `channel_breakdown text`, `md_document text`, `md_schema_version text`, `checksum text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`

Links: business_id → business

### `daily_plan_export_nudge`
`daily_plan_export_id* text`, `nudge_id* text`

Links: nudge_id → nudge, daily_plan_export_id → daily_plan_export

### `external_send_run`
`id* text`, `business_id text`, `channel text`, `run_date text`, `status text`, `claimed integer`, `sent integer`, `failed integer`, `unclassified integer`, `detail text`, `started_at integer`, `updated_at integer`, `finished_at integer`

### `focus_digest_variant_stat`
`business_id* text`, `variant_key* text`, `sent_count integer`, `delivered_count integer`, `progressed_count integer`, `updated_at integer`

Links: business_id → business

### `job`
`id* text`, `business_id text`, `name text`, `enabled integer`, `data_source text`, `conditions text`, `recipients text`, `cadence text`, `time_of_day text`, `last_run_started_at integer`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`, `guardrails text`

Links: business_id → business

### `job_recipient_state`
`job_id* text`, `recipient_key* text`, `channel* text`, `nudge_count integer`, `last_notified_at integer`, `suppressed_reason text`, `updated_at integer`

Links: job_id → job

### `job_run`
`id* text`, `job_id text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `matched_count integer`, `error text`

Links: business_id → business, job_id → job

### `job_run_alert`
`id* text`, `job_run_id text`, `recipient_label text`, `channel text`, `recipient text`, `status text`, `outbox_id text`, `error text`, `skip_reason text`, `created_at integer`

Links: job_run_id → job_run

### `job_schedule_state`
`job_name* text`, `last_run_started_at integer`, `enabled integer`, `cadence text`, `time_of_day text`, `updated_at integer`, `updated_by text`, `last_run_ok integer`, `last_run_error text`, `last_run_finished_at integer`

### `nudge`
`id* text`, `business_id text`, `agent_plan_id text`, `goal_id text`, `micro_entrepreneur_id text`, `channel text`, `what text`, `why text`, `why_progress_event_id text`, `cta text`, `cta_link text`, `scheduled_for text`, `send_window text`, `priority text`, `language text`, `status text`, `withheld_reason text`, `sent_at integer`, `send_error text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `cited_signal text`, `retry_count integer`, `export_shape text`, `export_meta text`

Links: why_progress_event_id → progress_event, micro_entrepreneur_id → micro_entrepreneur, goal_id → goal, agent_plan_id → agent_plan, business_id → business

### `orders`
`id* integer`, `user_id integer`, `amount_minor integer`, `currency text`, `status text`, `provider_ref text`, `created_at integer`, `business_id text`

Links: business_id → business

### `outbox`
`id* integer`, `channel text`, `recipient text`, `template text`, `body text`, `status text`, `created_at integer`, `business_id text`

Links: business_id → business

### `voice_call_token`
`token* text`, `business_id text`, `nudge_id text`, `micro_entrepreneur_id text`, `expires_at integer`, `created_at integer`, `created_by text`

Links: micro_entrepreneur_id → micro_entrepreneur, nudge_id → nudge, business_id → business

### `whatsapp_template`
`id* text`, `business_id text`, `name text`, `template_id text`, `variables text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: business_id → business

## Growth, forecast, opportunities

Scoring of every partner, the commission forecast and the revenue levers.

### `context_refresh_run`
`id* text`, `scope text`, `business_id text`, `micro_entrepreneur_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `refreshed_count integer`, `unchanged_count integer`, `failed_count integer`, `failed_me_ids text`, `triggered_by text`, `created_at integer`

Links: micro_entrepreneur_id → micro_entrepreneur, business_id → business

### `forecast_daily`
`business_id* text`, `month* text`, `as_of* text`, `level* text`, `node_key* text`, `cum_txns real`, `accrued_inr real`, `projected_txns real`, `projected_inr real`, `computed_at integer`

### `forecast_month`
`business_id* text`, `month* text`, `level* text`, `node_key* text`, `estimate_inr real`, `estimated_at integer`, `actual_inr real`, `error_pct real`, `actual_at integer`

### `forecast_run`
`id* text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `detail text`, `error text`

### `growth_escalation`
`id* text`, `business_id text`, `metric text`, `level text`, `node_key text`, `node_name text`, `rm_name text`, `ledger text`, `opened_at integer`, `last_seen_at integer`, `resolved_at integer`

### `growth_run`
`id* text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `month text`, `rows_written integer`, `source_mtime integer`, `error text`

### `growth_score`
`business_id* text`, `metric* text`, `month* text`, `level* text`, `node_key* text`, `node_name text`, `parent_key text`, `rm_name text`, `revenue real`, `baseline real`, `comparator real`, `growth_pct real`, `delta real`, `status text`, `provisional integer`, `rank_in_parent integer`, `sibling_count integer`, `child_count integer`, `computed_at integer`

### `opportunity`
`business_id* text`, `as_of* text`, `lever_key* text`, `title text`, `monthly_inr real`, `realistic_inr real`, `realistic_note text`, `csp_count integer`, `basis text`, `how text`, `detail text`, `computed_at integer`

### `opportunity_csp`
`business_id* text`, `as_of* text`, `lever_key* text`, `external_ref* text`, `monthly_inr real`, `detail text`

### `opportunity_run`
`id* text`, `business_id text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `levers integer`, `error text`

## RM planning and Login Day

Each RM's daily call list and target, and the Login Day calls.

### `login_day`
`id* text`, `business_id text`, `circle text`, `login_date text`, `call_date text`, `scheme_text text`, `status text`, `created_by text`, `created_at integer`, `updated_at integer`, `cancelled_at integer`

### `login_day_call`
`id* text`, `login_day_id text`, `business_id text`, `micro_entrepreneur_id text`, `csp_code text`, `name text`, `mobile text`, `branch_name text`, `scheme_name text`, `call_id text`, `status text`, `detail text`, `batch_id text`, `planned_at integer`, `claimed_at integer`, `handed_at integer`, `result text`, `result_at integer`, `lookup_token text`, `lookup_expires_at integer`, `briefing text`, `briefing_at integer`

### `login_day_call_question`
`id* text`, `call_row_id text`, `asked_at integer`, `question text`, `understood integer`, `answer text`

### `rm_daily_plan`
`id* text`, `business_id text`, `plan_date text`, `rm_name text`, `external_ref text`, `micro_entrepreneur_id text`, `csp_name text`, `phone text`, `rank integer`, `priority text`, `daily_target_txns real`, `daily_target_inr real`, `recoverable_inr real`, `reasons text`, `talk_points text`, `opening_line text`, `status text`, `note text`, `outcome_at integer`, `generated_at integer`

### `rm_day_target`
`business_id* text`, `plan_date* text`, `rm_name* text`, `is_working_day integer`, `day_note text`, `working_days_in_month integer`, `working_days_left integer`, `monthly_target_inr real`, `monthly_target_txns real`, `mtd_txns real`, `est_mtd_inr real`, `daily_target_txns real`, `daily_target_inr real`, `csp_count integer`, `calls_planned integer`, `potential_inr real`, `generated_at integer`, `decisions text`

### `rm_plan_decision`
`business_id* text`, `plan_date* text`, `external_ref* text`, `rm_name text`, `decision text`, `kind text`, `reason text`, `recoverable_inr real`, `decided_at integer`

### `rm_plan_run`
`id* text`, `business_id text`, `plan_date text`, `trigger text`, `started_at integer`, `finished_at integer`, `status text`, `rms integer`, `calls integer`, `error text`

## Watchdog

The always-on checker.

### `ops_finding`
`id* text`, `business_id text`, `check_key text`, `severity text`, `title text`, `detail text`, `first_seen_at integer`, `last_seen_at integer`, `resolved_at integer`

### `ops_watchdog_run`
`id* text`, `started_at integer`, `finished_at integer`, `checks_run integer`, `open_critical integer`, `open_warning integer`, `source_db_state text`, `error text`

## Workspace (the chat)

The per-business Claude-style chat, its proposals, attachments and invitations.

### `workspace_artifact`
`id* text`, `session_id text`, `business_id text`, `title text`, `kind text`, `content text`, `created_by text`, `created_at integer`

### `workspace_attachment`
`id* text`, `session_id text`, `message_id text`, `name text`, `mime text`, `size integer`, `data blob`, `created_by text`, `created_at integer`

### `workspace_guest_invite`
`id* text`, `session_id text`, `business_id text`, `email text`, `access text`, `token_hash text`, `created_by text`, `created_at integer`, `expires_at integer`, `revoked_at integer`, `last_used_at integer`

### `workspace_invite_email`
`id* text`, `session_id text`, `to_email text`, `name text`, `subject text`, `message text`, `status text`, `detail text`, `created_by text`, `created_at integer`, `claimed_at integer`, `finished_at integer`, `cta_url text`, `cta_text text`

### `workspace_member`
`session_id* text`, `user_id* text`, `added_by text`, `added_at integer`, `access text`

### `workspace_message`
`id* text`, `session_id text`, `role text`, `user_id text`, `text text`, `created_at integer`

### `workspace_proposal`
`id* text`, `session_id text`, `run_id text`, `action text`, `args text`, `summary text`, `status text`, `result text`, `decided_by text`, `decided_at integer`, `created_at integer`

### `workspace_run`
`id* text`, `session_id text`, `status text`, `started_by text`, `started_at integer`, `finished_at integer`, `error text`

### `workspace_session`
`id* text`, `business_id text`, `title text`, `created_by text`, `created_at integer`, `updated_at integer`

### `workspace_step`
`id* text`, `run_id text`, `seq integer`, `kind text`, `title text`, `detail text`, `status text`, `started_at integer`, `ended_at integer`

## Dashboard

Saved dashboard segments.

### `dashboard_segment`
`id* text`, `business_id text`, `name text`, `owner_id text`, `visibility text`, `filter_business_ids text`, `filter_goal_types text`, `filter_channels text`, `filter_pace_status text`, `filter_plan_status text`, `filter_tags text`, `filter_date_range text`, `sort text`, `created_at integer`, `created_by text`, `updated_at integer`, `updated_by text`, `deleted_at integer`

Links: business_id → business

