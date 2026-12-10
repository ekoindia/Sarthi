# TARA database: what is in it

Generated from the live database on 2026-11-04. 127 tables. Row counts only; no personal data is listed here.

The file is a single SQLite database, `app.db`, in WAL mode. On the server: `/home/shumit/ORCH_NEW/repo/data/app.db` (mounted in the container as `/app/data/app.db`).

## Contents

| Group | Tables | What it holds |
|---|---|---|
| agent | 13 | Agents: plans, evaluations, feedback, chat |
| csp | 13 | CSP weekly focus, branches, inactivity actions |
| workspace | 10 | Workspace chat, members, invites |
| src | 7 | Bank source copies (daily, monthly, commission) |
| sheet | 6 | Sheet sync from your sheets |
| job | 5 | Background jobs and their runs |
| area | 4 | Area watch: weather, bank strikes, news |
| campaign | 4 | Login Day calling campaigns |
| forecast | 4 | Commission forecasts |
| org | 4 | Organisation hierarchy (circle, RBO, branch, RM) |
| rm | 4 | RM daily call plans and targets |
| business | 3 | Businesses and settings |
| growth | 3 | Growth and decline scoring |
| opportunity | 3 | Revenue opportunities |
| commission | 2 | Uploaded real commission sheets |
| contact | 2 | Consent and contact log |
| context | 2 | Instructions and knowledge |
| daily | 2 |  |
| goal | 2 | Goals and targets |
| import | 2 |  |
| me | 2 |  |
| ops | 2 | Watchdog findings |
| product | 2 | Product activity |
| progress | 2 | Progress events |
| source | 2 | Source sync issues |
| user | 2 |  |
|  | 1 |  |
| activity | 1 |  |
| app | 1 |  |
| dashboard | 1 |  |
| data | 1 |  |
| external | 1 |  |
| feed | 1 |  |
| focus | 1 |  |
| impact | 1 |  |
| login | 1 |  |
| message | 1 |  |
| micro | 1 |  |
| node | 1 |  |
| nudge | 1 |  |
| orders | 1 |  |
| outbox | 1 |  |
| retention | 1 |  |
| voice | 1 |  |
| whatsapp | 1 |  |
| working | 1 |  |

## agent: Agents: plans, evaluations, feedback, chat

### agent_chat  (30 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required |
| agent_key | TEXT | required |
| role | TEXT | required |
| body | TEXT | required |
| created_by | TEXT |  |
| created_at | INTEGER | required |

### agent_chat_decision  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| agent_key | TEXT | required |
| node_name | TEXT |  |
| message | TEXT | required |
| source | TEXT | required |
| action | TEXT |  |
| product | TEXT |  |
| until_date | TEXT |  |
| reason | TEXT |  |
| latency_ms | INTEGER |  |
| error | TEXT |  |
| instruction_id | TEXT | links to context_item.id |
| created_by | TEXT |  |
| created_at | INTEGER | required |

### agent_eval_node  (23,417 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| as_of | TEXT | primary key, required |
| level | TEXT | primary key, required |
| node_key | TEXT | primary key, required |
| node_name | TEXT | required |
| parent_key | TEXT |  |
| csps | INTEGER | required |
| sent | INTEGER | required |
| failed | INTEGER | required |
| matured | INTEGER | required |
| acted | INTEGER | required |
| base_windows | INTEGER | required |
| base_acted | INTEGER | required |

### agent_eval_run  (28 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| as_of | TEXT | required |
| trigger | TEXT | required |
| status | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| duration_ms | INTEGER |  |
| csps | INTEGER |  |
| messages | INTEGER |  |
| error | TEXT |  |

### agent_eval_version  (137 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| as_of | TEXT | primary key, required |
| template | TEXT | primary key, required |
| sent | INTEGER | required |
| failed | INTEGER | required |
| matured | INTEGER | required |
| acted | INTEGER | required |

### agent_feed  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| message | TEXT | required |
| created_by | TEXT |  |
| created_at | INTEGER | required |
| content_type | TEXT | required |
| media_ref | TEXT |  |
| verbatim | INTEGER | required |
| send_together | INTEGER | required |
| mode | TEXT | required |

### agent_feed_target  (0 rows)

| Column | Type | Notes |
|---|---|---|
| feed_id | TEXT | primary key, required, links to agent_feed.id |
| micro_entrepreneur_id | TEXT | primary key, required, links to micro_entrepreneur.id |
| external_ref | TEXT |  |
| csp_name | TEXT |  |
| rm_name | TEXT |  |
| phone | TEXT |  |
| status | TEXT | required |
| handed_off_at | INTEGER |  |

### agent_feedback  (17,176 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| scope | TEXT | required |
| agent_plan_id | TEXT | links to agent_plan.id |
| goal_id | TEXT | links to goal.id |
| micro_entrepreneur_id | TEXT | links to micro_entrepreneur.id |
| segment_key | TEXT |  |
| instruction | TEXT | required |
| directive_type | TEXT | required |
| effective_from | TEXT | required |
| effective_until | TEXT |  |
| status | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

### agent_feedback_applied_plan  (33,836 rows)

| Column | Type | Notes |
|---|---|---|
| agent_feedback_id | TEXT | primary key, required, links to agent_feedback.id |
| agent_plan_id | TEXT | primary key, required, links to agent_plan.id |
| applied_at | INTEGER | required |

### agent_input  (9,597 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| context_item_id | TEXT | required, links to context_item.id |
| node_id | TEXT | required, links to org_node.id |
| received_from_node_id | TEXT | links to org_node.id |
| depth | INTEGER | required |
| csp_count | INTEGER | required |
| note | TEXT | required |
| created_at | INTEGER | required |

### agent_insight_knowledge  (39,726 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| product_activity_id | TEXT | required, links to product_activity.id |
| insight_run_id | TEXT | required, links to agent_insight_run.id |
| assessment | TEXT | required |
| severity | TEXT | required |
| recommendation_instruction | TEXT |  |
| recommendation_directive_type | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| scenario | TEXT |  |
| evidence | TEXT |  |
| also_json | TEXT |  |

