-- +goose Up
ALTER TABLE shop ADD COLUMN markup numeric(9,4) NOT NULL DEFAULT 0 CHECK (markup BETWEEN -100 AND 10000);

CREATE TABLE products (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    category text NOT NULL CHECK (category IN ('flower','packaging','other')),
    retail bigint NOT NULL DEFAULT 0 CHECK (retail >= 0),
    markup numeric(9,4) CHECK (markup BETWEEN -100 AND 10000)
);

CREATE TABLE receipts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reference text NOT NULL,
    received date NOT NULL,
    created_by bigint NOT NULL REFERENCES users(id),
    posted_at timestamptz,
    posted_by bigint REFERENCES users(id),
    version integer NOT NULL DEFAULT 1
);

CREATE TABLE receipt_lines (
    receipt_id bigint NOT NULL REFERENCES receipts(id),
    product_id bigint NOT NULL REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    cost bigint NOT NULL CHECK (cost >= 0),
    retail bigint NOT NULL CHECK (retail >= 0),
    previous_retail bigint NOT NULL CHECK (previous_retail >= 0),
    keep_price boolean NOT NULL,
    markup numeric(9,4),
    PRIMARY KEY (receipt_id, product_id)
);

CREATE TABLE batches (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    receipt_id bigint NOT NULL,
    product_id bigint NOT NULL,
    remaining integer NOT NULL CHECK (remaining >= 0),
    UNIQUE (receipt_id, product_id),
    FOREIGN KEY (receipt_id, product_id) REFERENCES receipt_lines(receipt_id, product_id)
);

CREATE INDEX batches_product ON batches(product_id);


CREATE TABLE stock_movements (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id bigint NOT NULL REFERENCES batches(id),
    quantity integer NOT NULL CHECK (quantity <> 0),
    reason text NOT NULL CHECK (reason IN ('receipt','wilt','damage','spoilage','shortage','other')),
    comment text NOT NULL DEFAULT '',
    author_id bigint NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    request_id uuid UNIQUE
);
CREATE INDEX stock_movements_batch ON stock_movements(batch_id);

CREATE TABLE writeoff_photos (
    movement_id bigint PRIMARY KEY REFERENCES stock_movements(id),
    media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png')),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304)
);

-- +goose Down
DROP TABLE writeoff_photos, stock_movements, batches, receipt_lines, receipts, products;
ALTER TABLE shop DROP COLUMN markup;
