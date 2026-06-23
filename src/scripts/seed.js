'use strict';

/**
 * seed.js
 *
 * Generates ~200,000 products using bulk INSERT (UNNEST strategy).
 *
 * Why UNNEST instead of multi-row VALUES or COPY?
 * - COPY requires superuser or file access — not available on Neon.
 * - Multi-row VALUES with 200,000 rows creates a single massive SQL string
 *   that can hit memory/parse limits.
 * - UNNEST passes arrays as bind parameters (no SQL string explosion),
 *   is safe with any user role, and is nearly as fast as COPY for this scale.
 *
 * Strategy:
 * - Build arrays of 10,000 rows per batch entirely in JS.
 * - Send each batch in a single SQL statement using UNNEST.
 * - 20 batches × 10,000 rows = 200,000 rows total.
 *
 * Usage: node src/scripts/seed.js
 */

require('dotenv').config();
const pool = require('../db/pool');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const TOTAL_ROWS   = 200_000;
const BATCH_SIZE   = 10_000;   // rows per INSERT statement
const CATEGORIES   = ['Electronics', 'Books', 'Clothing', 'Sports', 'Home'];

// Adjectives and nouns for realistic-looking product names
const ADJECTIVES = [
  'Premium', 'Ultra', 'Pro', 'Eco', 'Smart', 'Portable', 'Wireless',
  'Deluxe', 'Classic', 'Modern', 'Compact', 'Heavy-Duty', 'Lightweight',
  'Advanced', 'Essential', 'Rugged', 'Slim', 'Ergonomic', 'Turbo', 'Nano',
];

const NOUNS = [
  'Headphones', 'Keyboard', 'Monitor', 'Backpack', 'Notebook', 'Sneakers',
  'Jacket', 'Blender', 'Lamp', 'Charger', 'Stand', 'Gloves', 'Watch',
  'Speaker', 'Camera', 'Tripod', 'Mat', 'Bottle', 'Helmet', 'Drone',
  'Mouse', 'Controller', 'Cable', 'Desk', 'Chair', 'Fan', 'Pillow',
  'Wallet', 'Bag', 'Boots',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Random integer [min, max] inclusive */
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** Random element from array */
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** Random price between $1.00 and $2999.99 */
function randPrice() {
  return (Math.random() * 2998.99 + 1).toFixed(2);
}

/**
 * Random timestamp spread across the past 3 years.
 * Spread gives realistic variety so not all products have the same created_at.
 */
function randTimestamp() {
  const now  = Date.now();
  const past = now - 3 * 365 * 24 * 60 * 60 * 1000; // 3 years ago in ms
  const ms   = Math.floor(Math.random() * (now - past)) + past;
  return new Date(ms).toISOString();
}

/** Build arrays for one batch of `size` rows */
function buildBatch(size) {
  const names      = [];
  const categories = [];
  const prices     = [];
  const createdAts = [];

  for (let i = 0; i < size; i++) {
    names.push(`${pick(ADJECTIVES)} ${pick(NOUNS)}`);
    categories.push(pick(CATEGORIES));
    prices.push(randPrice());
    createdAts.push(randTimestamp());
  }

  return { names, categories, prices, createdAts };
}

// ---------------------------------------------------------------------------
// Main seed function
// ---------------------------------------------------------------------------
async function seed() {
  const client = await pool.connect();

  try {
    // Truncate first so the script is idempotent
    console.log('[seed] Truncating existing products...');
    await client.query('TRUNCATE TABLE products RESTART IDENTITY CASCADE');

    const totalBatches = Math.ceil(TOTAL_ROWS / BATCH_SIZE);
    let totalInserted  = 0;
    const startTime    = Date.now();

    for (let batch = 0; batch < totalBatches; batch++) {
      const batchStart  = Date.now();
      const rowsInBatch = Math.min(BATCH_SIZE, TOTAL_ROWS - totalInserted);
      const { names, categories, prices, createdAts } = buildBatch(rowsInBatch);

      /**
       * UNNEST bulk insert:
       *
       * INSERT INTO products (name, category, price, created_at, updated_at)
       * SELECT * FROM UNNEST($1::text[], $2::text[], $3::numeric[], $4::timestamptz[], $4::timestamptz[])
       *   AS t(name, category, price, created_at, updated_at)
       *
       * PostgreSQL expands the arrays into rows server-side — one network round-trip
       * per batch regardless of how many rows are in the batch.
       */
      await client.query(
        `INSERT INTO products (name, category, price, created_at, updated_at)
         SELECT
           t.name,
           t.category,
           t.price::numeric(10,2),
           t.created_at::timestamptz,
           t.created_at::timestamptz   -- updated_at = created_at on insert
         FROM UNNEST(
           $1::text[],
           $2::text[],
           $3::text[],
           $4::timestamptz[]
         ) AS t(name, category, price, created_at)`,
        [names, categories, prices, createdAts]
      );

      totalInserted += rowsInBatch;
      const batchMs = Date.now() - batchStart;
      console.log(
        `[seed] Batch ${batch + 1}/${totalBatches} — ` +
        `${rowsInBatch} rows in ${batchMs}ms — ` +
        `total: ${totalInserted.toLocaleString()}`
      );
    }

    const totalMs = Date.now() - startTime;
    console.log(
      `\n[seed] ✓ Done! Inserted ${totalInserted.toLocaleString()} rows ` +
      `in ${(totalMs / 1000).toFixed(1)}s`
    );

    // Verify count
    const { rows } = await client.query('SELECT COUNT(*) AS cnt FROM products');
    console.log(`[seed] DB count: ${Number(rows[0].cnt).toLocaleString()} rows`);

  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('[seed] Fatal error:', err.message);
  process.exit(1);
});