### agent_insight_run  (20,711 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| run_at | INTEGER | required |
| status | TEXT | required |
| summary_json | TEXT | required |
| raw_output | TEXT |  |
| recommendations_json | TEXT |  |
| feedback_ids_json | TEXT |  |
| error | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |

### agent_plan  (1,93,086 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| goal_id | TEXT | required, links to goal.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| version | INTEGER | required |
| status | TEXT | required |
| planned_for | TEXT | required |
| rationale | TEXT | required |
| recommended_channel | TEXT | required |
| nudge_count_in_window | INTEGER | required |
| is_new_since_review | INTEGER | required |
| acknowledged_by | TEXT |  |
| acknowledged_at | INTEGER |  |
| acknowledged_version | INTEGER |  |
| superseded_by | TEXT | links to agent_plan.id |
| last_planned_at | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| grounded_in | TEXT |  |
| is_generic_fallback | INTEGER | required |
| withheld_reason | TEXT |  |

## csp: CSP weekly focus, branches, inactivity actions

### csp_branch  (565 rows)

| Column | Type | Notes |
|---|---|---|
| external_ref | TEXT | primary key |
| csp_name | TEXT |  |
| branch_code | TEXT |  |
| branch_name | TEXT |  |
| district | TEXT |  |
| state | TEXT |  |
| rbo | TEXT |  |
| lho | TEXT |  |
| lho_source | TEXT |  |
| rbo_source | TEXT |  |

### csp_focus_digest_action  (20,399 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| day_key | TEXT | required |
| focus_product | TEXT | required |
| action | TEXT | required |
| detail | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| variant_key | TEXT |  |
| progress_value_at_send | INTEGER |  |

### csp_focus_output  (84,720 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| plan_id | TEXT | links to csp_focus_plan.id |
| csp_code | TEXT | required |
| audience | TEXT | required |
| channel | TEXT | required |
| recipient | TEXT |  |
| template_id | TEXT |  |
| send_at | INTEGER |  |
| status | TEXT | required |
| nudge_id | TEXT | links to nudge.id |
| logic | TEXT | required |
| because | TEXT | required |
| context_item_ids | TEXT |  |
| feed_id | TEXT | links to agent_feed.id |
| operator | TEXT |  |
| created_at | INTEGER | required |

### csp_focus_plan  (21,114 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| version | INTEGER | required |
| status | TEXT | required |
| planned_for | TEXT | required |
| focus_goal_id | TEXT | links to goal.id |
| focus_reason | TEXT |  |
| rationale | TEXT | required |
| considered | TEXT | required |
| acknowledged_by | TEXT |  |
| acknowledged_at | INTEGER |  |
| acknowledged_version | INTEGER |  |
| superseded_by | TEXT | links to csp_focus_plan.id |
| last_planned_at | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |

### csp_inactivity_action  (1,278 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| checkpoint_days | INTEGER | required |
| days_inactive | INTEGER | required |
| action | TEXT | required |
| detail | TEXT |  |
| escalated | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |

### csp_inactivity_escalation  (1,095 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| checkpoint_days | INTEGER | required |
| escalated_to | TEXT | required |
| contact_name | TEXT |  |
| contact_email | TEXT |  |
| action | TEXT | required |
| detail | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |

### csp_inactivity_state  (513 rows)

| Column | Type | Notes |
|---|---|---|
| micro_entrepreneur_id | TEXT | primary key, links to micro_entrepreneur.id |
| business_id | TEXT | required, links to business.id |
| last_checkpoint_days | INTEGER |  |
| updated_at | INTEGER | required |

### csp_month_plan  (1,080 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| month | TEXT | primary key, required |
| csp_code | TEXT | primary key, required |
| rm_name | TEXT |  |
| usual_inr | REAL | required |
| share_inr | REAL | required |
| rps | REAL | required |
| target_txns | REAL | required |
| mtd_txns | INTEGER | required |
| mtd_source | TEXT | required |
| days_left | INTEGER | required |
| per_day_txns | INTEGER | required |
| basis | TEXT | required |
| generated_at | INTEGER | required |

### csp_org  (555 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| csp_code | TEXT | primary key, required |
| micro_entrepreneur_id | TEXT | links to micro_entrepreneur.id |
| circle_id | TEXT | links to org_node.id |
| rbo_id | TEXT | links to org_node.id |
| branch_id | TEXT | links to org_node.id |
| ao_id | TEXT | links to org_node.id |
| rm_id | TEXT | links to org_node.id |
| dc_id | TEXT | links to org_node.id |
| district_id | TEXT | links to org_node.id |
| state_id | TEXT | links to org_node.id |
| rbo_source | TEXT | required |
| synced_at | INTEGER | required |

### csp_product_agent  (3,268 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| csp_code | TEXT | primary key, required |
| goal_id | TEXT | primary key, required, links to goal.id |
| product | TEXT | required |
| pace_status | TEXT |  |
| progress | REAL |  |
| target | REAL |  |
| gap | REAL |  |
| plan | TEXT |  |
| insight | TEXT | required |
| is_focus | INTEGER | required |
| updated_at | INTEGER | required |

### csp_rural_commission_action  (515 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| month_key | TEXT | required |
| phase | TEXT | required |
| login_days | INTEGER | required |
| login_target | INTEGER | required |
| txn_count | INTEGER | required |
| txn_target | INTEGER | required |
| eligible | INTEGER | required |
| action | TEXT | required |
| detail | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |

### csp_sheet_snapshot  (540 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| external_ref | TEXT | primary key, required |
| micro_entrepreneur_id | TEXT | links to micro_entrepreneur.id |
| data | TEXT | required |
| field_count | INTEGER | required |
| synced_at | INTEGER | required |

### csp_sheet_snapshot_run  (152 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| row_count | INTEGER |  |
| column_count | INTEGER |  |
| error | TEXT |  |

