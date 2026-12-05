const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../lib/env');
const { createPool } = require('../lib/db');

loadEnv();

async function main() {
  const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Set DATABASE_URL or DATABASE_URL_UNPOOLED before running db:init');
  }

  const schemaSql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  const pool = createPool(connectionString);
  try {
    await pool.query(schemaSql);
    console.log('Initialized PostgreSQL schema successfully.');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('db:init failed:', err.message);
  process.exit(1);
});
