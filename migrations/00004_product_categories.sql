-- +goose Up
CREATE TABLE product_categories (
    id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120)
);
CREATE UNIQUE INDEX product_categories_name ON product_categories (lower(name));
INSERT INTO product_categories (id, name) VALUES
    ('flower', 'Цветы'), ('packaging', 'Упаковка'), ('other', 'Прочее');

ALTER TABLE products DROP CONSTRAINT products_category_check,
    ADD CONSTRAINT products_category_fkey FOREIGN KEY (category) REFERENCES product_categories(id);
CREATE INDEX products_category ON products(category);

-- +goose Down
ALTER TABLE products DROP CONSTRAINT products_category_fkey,
    ADD CONSTRAINT products_category_check CHECK (category IN ('flower','packaging','other'));
DROP INDEX products_category;
DROP TABLE product_categories;