## workspace: Workspace chat, members, invites

### workspace_artifact  (2 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| business_id | TEXT | links to business.id |
| title | TEXT | required |
| kind | TEXT | required |
| content | TEXT | required |
| created_by | TEXT | required |
| created_at | INTEGER | required |

### workspace_attachment  (2 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| message_id | TEXT | required, links to workspace_message.id |
| name | TEXT | required |
| mime | TEXT | required |
| size | INTEGER | required |
| data | BLOB | required |
| created_by | TEXT |  |
| created_at | INTEGER | required |

### workspace_guest_invite  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| business_id | TEXT | required, links to business.id |
| email | TEXT | required |
| access | TEXT | required |
| token_hash | TEXT | required |
| created_by | TEXT | required |
| created_at | INTEGER | required |
| expires_at | INTEGER | required |
| revoked_at | INTEGER |  |
| last_used_at | INTEGER |  |

### workspace_invite_email  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| to_email | TEXT | required |
| name | TEXT | required |
| subject | TEXT | required |
| message | TEXT | required |
| status | TEXT | required |
| detail | TEXT |  |
| created_by | TEXT | required |
| created_at | INTEGER | required |
| claimed_at | INTEGER |  |
| finished_at | INTEGER |  |
| cta_url | TEXT |  |
| cta_text | TEXT |  |

### workspace_member  (0 rows)

| Column | Type | Notes |
|---|---|---|
| session_id | TEXT | primary key, required, links to workspace_session.id |
| user_id | TEXT | primary key, required |
| added_by | TEXT | required |
| added_at | INTEGER | required |
| access | TEXT | required |

### workspace_message  (62 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| role | TEXT | required |
| user_id | TEXT |  |
| text | TEXT | required |
| created_at | INTEGER | required |

### workspace_proposal  (4 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| run_id | TEXT | links to workspace_run.id |
| action | TEXT | required |
| args | TEXT | required |
| summary | TEXT | required |
| status | TEXT | required |
| result | TEXT |  |
| decided_by | TEXT |  |
| decided_at | INTEGER |  |
| created_at | INTEGER | required |

### workspace_run  (29 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| session_id | TEXT | required, links to workspace_session.id |
| status | TEXT | required |
| started_by | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| error | TEXT |  |

### workspace_session  (9 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| title | TEXT | required |
| created_by | TEXT | required |
| created_at | INTEGER | required |
| updated_at | INTEGER | required |

### workspace_step  (205 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| run_id | TEXT | required, links to workspace_run.id |
| seq | INTEGER | required |
| kind | TEXT | required |
| title | TEXT | required |
| detail | TEXT |  |
| status | TEXT | required |
| started_at | INTEGER | required |
| ended_at | INTEGER |  |

## src: Bank source copies (daily, monthly, commission)

### src_bc_payment  (3,164 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| month | TEXT | primary key, required |
| total_comm | REAL |  |
| payable_to_csp | REAL |  |
| csp_paid | TEXT |  |
| penalty | REAL |  |
| pay_issue | TEXT |  |

### src_bc_product  (45,802 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| month | TEXT | primary key, required |
| product | TEXT | primary key, required |
| txns | INTEGER |  |
| commission | REAL |  |

### src_csp  (542 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| name | TEXT |  |
| category | TEXT |  |
| rm_name | TEXT |  |
| district | TEXT |  |
| branch_code | TEXT |  |
| branch_name | TEXT |  |
| state | TEXT |  |
| mobile | TEXT |  |
| circle | TEXT |  |
| synced_at | INTEGER | required |

### src_daily  (68,002 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| date | TEXT | primary key, required |
| pmjjby | INTEGER | required |
| pmsby | INTEGER | required |
| pmjdy | INTEGER | required |
| apy | INTEGER | required |
| passbook | INTEGER | required |
| txn_count | INTEGER | required |
| txn_gtv | REAL | required |
| matm | INTEGER | required |

### src_month_actual  (3,770 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| month | TEXT | primary key, required |
| pmjjby | INTEGER |  |
| pmsby | INTEGER |  |
| pmjdy | INTEGER |  |
| apy | INTEGER |  |
| passbook | INTEGER |  |
| rd | INTEGER |  |
| fd | INTEGER |  |
| matm | INTEGER |  |
| txn_count | INTEGER |  |
| txn_gtv | REAL |  |

### src_month_target  (2,686 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| month | TEXT | primary key, required |
| pmjjby | INTEGER |  |
| pmsby | INTEGER |  |
| pmjdy | INTEGER |  |
| apy | INTEGER |  |
| passbook | INTEGER |  |
| rd | INTEGER |  |
| fd | INTEGER |  |
| matm | INTEGER |  |
| comm_target | REAL |  |

### src_scheme_snapshot  (208 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| period_from | TEXT |  |
| period_to | TEXT |  |
| apy | INTEGER |  |
| pmjjby | INTEGER |  |
| pmsby | INTEGER |  |

## sheet: Sheet sync from your sheets

### sheet_call_log  (9,023 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| call_date | TEXT | primary key, required |
| status | TEXT |  |
| call_type | TEXT |  |
| call_count | INTEGER |  |
| owner | TEXT |  |
| remarks | TEXT |  |

### sheet_csp  (540 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| code | TEXT | primary key, required |
| email | TEXT |  |
| mobile | TEXT |  |
| alt_mobile | TEXT |  |
| gender | TEXT |  |
| category | TEXT |  |
| population | TEXT |  |
| terminal_status | TEXT |  |
| full_address | TEXT |  |
| rm_name | TEXT |  |
| rm_email | TEXT |  |
| rm_mobile | TEXT |  |
| dc_name | TEXT |  |
| dc_email | TEXT |  |
| dc_mobile | TEXT |  |
| ao_name | TEXT |  |
| ao_email | TEXT |  |
| branch_code | TEXT |  |
| branch_name | TEXT |  |
| branch_email | TEXT |  |
| rbo | TEXT |  |
| rbo_email | TEXT |  |
| circle | TEXT |  |
| lho_email | TEXT |  |
| circle_head_email | TEXT |  |
| district | TEXT |  |
| state | TEXT |  |
| matm_status | TEXT |  |
| passbook_printer_status | TEXT |  |
| gps_dongle_status | TEXT |  |
| total_accounts | INTEGER |  |
| total_balance | REAL |  |
| avg_balance | REAL |  |
| amount_to_deposit | REAL |  |
| message | TEXT |  |
| priority | TEXT |  |
| status | TEXT |  |
| remarks | TEXT |  |
| terminal_remarks | TEXT |  |
| last_login_date | TEXT |  |
| synced_at | INTEGER | required |
| csp_name | TEXT |  |
| extra | TEXT |  |

