-- +goose Up
ALTER TABLE clients ADD COLUMN contact_version bigint NOT NULL DEFAULT 1;
ALTER TABLE bonus_journal ADD COLUMN reason text,
    ADD COLUMN request_id uuid,
    ADD CONSTRAINT bonus_journal_manual_fields CHECK (
        kind NOT IN ('manual_credit','manual_debit') OR
        (client_id IS NOT NULL AND sale_id IS NULL AND author_id IS NOT NULL AND request_id IS NOT NULL
         AND reason IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 1000
         AND ((kind='manual_credit' AND amount>0) OR (kind='manual_debit' AND amount<0)))
    );
CREATE UNIQUE INDEX bonus_journal_manual_request ON bonus_journal(request_id) WHERE request_id IS NOT NULL;

-- +goose Down
-- Preserve reasons and request keys if manual entries have already been posted.
-- +goose StatementBegin
DO $$ BEGIN
    IF EXISTS (SELECT FROM bonus_journal WHERE request_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot remove manual bonus history';
    END IF;
END $$;
-- +goose StatementEnd
DROP INDEX bonus_journal_manual_request;
ALTER TABLE bonus_journal DROP CONSTRAINT bonus_journal_manual_fields, DROP COLUMN request_id, DROP COLUMN reason;
ALTER TABLE clients DROP COLUMN contact_version;
