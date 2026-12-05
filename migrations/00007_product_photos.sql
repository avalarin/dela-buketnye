-- +goose Up
ALTER TABLE products ADD COLUMN photo_key text;

CREATE TABLE product_photos (
    product_id bigint PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    media_type text NOT NULL CHECK (media_type IN ('image/jpeg','image/png')),
    content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304)
);

-- +goose Down
DROP TABLE product_photos;
ALTER TABLE products DROP COLUMN photo_key;
