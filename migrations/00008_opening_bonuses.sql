-- +goose Up
ALTER TABLE bonus_lots ALTER COLUMN earned_sale DROP NOT NULL;
CREATE UNIQUE INDEX bonus_journal_opening_balance ON bonus_journal(client_id) WHERE kind='opening_balance';

-- +goose Down
ALTER TABLE bonus_lots ALTER COLUMN earned_sale SET NOT NULL;
DROP INDEX bonus_journal_opening_balance;