### sheet_person  (436 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| role | TEXT | primary key, required |
| name | TEXT | primary key, required |
| email | TEXT |  |
| mobile | TEXT |  |
| csp_count | INTEGER | required |
| synced_at | INTEGER | required |

### sheet_sync  (9 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| name | TEXT | required |
| enabled | INTEGER | required |
| data_source | TEXT | required |
| conditions | TEXT |  |
| identity_field | TEXT | required |
| full_name_field | TEXT |  |
| phone_field | TEXT |  |
| email_field | TEXT |  |
| product_external_ref | TEXT | required |
| product_name | TEXT | required |
| metric | TEXT | required |
| unit | TEXT | required |
| goal_type | TEXT | required |
| period | TEXT |  |
| target_value | INTEGER |  |
| target_field | TEXT |  |
| value_field | TEXT | required |
| cadence | TEXT | required |
| time_of_day | TEXT |  |
| last_run_started_at | INTEGER |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |
| product_kind | TEXT | required |
| tier_field | TEXT |  |
| geo_state_field | TEXT |  |
| rm_name_field | TEXT |  |
| dc_name_field | TEXT |  |

### sheet_sync_run  (785 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| sheet_sync_id | TEXT | required, links to sheet_sync.id |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| matched_count | INTEGER |  |
| created_me_count | INTEGER |  |
| updated_me_count | INTEGER |  |
| created_goal_count | INTEGER |  |
| recorded_count | INTEGER |  |
| error | TEXT |  |

### sheet_sync_run_detail  (3,52,323 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| sheet_sync_run_id | TEXT | required, links to sheet_sync_run.id |
| recipient_label | TEXT |  |
| status | TEXT | required |
| error | TEXT |  |
| created_at | INTEGER | required |

## job: Background jobs and their runs

### job  (10 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| name | TEXT | required |
| enabled | INTEGER | required |
| data_source | TEXT | required |
| conditions | TEXT | required |
| recipients | TEXT | required |
| cadence | TEXT | required |
| time_of_day | TEXT |  |
| last_run_started_at | INTEGER |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |
| guardrails | TEXT |  |

### job_recipient_state  (0 rows)

| Column | Type | Notes |
|---|---|---|
| job_id | TEXT | primary key, required, links to job.id |
| recipient_key | TEXT | primary key, required |
| channel | TEXT | primary key, required |
| nudge_count | INTEGER | required |
| last_notified_at | INTEGER |  |
| suppressed_reason | TEXT |  |
| updated_at | INTEGER | required |

### job_run  (2 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| job_id | TEXT | required, links to job.id |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| matched_count | INTEGER |  |
| error | TEXT |  |

### job_run_alert  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| job_run_id | TEXT | required, links to job_run.id |
| recipient_label | TEXT |  |
| channel | TEXT | required |
| recipient | TEXT | required |
| status | TEXT | required |
| outbox_id | TEXT |  |
| error | TEXT |  |
| skip_reason | TEXT |  |
| created_at | INTEGER | required |

### job_schedule_state  (5 rows)

| Column | Type | Notes |
|---|---|---|
| job_name | TEXT | primary key |
| last_run_started_at | INTEGER | required |
| enabled | INTEGER | required |
| cadence | TEXT | required |
| time_of_day | TEXT |  |
| updated_at | INTEGER |  |
| updated_by | TEXT |  |
| last_run_ok | INTEGER |  |
| last_run_error | TEXT |  |
| last_run_finished_at | INTEGER |  |

## area: Area watch: weather, bank strikes, news

### area_alert  (1 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| kind | TEXT | required |
| area | TEXT | required |
| status | TEXT | required |
| starts_on | TEXT | required |
| ends_on | TEXT |  |
| summary | TEXT | required |
| source_url | TEXT | required |
| found_on | TEXT | required |
| created_at | INTEGER | required |

### area_place  (117 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| district | TEXT | required |
| state | TEXT | required |
| lat | REAL |  |
| lon | REAL |  |
| csps | INTEGER | required |
| located_at | INTEGER |  |

### area_watch_run  (10 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| places | INTEGER | required |
| weather_rows | INTEGER | required |
| alerts | INTEGER | required |
| error | TEXT |  |

### area_weather  (13,004 rows)

| Column | Type | Notes |
|---|---|---|
| place_id | TEXT | primary key, required, links to area_place.id |
| date | TEXT | primary key, required |
| rain_mm | REAL |  |
| tmax | REAL |  |
| tmin | REAL |  |
| gust_kmh | REAL |  |
| code | INTEGER |  |
| flags | TEXT | required |
| is_forecast | INTEGER | required |
| fetched_at | INTEGER | required |

## campaign: Login Day calling campaigns

### campaign  (14 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| name | TEXT | required |
| circle | TEXT | required |
| dates | TEXT | required |
| apy_per_day | INTEGER | required |
| pmjjby_per_day | INTEGER | required |
| pmsby_per_day | INTEGER | required |
| channels | TEXT | required |
| status | TEXT | required |
| note | TEXT |  |
| created_by | TEXT | required |
| created_at | INTEGER | required |
| activated_at | INTEGER |  |
| cancelled_at | INTEGER |  |
| kind | TEXT | required |

