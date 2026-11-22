-- +goose Up
CREATE TABLE operations (
    name text PRIMARY KEY,
    last_success timestamptz NOT NULL
);

-- +goose Down
DROP TABLE operations;
