-- +goose Up
CREATE TABLE users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text UNIQUE NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('superadmin', 'admin', 'seller')),
    active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX one_superadmin ON users (role) WHERE role = 'superadmin';

CREATE TABLE sessions (
    token_hash bytea PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_id ON sessions (user_id);
CREATE INDEX sessions_expires_at ON sessions (expires_at);

CREATE TABLE shop (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    timezone text NOT NULL
);
INSERT INTO shop (timezone) VALUES ('Asia/Almaty');

-- +goose Down
DROP TABLE shop, sessions, users;
