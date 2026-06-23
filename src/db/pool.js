'use strict';

const { Pool } = require('pg');
require('dotenv').config();

// ---------------------------------------------------------------------------
// Connection Pool
// ---------------------------------------------------------------------------
// Neon's free tier uses a proxy (pooler) endpoint.
// ssl: { rejectUnauthorized: false } is required for Neon serverless connections.
// ---------------------------------------------------------------------------
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,             // Maximum pool size
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected pool error:', err.message);
});

module.exports = pool;