### campaign_call  (1,338 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| day_id | TEXT | required, links to campaign_day.id |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| csp_code | TEXT | required |
| name | TEXT | required |
| mobile | TEXT |  |
| branch_name | TEXT |  |
| scheme_name | TEXT | required |
| call_id | TEXT | required |
| status | TEXT | required |
| detail | TEXT |  |
| batch_id | TEXT |  |
| planned_at | INTEGER | required |
| claimed_at | INTEGER |  |
| handed_at | INTEGER |  |
| result | TEXT |  |
| result_at | INTEGER |  |
| lookup_token | TEXT |  |
| lookup_expires_at | INTEGER |  |
| briefing | TEXT |  |
| briefing_at | INTEGER |  |

### campaign_call_question  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| call_row_id | TEXT | required, links to campaign_call.id |
| asked_at | INTEGER | required |
| question | TEXT | required |
| understood | INTEGER | required |
| answer | TEXT | required |

### campaign_day  (20 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| campaign_id | TEXT | required, links to campaign.id |
| date | TEXT | required |
| data_ready | INTEGER | required |
| csps | INTEGER | required |
| met_all | INTEGER | required |
| apy_done | INTEGER | required |
| pmjjby_done | INTEGER | required |
| pmsby_done | INTEGER | required |
| apy_target | INTEGER | required |
| pmjjby_target | INTEGER | required |
| pmsby_target | INTEGER | required |
| messaged | INTEGER | required |
| called | INTEGER | required |
| computed_at | INTEGER | required |
| call_status | TEXT |  |
| call_text | TEXT |  |
| login_date | TEXT |  |
| call_created_by | TEXT |  |
| call_created_at | INTEGER |  |
| call_updated_at | INTEGER |  |
| call_cancelled_at | INTEGER |  |

## forecast: Commission forecasts

### forecast_daily  (378 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| month | TEXT | primary key, required |
| as_of | TEXT | primary key, required |
| level | TEXT | primary key, required |
| node_key | TEXT | primary key, required |
| cum_txns | REAL | required |
| accrued_inr | REAL | required |
| projected_txns | REAL | required |
| projected_inr | REAL | required |
| computed_at | INTEGER | required |

### forecast_month  (12 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| month | TEXT | primary key, required |
| level | TEXT | primary key, required |
| node_key | TEXT | primary key, required |
| estimate_inr | REAL |  |
| estimated_at | INTEGER |  |
| actual_inr | REAL |  |
| error_pct | REAL |  |
| actual_at | INTEGER |  |
| model | TEXT | required |

### forecast_overlay  (1 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| month | TEXT | primary key, required |
| adjust_pct | REAL | required |
| summary | TEXT | required |
| events | TEXT | required |
| created_at | INTEGER | required |

### forecast_run  (38 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| detail | TEXT |  |
| error | TEXT |  |

## org: Organisation hierarchy (circle, RBO, branch, RM)

### org_contact  (456 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| business_id | TEXT | required, links to business.id |
| node_id | TEXT | required, links to org_node.id |
| role | TEXT | required |
| name | TEXT |  |
| email | TEXT |  |
| mobile | TEXT |  |
| source | TEXT | required |

### org_issue  (369 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| business_id | TEXT | required, links to business.id |
| kind | TEXT | required |
| code | TEXT |  |
| detail | TEXT | required |
| created_at | INTEGER | required |

### org_node  (638 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| level | TEXT | required |
| key | TEXT | required |
| name | TEXT | required |
| parent_id | TEXT | links to org_node.id |
| status | TEXT | required |
| csp_count | INTEGER | required |
| active_count | INTEGER | required |
| synced_at | INTEGER | required |

### org_path  (2,115 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | required, links to business.id |
| node_id | TEXT | primary key, required, links to org_node.id |
| ancestor_id | TEXT | primary key, required, links to org_node.id |
| depth | INTEGER | required |

## rm: RM daily call plans and targets

### rm_daily_plan  (4,110 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| plan_date | TEXT | required |
| rm_name | TEXT | required |
| external_ref | TEXT | required |
| micro_entrepreneur_id | TEXT | links to micro_entrepreneur.id |
| csp_name | TEXT | required |
| phone | TEXT |  |
| rank | INTEGER | required |
| priority | TEXT | required |
| daily_target_txns | REAL | required |
| daily_target_inr | REAL | required |
| recoverable_inr | REAL | required |
| reasons | TEXT | required |
| talk_points | TEXT | required |
| opening_line | TEXT | required |
| status | TEXT | required |
| note | TEXT |  |
| outcome_at | INTEGER |  |
| generated_at | INTEGER | required |

### rm_day_target  (98 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| plan_date | TEXT | primary key, required |
| rm_name | TEXT | primary key, required |
| is_working_day | INTEGER | required |
| day_note | TEXT |  |
| working_days_in_month | INTEGER | required |
| working_days_left | INTEGER | required |
| monthly_target_inr | REAL | required |
| monthly_target_txns | REAL | required |
| mtd_txns | REAL | required |
| est_mtd_inr | REAL | required |
| daily_target_txns | REAL | required |
| daily_target_inr | REAL | required |
| csp_count | INTEGER | required |
| calls_planned | INTEGER | required |
| potential_inr | REAL | required |
| generated_at | INTEGER | required |
| decisions | TEXT |  |

### rm_plan_decision  (13,785 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| plan_date | TEXT | primary key, required |
| external_ref | TEXT | primary key, required |
| rm_name | TEXT | required |
| decision | TEXT | required |
| kind | TEXT | required |
| reason | TEXT | required |
| recoverable_inr | REAL | required |
| decided_at | INTEGER | required |

### rm_plan_run  (51 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| plan_date | TEXT | required |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| rms | INTEGER |  |
| calls | INTEGER |  |
| error | TEXT |  |

## business: Businesses and settings

### business  (3 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| external_ref | TEXT | required |
| name | TEXT | required |
| status | TEXT | required |
| default_currency | TEXT | required |
| default_timezone | TEXT | required |
| default_locale | TEXT | required |
| contact_email | TEXT |  |
| notes | TEXT |  |
| nudge_frequency_cap | INTEGER |  |
| default_channels_allowed | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

