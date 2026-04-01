CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE sagas (
    saga_id UUID PRIMARY KEY,
    status VARCHAR(255) NOT NULL,
    current_step VARCHAR(255) NOT NULL,
    request_data JSONB NULL,
    result_data JSONB NULL,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE saga_logs (
    log_id SERIAL PRIMARY KEY,
    saga_id UUID NOT NULL REFERENCES sagas(saga_id),
    step_name VARCHAR(255) NOT NULL,
    status VARCHAR(255) NOT NULL,
    details TEXT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);
