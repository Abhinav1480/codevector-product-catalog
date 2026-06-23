'use strict';

/**
 * migrate.js
 *
 * Reads schema.sql and applies it to the connected database.
 * Safe to re-run (uses DROP IF EXISTS).
 *
 * Usage: node src/scripts/migrate.js
 */

const fs   = require('fs');
const path = require('path');
require('dotenv').config();

const pool = require('../db/pool');

async function migrate() {
  const schemaPath = path.join(__dirname, '../db/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  console.log('[migrate] Applying schema...');

  const client = await pool.connect();
  try {
    await client.query(sql);
    console.log('[migrate] Schema applied successfully.');
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error('[migrate] Fatal error:', err.message);
  process.exit(1);
});