### business_picklist_value  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| picklist_key | TEXT | required |
| value | TEXT | required |
| is_active | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

### business_setting  (0 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| key | TEXT | primary key, required |
| value | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |

## growth: Growth and decline scoring

### growth_escalation  (304 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| metric | TEXT | required |
| level | TEXT | required |
| node_key | TEXT | required |
| node_name | TEXT | required |
| rm_name | TEXT |  |
| ledger | TEXT | required |
| opened_at | INTEGER | required |
| last_seen_at | INTEGER | required |
| resolved_at | INTEGER |  |

### growth_run  (35 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| month | TEXT |  |
| rows_written | INTEGER |  |
| source_mtime | INTEGER |  |
| error | TEXT |  |

### growth_score  (5,456 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| metric | TEXT | primary key, required |
| month | TEXT | primary key, required |
| level | TEXT | primary key, required |
| node_key | TEXT | primary key, required |
| node_name | TEXT | required |
| parent_key | TEXT |  |
| rm_name | TEXT |  |
| revenue | REAL | required |
| baseline | REAL | required |
| comparator | REAL | required |
| growth_pct | REAL |  |
| delta | REAL | required |
| status | TEXT | required |
| provisional | INTEGER | required |
| rank_in_parent | INTEGER |  |
| sibling_count | INTEGER |  |
| child_count | INTEGER | required |
| computed_at | INTEGER | required |

## opportunity: Revenue opportunities

### opportunity  (150 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| as_of | TEXT | primary key, required |
| lever_key | TEXT | primary key, required |
| title | TEXT | required |
| monthly_inr | REAL | required |
| realistic_inr | REAL | required |
| realistic_note | TEXT |  |
| csp_count | INTEGER | required |
| basis | TEXT | required |
| how | TEXT | required |
| detail | TEXT |  |
| computed_at | INTEGER | required |

### opportunity_csp  (12,491 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| as_of | TEXT | primary key, required |
| lever_key | TEXT | primary key, required |
| external_ref | TEXT | primary key, required |
| monthly_inr | REAL | required |
| detail | TEXT |  |

### opportunity_run  (36 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| levers | INTEGER |  |
| error | TEXT |  |

## commission: Uploaded real commission sheets

### commission_sheet  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| month | TEXT | required |
| filename | TEXT | required |
| status | TEXT | required |
| rows | INTEGER | required |
| csps | INTEGER | required |
| total_inr | REAL | required |
| mapping | TEXT |  |
| uploaded_by | TEXT | required |
| uploaded_at | INTEGER | required |

### commission_sheet_row  (0 rows)

| Column | Type | Notes |
|---|---|---|
| sheet_id | TEXT | primary key, required, links to commission_sheet.id |
| code | TEXT | primary key, required |
| product | TEXT | primary key, required |
| commission_inr | REAL | required |

## contact: Consent and contact log

### contact_consent  (0 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| channel | TEXT | primary key, required |
| contact | TEXT | primary key, required |
| status | TEXT | required |
| reason | TEXT |  |
| source | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |

### contact_log  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| business_id | TEXT | required, links to business.id |
| recipient | TEXT | required |
| channel | TEXT | required |
| day | TEXT | required |
| output_id | TEXT | links to csp_focus_output.id |
| created_at | INTEGER | required |

## context: Instructions and knowledge

### context_item  (41,334 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| scope_node_id | TEXT | links to org_node.id |
| csp_code | TEXT |  |
| source_agent | TEXT | required |
| kind | TEXT | required |
| payload | TEXT | required |
| priority | TEXT | required |
| must_notify | TEXT |  |
| valid_from | INTEGER | required |
| valid_until | INTEGER |  |
| feed_id | TEXT | links to agent_feed.id |
| created_by | TEXT |  |
| created_at | INTEGER | required |

### context_refresh_run  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| scope | TEXT | required |
| business_id | TEXT | links to business.id |
| micro_entrepreneur_id | TEXT | links to micro_entrepreneur.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| refreshed_count | INTEGER | required |
| unchanged_count | INTEGER | required |
| failed_count | INTEGER | required |
| failed_me_ids | TEXT |  |
| triggered_by | TEXT |  |
| created_at | INTEGER | required |

## daily

### daily_plan_export  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| plan_date | TEXT | required |
| generated_at | INTEGER | required |
| status | TEXT | required |
| nudge_count | INTEGER | required |
| channel_breakdown | TEXT | required |
| md_document | TEXT | required |
| md_schema_version | TEXT | required |
| checksum | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |

### daily_plan_export_nudge  (0 rows)

| Column | Type | Notes |
|---|---|---|
| daily_plan_export_id | TEXT | primary key, required, links to daily_plan_export.id |
| nudge_id | TEXT | primary key, required, links to nudge.id |

## goal: Goals and targets

### goal  (3,289 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| external_ref | TEXT | required |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| product_activity_id | TEXT | required, links to product_activity.id |
| title | TEXT | required |
| goal_type | TEXT | required |
| metric | TEXT | required |
| target_value | INTEGER | required |
| unit | TEXT | required |
| baseline_value | INTEGER |  |
| baseline_as_of | TEXT |  |
| direction | TEXT | required |
| period | TEXT |  |
| period_anchor_day | INTEGER |  |
| recurs_until | TEXT |  |
| due_date | TEXT |  |
| starts_on | TEXT | required |
| status | TEXT | required |
| priority | TEXT |  |
| current_period_start | TEXT |  |
| current_period_end | TEXT |  |
| progress_value | INTEGER | required |
| progress_pct | INTEGER | required |
| pace_status | TEXT | required |
| progress_updated_at | INTEGER |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |
| agent_target_value | INTEGER |  |
| agent_target_effective_period | TEXT |  |

