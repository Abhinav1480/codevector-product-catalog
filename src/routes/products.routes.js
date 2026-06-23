'use strict';

/**
 * products.routes.js
 *
 * GET /products
 *
 * Query parameters:
 *   - limit    (integer, 1–100, default 20)
 *   - cursor   (opaque Base64 token from previous response)
 *   - category (string, case-sensitive, e.g. "Electronics")
 *
 * Response:
 *   {
 *     "products": [ { id, name, category, price, created_at, updated_at }, ... ],
 *     "nextCursor": "<token>" | null
 *   }
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * HOW CURSOR PAGINATION WORKS HERE
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * We order results by (created_at DESC, id DESC).
 *
 * The cursor encodes the (created_at, id) of the LAST row returned on the
 * previous page. The next page query uses a ROW comparison:
 *
 *   WHERE (created_at, id) < (cursor_ts, cursor_id)
 *
 * PostgreSQL evaluates this as a tuple comparison, which is equivalent to:
 *
 *   WHERE created_at < cursor_ts
 *      OR (created_at = cursor_ts AND id < cursor_id)
 *
 * This is the standard "seek method" (also called keyset pagination).
 *
 * Why this prevents duplicates and skips when data changes:
 *   - New products inserted AFTER the cursor position have higher (created_at, id)
 *     values than the cursor. They appear before page 1, not within pages 2+.
 *   - Products inserted BEFORE the cursor position are naturally picked up.
 *   - No product can shift its (created_at, id) — these are immutable.
 *   - Therefore the cursor boundary is stable regardless of concurrent inserts.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * INDEX USAGE
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * No category filter → uses idx_products_cursor (created_at DESC, id DESC)
 * With category filter → uses idx_products_category_cursor (category, created_at DESC, id DESC)
 *
 * Both indexes allow PostgreSQL to seek directly to the cursor position
 * without scanning irrelevant rows — O(log n) regardless of table size.
 */

const express = require('express');
const router  = express.Router();
const pool    = require('../db/pool');
const { encodeCursor, decodeCursor } = require('../utils/cursor');

// ---------------------------------------------------------------------------
// GET /products
// ---------------------------------------------------------------------------
router.get('/', async (req, res) => {
  // ── 1. Parse & validate query parameters ────────────────────────────────
  const rawLimit    = parseInt(req.query.limit, 10);
  const limit       = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, 100)   // cap at 100 per page
    : 20;                       // default

  const cursorToken = req.query.cursor   || null;
  const category    = req.query.category || null;

  // ── 2. Decode cursor (if provided) ──────────────────────────────────────
  let cursorCreatedAt = null;
  let cursorId        = null;

  if (cursorToken) {
    try {
      const decoded   = decodeCursor(cursorToken);
      cursorCreatedAt = decoded.created_at;
      cursorId        = decoded.id;
    } catch (err) {
      return res.status(400).json({ error: `Bad cursor: ${err.message}` });
    }
  }

  // ── 3. Build query ───────────────────────────────────────────────────────
  //
  // We fetch limit + 1 rows. If we get limit+1 back, there IS a next page
  // and we use the limit-th row (last visible row) to build nextCursor.
  // We never return the (limit+1)-th row to the client.
  //
  // Parameter slots:
  //   $1 = limit + 1
  //   $2 = cursor created_at  (only when cursor present)
  //   $3 = cursor id          (only when cursor present)
  //   $4 = category           (only when category present)
  //
  // We build the query dynamically to keep parameter numbering correct.

  const params = [limit + 1];
  const conditions = [];
  let   paramIdx   = 2;

  if (cursorCreatedAt && cursorId) {
    // ROW value comparison — uses composite index efficiently
    conditions.push(
      `(created_at, id) < ($${paramIdx}::timestamptz, $${paramIdx + 1}::bigint)`
    );
    params.push(cursorCreatedAt, cursorId);
    paramIdx += 2;
  }

  if (category) {
    conditions.push(`category = $${paramIdx}`);
    params.push(category);
    paramIdx += 1;
  }

  const whereClause = conditions.length > 0
    ? `WHERE ${conditions.join(' AND ')}`
    : '';

  const sql = `
    SELECT id, name, category, price, created_at, updated_at
    FROM   products
    ${whereClause}
    ORDER  BY created_at DESC, id DESC
    LIMIT  $1
  `;

  // ── 4. Execute ───────────────────────────────────────────────────────────
  let rows;
  try {
    const result = await pool.query(sql, params);
    rows = result.rows;
  } catch (err) {
    console.error('[products] Query error stack trace:');
    console.error(err.stack);
    return res.status(500).json({ error: 'Database error' });
  }

  // ── 5. Determine next cursor ─────────────────────────────────────────────
  let nextCursor = null;
  if (rows.length > limit) {
    // There is a next page
    rows = rows.slice(0, limit);                // discard the lookahead row
    const lastRow = rows[rows.length - 1];
    nextCursor = encodeCursor(lastRow.created_at, lastRow.id);
  }

  // ── 6. Respond ───────────────────────────────────────────────────────────
  return res.json({
    products:   rows,
    nextCursor,
  });
});

module.exports = router;
