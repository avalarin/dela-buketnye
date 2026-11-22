-- +goose Up
CREATE TABLE recipes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    fee bigint NOT NULL CHECK (fee >= 0),
    components jsonb NOT NULL
);

CREATE TABLE commerce_requests (
    id uuid PRIMARY KEY,
    author_id bigint NOT NULL REFERENCES users(id),
    action text NOT NULL,
    payload jsonb NOT NULL,
    result_id bigint NOT NULL DEFAULT 0
);

CREATE TABLE bouquets (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipe_id bigint REFERENCES recipes(id),
    name text NOT NULL,
    price bigint NOT NULL CHECK (price >= 0),
    cost bigint NOT NULL CHECK (cost >= 0),
    fee bigint NOT NULL CHECK (fee >= 0),
    recommendation bigint NOT NULL CHECK (recommendation >= 0),
    components jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('display','sold','dismantled','discarded')),
    author_id bigint NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sales (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    shop_id boolean NOT NULL DEFAULT true REFERENCES shop(singleton),
    payment text NOT NULL CHECK (payment IN ('kaspi','card','cash')),
    total bigint NOT NULL CHECK (total >= 0),
    cost bigint NOT NULL CHECK (cost >= 0),
    lines jsonb NOT NULL,
    discount bigint NOT NULL DEFAULT 0,
    version integer NOT NULL DEFAULT 1,
    author_id bigint NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sale_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sale_id bigint NOT NULL REFERENCES sales(id),
    request_id uuid NOT NULL UNIQUE REFERENCES commerce_requests(id),
    kind text NOT NULL CHECK (kind IN ('payment','return','adjustment')),
    author_id bigint NOT NULL REFERENCES users(id),
    delta bigint NOT NULL,
    details jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sale_events_sale ON sale_events(sale_id,id);

CREATE TABLE bouquet_movements (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    bouquet_id bigint NOT NULL REFERENCES bouquets(id),
    request_id uuid NOT NULL REFERENCES commerce_requests(id),
    quantity integer NOT NULL CHECK (quantity IN (-1,1)),
    reason text NOT NULL,
    author_id bigint NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE stock_movements ADD COLUMN commerce_id uuid REFERENCES commerce_requests(id);
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
    CHECK (reason IN ('receipt','wilt','damage','spoilage','shortage','other',
                      'assembly','sale','return','dismantle','bouquet_loss'));

-- +goose Down
UPDATE stock_movements SET reason='other' WHERE commerce_id IS NOT NULL;
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
    CHECK (reason IN ('receipt','wilt','damage','spoilage','shortage','other'));
ALTER TABLE stock_movements DROP COLUMN commerce_id;
DROP TABLE bouquet_movements, sale_events, sales, bouquets, commerce_requests, recipes;