### goal_target_revision  (2,437 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| goal_id | TEXT | required, links to goal.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| decided_period_key | TEXT | required |
| previous_target | INTEGER | required |
| new_target | INTEGER | required |
| effective_period_key | TEXT | required |
| reason | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |

## import

### import_batch  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| entity_type | TEXT | required |
| file_name | TEXT | required |
| uploaded_by | TEXT | required |
| uploaded_at | INTEGER | required |
| status | TEXT | required |
| total_rows | INTEGER | required |
| valid_rows | INTEGER |  |
| failed_rows | INTEGER |  |
| committed_at | INTEGER |  |

### import_batch_row  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| import_batch_id | TEXT | required, links to import_batch.id |
| row_number | INTEGER | required |
| raw_row | TEXT | required |
| row_status | TEXT | required |
| error_reason | TEXT |  |
| diff_preview | TEXT |  |
| target_external_ref | TEXT | required |
| target_entity_id | TEXT |  |

## me

### me_context_snapshot  (0 rows)

| Column | Type | Notes |
|---|---|---|
| micro_entrepreneur_id | TEXT | primary key, links to micro_entrepreneur.id |
| business_id | TEXT | required, links to business.id |
| current_progress_reading | INTEGER |  |
| current_progress_reading_metric | TEXT |  |
| current_progress_reading_at | TEXT |  |
| prior_progress_reading | INTEGER |  |
| prior_progress_reading_at | TEXT |  |
| performance_trend_label | TEXT |  |
| latest_achievement_summary | TEXT |  |
| latest_achievement_at | TEXT |  |
| awards | TEXT |  |
| context_completeness_score | INTEGER | required |
| context_completeness_total | INTEGER | required |
| context_completeness_missing | TEXT |  |
| context_refreshed_at | INTEGER |  |
| context_refresh_status | TEXT | required |
| context_refresh_source | TEXT | required |
| context_refresh_error | TEXT |  |
| created_at | INTEGER | required |
| updated_at | INTEGER | required |

### me_tag  (5 rows)

| Column | Type | Notes |
|---|---|---|
| micro_entrepreneur_id | TEXT | primary key, required, links to micro_entrepreneur.id |
| business_id | TEXT | required, links to business.id |
| tag | TEXT | primary key, required |

## ops: Watchdog findings

### ops_finding  (92 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| check_key | TEXT | required |
| severity | TEXT | required |
| title | TEXT | required |
| detail | TEXT |  |
| first_seen_at | INTEGER | required |
| last_seen_at | INTEGER | required |
| resolved_at | INTEGER |  |
| resolution | TEXT |  |
| fix_note | TEXT |  |

### ops_watchdog_run  (8,444 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| checks_run | INTEGER |  |
| open_critical | INTEGER |  |
| open_warning | INTEGER |  |
| source_db_state | TEXT |  |
| error | TEXT |  |

## product: Product activity

### product_activity  (59 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| external_ref | TEXT | required |
| name | TEXT | required |
| kind | TEXT | required |
| default_metric | TEXT | required |
| default_unit | TEXT | required |
| description | TEXT |  |
| is_active | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

### product_agent_input  (13,341 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| csp_code | TEXT | required |
| goal_id | TEXT | required, links to goal.id |
| context_item_id | TEXT | required, links to context_item.id |
| from_node_id | TEXT | links to org_node.id |
| note | TEXT | required |
| created_at | INTEGER | required |

## progress: Progress events

### progress_event  (1,57,461 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| external_ref | TEXT |  |
| goal_id | TEXT | required, links to goal.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| occurred_on | TEXT | required |
| recorded_at | INTEGER | required |
| value | INTEGER | required |
| value_kind | TEXT | required |
| unit | TEXT | required |
| period_key | TEXT | required |
| source | TEXT | required |
| note | TEXT |  |
| superseded_at | INTEGER |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

### progress_event_correction_log  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| goal_id | TEXT | required, links to goal.id |
| superseded_event_id | TEXT | required, links to progress_event.id |
| new_event_id | TEXT | required, links to progress_event.id |
| reason | TEXT | required |
| corrected_by | TEXT | required |
| corrected_at | INTEGER | required |

## source: Source sync issues

### source_sync_issue  (648 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| run_id | TEXT | required, links to source_sync_run.id |
| business_id | TEXT | required, links to business.id |
| kind | TEXT | required |
| code | TEXT |  |
| detail | TEXT | required |
| created_at | INTEGER | required |

### source_sync_run  (22 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| status | TEXT | required |
| counts | TEXT |  |
| error | TEXT |  |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |

## user

### user  (10 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| role | TEXT | required |
| email | TEXT | required |
| password_hash | TEXT | required |
| status | TEXT | required |
| rm_name | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |

### user_audit_log  (5 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| actor_user_id | TEXT | required |
| actor_role | TEXT | required |
| target_entity_type | TEXT | required |
| target_entity_id | TEXT | required |
| action | TEXT | required |
| changes | TEXT | required |
| created_at | INTEGER | required |

## 

### _migrations  (106 rows)

| Column | Type | Notes |
|---|---|---|
| name | TEXT | primary key |
| applied_at | INTEGER | required |

## activity

### activity_log  (21 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| actor_user_id | TEXT | required |
| actor_role | TEXT | required |
| action | TEXT | required |
| summary | TEXT | required |
| detail | TEXT |  |
| created_at | INTEGER | required |

## app

### app_setting  (4 rows)

| Column | Type | Notes |
|---|---|---|
| key | TEXT | primary key |
| value | TEXT |  |
| updated_at | INTEGER | required |
| updated_by | TEXT |  |

## dashboard

### dashboard_segment  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | links to business.id |
| name | TEXT | required |
| owner_id | TEXT | required |
| visibility | TEXT | required |
| filter_business_ids | TEXT |  |
| filter_goal_types | TEXT |  |
| filter_channels | TEXT |  |
| filter_pace_status | TEXT |  |
| filter_plan_status | TEXT |  |
| filter_tags | TEXT |  |
| filter_date_range | TEXT |  |
| sort | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

## data

