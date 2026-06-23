'use strict';

/**
 * cursor.js
 *
 * Utilities for encoding and decoding cursor tokens.
 *
 * Cursor format:
 *   A Base64-encoded JSON string containing { created_at, id }
 *
 * Why Base64?
 *   - Keeps the cursor opaque to clients (they treat it as a token).
 *   - Avoids URL-encoding issues when passing ISO timestamps in query strings.
 *   - Easy to decode server-side for validation.
 *
 * Stability guarantee:
 *   The cursor encodes (created_at, id) which are immutable on a row.
 *   Even if other fields (name, price, updated_at) change, the cursor
 *   remains valid. This is the key property that prevents duplicates/skips.
 */

/**
 * Encodes a cursor from a product row's created_at and id.
 *
 * @param {string|Date} created_at - The product's created_at timestamp
 * @param {number|string} id       - The product's id
 * @returns {string}               - Opaque Base64 cursor token
 */
function encodeCursor(created_at, id) {
  const payload = JSON.stringify({
    created_at: new Date(created_at).toISOString(),
    id: String(id),
  });
  return Buffer.from(payload, 'utf8').toString('base64');
}

/**
 * Decodes a Base64 cursor token back into { created_at, id }.
 *
 * @param {string} cursor - The Base64 cursor token
 * @returns {{ created_at: string, id: string }} Decoded cursor fields
 * @throws {Error} If the cursor is malformed or missing required fields
 */
function decodeCursor(cursor) {
  let payload;
  try {
    payload = JSON.parse(Buffer.from(cursor, 'base64').toString('utf8'));
  } catch {
    throw new Error('Invalid cursor: could not decode');
  }

  if (!payload.created_at || !payload.id) {
    throw new Error('Invalid cursor: missing required fields');
  }

  // Validate that created_at is a valid ISO date
  const ts = new Date(payload.created_at);
  if (isNaN(ts.getTime())) {
    throw new Error('Invalid cursor: created_at is not a valid timestamp');
  }

  return {
    created_at: payload.created_at,
    id: payload.id,
  };
}

module.exports = { encodeCursor, decodeCursor };
