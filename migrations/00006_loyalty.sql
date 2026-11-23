-- +goose Up
CREATE TABLE clients (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    phone text NOT NULL UNIQUE,
    name text NOT NULL,
    debt bigint NOT NULL DEFAULT 0 CHECK (debt >= 0)
);

CREATE TABLE loyalty_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    earn_percent integer NOT NULL DEFAULT 0 CHECK (earn_percent BETWEEN 0 AND 100),
    spend_percent integer NOT NULL DEFAULT 0 CHECK (spend_percent BETWEEN 0 AND 100),
    expiry_days integer CHECK (expiry_days BETWEEN 1 AND 36500)
);
INSERT INTO loyalty_settings DEFAULT VALUES;

ALTER TABLE sales ADD COLUMN client_id bigint REFERENCES clients(id),
    ADD COLUMN bonus_spent bigint NOT NULL DEFAULT 0,
    ADD COLUMN bonus_earned bigint NOT NULL DEFAULT 0,
    ADD COLUMN bonus_remaining bigint NOT NULL DEFAULT 0,
    ADD COLUMN earned_remaining bigint NOT NULL DEFAULT 0,
    ADD COLUMN earn_percent integer NOT NULL DEFAULT 0;
CREATE INDEX sales_client ON sales(client_id,id);

CREATE TABLE bonus_lots (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id bigint NOT NULL REFERENCES clients(id),
    earned_sale bigint NOT NULL REFERENCES sales(id),
    remaining bigint NOT NULL CHECK (remaining >= 0),
    expired bigint NOT NULL DEFAULT 0 CHECK (expired >= 0),
    expires_at timestamptz
);
CREATE INDEX bonus_lots_client ON bonus_lots(client_id,expires_at,id);
CREATE INDEX bonus_lots_expiry ON bonus_lots(expires_at) WHERE remaining > 0;
CREATE INDEX bonus_lots_sale ON bonus_lots(earned_sale);

CREATE TABLE bonus_spends (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sale_id bigint NOT NULL REFERENCES sales(id),
    lot_id bigint NOT NULL REFERENCES bonus_lots(id),
    remaining bigint NOT NULL CHECK (remaining >= 0),
    expires_at timestamptz
);
CREATE INDEX bonus_spends_sale ON bonus_spends(sale_id,id);

CREATE TABLE bonus_journal (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id bigint REFERENCES clients(id),
    sale_id bigint REFERENCES sales(id),
    author_id bigint REFERENCES users(id),
    kind text NOT NULL,
    amount bigint NOT NULL,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bonus_journal_client ON bonus_journal(client_id,id);

-- +goose Down
DROP TABLE bonus_journal, bonus_spends, bonus_lots;
ALTER TABLE sales DROP COLUMN client_id, DROP COLUMN bonus_spent, DROP COLUMN bonus_earned,
    DROP COLUMN bonus_remaining, DROP COLUMN earned_remaining, DROP COLUMN earn_percent;
DROP TABLE loyalty_settings, clients;