### data_source_credential  (1 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| key | TEXT | primary key, required |
| label | TEXT | required |
| secret_key | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |

## external

### external_send_run  (55 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| channel | TEXT | required |
| run_date | TEXT | required |
| status | TEXT | required |
| claimed | INTEGER |  |
| sent | INTEGER |  |
| failed | INTEGER |  |
| unclassified | INTEGER |  |
| detail | TEXT |  |
| started_at | INTEGER | required |
| updated_at | INTEGER | required |
| finished_at | INTEGER |  |

## feed

### feed_hop  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| business_id | TEXT | required, links to business.id |
| feed_id | TEXT | required, links to agent_feed.id |
| csp_code | TEXT | required |
| step | INTEGER | required |
| event | TEXT | required |
| level | TEXT | required |
| node_id | TEXT | links to org_node.id |
| agent_name | TEXT |  |
| detail | TEXT |  |
| at | INTEGER | required |

## focus

### focus_digest_variant_stat  (7 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| variant_key | TEXT | primary key, required |
| sent_count | INTEGER | required |
| delivered_count | INTEGER | required |
| progressed_count | INTEGER | required |
| updated_at | INTEGER | required |

## impact

### impact_daily  (40 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| as_of | TEXT | primary key, required |
| lane | TEXT | primary key, required |
| csps | INTEGER | required |
| txns_pre | INTEGER | required |
| txns_post | INTEGER | required |
| enrol_pre | INTEGER | required |
| enrol_post | INTEGER | required |
| adv_txn_pts | REAL |  |
| adv_enrol_pts | REAL |  |
| verdict | TEXT | required |
| confidence | TEXT | required |
| headline | TEXT | required |
| detail | TEXT | required |
| computed_at | INTEGER | required |

## login

### login_attempt  (1 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| account | TEXT | required |
| at | INTEGER | required |

## message

### message_hold  (0 rows)

| Column | Type | Notes |
|---|---|---|
| nudge_id | TEXT | primary key, links to nudge.id |
| business_id | TEXT | required, links to business.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| shape | TEXT |  |
| problems | TEXT | required |
| attempts | INTEGER | required |
| first_held_at | INTEGER | required |
| last_held_at | INTEGER | required |

## micro

### micro_entrepreneur  (559 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| external_ref | TEXT | required |
| full_name | TEXT | required |
| phone_e164 | TEXT |  |
| email | TEXT |  |
| whatsapp_opt_in | INTEGER | required |
| sms_opt_in | INTEGER | required |
| email_opt_in | INTEGER | required |
| call_opt_in | INTEGER | required |
| preferred_channel | TEXT |  |
| preferred_language | TEXT |  |
| status | TEXT | required |
| tenure_start | TEXT |  |
| geo_state | TEXT |  |
| geo_city | TEXT |  |
| tier | TEXT |  |
| quiet_hours | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |
| latest_achievement_summary | TEXT |  |
| latest_achievement_at | TEXT |  |
| awards | TEXT |  |
| rm_name | TEXT |  |
| dc_name | TEXT |  |

## node

### node_agent  (638 rows)

| Column | Type | Notes |
|---|---|---|
| node_id | TEXT | primary key, links to org_node.id |
| business_id | TEXT | required, links to business.id |
| name | TEXT | required |
| knowledge | TEXT |  |
| status | TEXT | required |
| created_at | INTEGER | required |
| updated_at | INTEGER | required |

## nudge

### nudge  (96,634 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| agent_plan_id | TEXT | required, links to agent_plan.id |
| goal_id | TEXT | required, links to goal.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| channel | TEXT | required |
| what | TEXT | required |
| why | TEXT | required |
| why_progress_event_id | TEXT | links to progress_event.id |
| cta | TEXT | required |
| cta_link | TEXT |  |
| scheduled_for | TEXT | required |
| send_window | TEXT |  |
| priority | TEXT | required |
| language | TEXT | required |
| status | TEXT | required |
| withheld_reason | TEXT |  |
| sent_at | INTEGER |  |
| send_error | TEXT |  |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| cited_signal | TEXT |  |
| retry_count | INTEGER | required |
| export_shape | TEXT |  |
| export_meta | TEXT |  |
| logic | TEXT |  |
| because | TEXT |  |

## orders

### orders  (0 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| user_id | INTEGER |  |
| amount_minor | INTEGER | required |
| currency | TEXT | required |
| status | TEXT | required |
| provider_ref | TEXT |  |
| created_at | INTEGER | required |
| business_id | TEXT | links to business.id |

## outbox

### outbox  (16,638 rows)

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | primary key |
| channel | TEXT | required |
| recipient | TEXT | required |
| template | TEXT | required |
| body | TEXT | required |
| status | TEXT | required |
| created_at | INTEGER | required |
| business_id | TEXT | links to business.id |

## retention

### retention_run  (2 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| trigger | TEXT | required |
| started_at | INTEGER | required |
| finished_at | INTEGER |  |
| status | TEXT | required |
| plans | INTEGER | required |
| snapshots | INTEGER | required |
| error | TEXT |  |

## voice

### voice_call_token  (0 rows)

| Column | Type | Notes |
|---|---|---|
| token | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| nudge_id | TEXT | required, links to nudge.id |
| micro_entrepreneur_id | TEXT | required, links to micro_entrepreneur.id |
| expires_at | INTEGER | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |

## whatsapp

### whatsapp_template  (8 rows)

| Column | Type | Notes |
|---|---|---|
| id | TEXT | primary key |
| business_id | TEXT | required, links to business.id |
| name | TEXT | required |
| template_id | TEXT | required |
| variables | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |
| updated_at | INTEGER | required |
| updated_by | TEXT | required |
| deleted_at | INTEGER |  |

## working

### working_holiday  (10 rows)

| Column | Type | Notes |
|---|---|---|
| business_id | TEXT | primary key, required, links to business.id |
| date | TEXT | primary key, required |
| name | TEXT | required |
| created_at | INTEGER | required |
| created_by | TEXT | required |

