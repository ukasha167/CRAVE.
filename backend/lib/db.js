const { Pool } = require('pg');

/**
 * Create a pg Pool tuned for Neon pooled endpoints and local PostgreSQL.
 * Neon requires TLS while local Postgres runs without TLS.
 */
function createPool(connectionString = process.env.DATABASE_URL) {
  const url = connectionString || '';
  const isLocal = url.includes('localhost') || url.includes('127.0.0.1');

  return new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
}

module.exports = { createPool };
