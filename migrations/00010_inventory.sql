-- +goose Up
CREATE TABLE inventory_checks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_id uuid NOT NULL UNIQUE,
    author_id bigint NOT NULL REFERENCES users(id),
    reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE stock_movements ADD COLUMN inventory_id bigint REFERENCES inventory_checks(id);
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN
 ('receipt','wilt','damage','spoilage','shortage','other','assembly','sale','return','dismantle','bouquet_loss',
  'inventory_surplus','inventory_shortage','inventory_revalue_in','inventory_revalue_out'));
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT FROM inventory_checks) THEN RAISE EXCEPTION 'Cannot remove posted inventory checks'; END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN
 ('receipt','wilt','damage','spoilage','shortage','other','assembly','sale','return','dismantle','bouquet_loss'));
ALTER TABLE stock_movements DROP COLUMN inventory_id;
DROP TABLE inventory_checks;
