ALTER TABLE `spaces` RENAME COLUMN `round` TO `iteration`;--> statement-breakpoint
UPDATE `spaces` SET `phase` = CASE `phase` WHEN 'Plan' THEN 'Scope' WHEN 'Implement' THEN 'Build' WHEN 'Review' THEN 'Inspect' WHEN 'Draft PR' THEN 'Open PR' WHEN 'Verify' THEN 'Confirm' WHEN 'Hand-off' THEN 'Wrap up' ELSE `phase` END WHERE `workflow_id` IS NULL OR `workflow_id` = 'ship-draft-pr';--> statement-breakpoint
UPDATE `verify_runs` SET `kind` = 'evidence' WHERE `kind` = 'proofs';--> statement-breakpoint
UPDATE OR IGNORE `settings` SET `key` = 'requirements.review' WHERE `key` = 'gates.review';--> statement-breakpoint
UPDATE OR IGNORE `settings` SET `key` = 'requirements.wrapUpNote' WHERE `key` = 'gates.handoffComment';--> statement-breakpoint
UPDATE OR IGNORE `settings` SET `key` = 'prs.evidence' WHERE `key` = 'prs.proofs';--> statement-breakpoint
UPDATE OR IGNORE `settings` SET `key` = 'prompts.wrapUp' WHERE `key` = 'prompts.handoff';--> statement-breakpoint
DELETE FROM `settings` WHERE `key` IN ('gates.review', 'gates.handoffComment', 'prs.proofs', 'prompts.handoff');--> statement-breakpoint
UPDATE `events` SET `type` = 'space.iteration_started', `data` = json_set(json_remove(`data`, '$.round'), '$.iteration', json_extract(`data`, '$.round')) WHERE `type` = 'space.round_started';--> statement-breakpoint
UPDATE `events` SET `type` = 'workflow.requirement_approved' WHERE `type` = 'workflow.gate_approved';--> statement-breakpoint
UPDATE `events` SET `type` = 'pr.wrap_up_posted' WHERE `type` = 'pr.handoff_commented';--> statement-breakpoint
UPDATE `pull_requests` SET `data` = json_set(json_remove(`data`, '$.round'), '$.iteration', json_extract(`data`, '$.round')) WHERE json_extract(`data`, '$.round') IS NOT NULL;--> statement-breakpoint
UPDATE `pull_requests` SET `data` = json_set(json_remove(`data`, '$.handoffAt'), '$.wrapUpAt', json_extract(`data`, '$.handoffAt')) WHERE json_extract(`data`, '$.handoffAt') IS NOT NULL;--> statement-breakpoint
UPDATE `outbox` SET `kind` = 'wrap_up_note', `key` = replace(`key`, 'handoff_comment:', 'wrap_up_note:') WHERE `kind` = 'handoff_comment';--> statement-breakpoint
UPDATE `inbox_items` SET `kind` = 'wrap_up' WHERE `kind` = 'handoff';--> statement-breakpoint
UPDATE `space_workflows` SET `data` = replace(replace(replace(replace(`data`, '"handoff_comment', '"wrap_up_note'), '"handoff"', '"wrap_up"'), '"pr_proofs"', '"pr_evidence"'), 'proofs_todo:', 'evidence_todo:');--> statement-breakpoint
UPDATE `workflows` SET `yaml` = replace(replace(replace(`yaml`, 'gates:', 'requirements:'), 'pr_proofs', 'pr_evidence'), 'handoff_comment', 'wrap_up_note');
