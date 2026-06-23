# Interview Notes — Product Catalog Backend

These notes explain every technical decision in depth, anticipating likely interview questions.

---

## 1. How Does Cursor Pagination Work?

Cursor pagination uses a **position marker** (the cursor) rather than a row count. The cursor encodes the exact position of the last row seen by the client.

### The Seek Method

Given our ordering `ORDER BY created_at DESC, id DESC`, the cursor stores the `(created_at, id)` pair of the last returned row. The next page query becomes:

```sql
SELECT id, name, category, price, created_at, updated_at
FROM   products
WHERE  (created_at, id) < ($cursor_ts, $cursor_id)
ORDER  BY created_at DESC, id DESC
LIMIT  20;
```

The `WHERE (created_at, id) < (ts, id)` clause is a **row value comparison**, equivalent to:

```sql
WHERE created_at < cursor_ts
   OR (created_at = cursor_ts AND id < cursor_id)
```

This precisely selects everything "after" the cursor in the sort order, with no overlap and no gap.

### Cursor Encoding

The cursor is a **Base64-encoded JSON string**:
```json
{ "created_at": "2024-11-15T10:23:45.000Z", "id": "42000" }
```
→ `eyJjcmVhdGVkX2F0IjoiMjAyNC0xMS0xNVQxMDoyMzo0NS4wMDBaIiwiaWQiOiI0MjAwMCJ9`

Base64 keeps the cursor URL-safe and opaque. Clients treat it as a token, not data.

---

## 2. Why It Prevents Duplicates and Missing Products

This is the critical correctness guarantee.

### The Immutability Principle

The cursor is based on `(created_at, id)`. Both fields are **immutable after insert**:
- `id` is a BIGSERIAL primary key — never changes.
- `created_at` is set on insert and never touched again (only `updated_at` changes on updates).

This means no matter what happens to a product (price update, name change), its cursor position never changes.

### Scenario: 50 products inserted while user is on page 2

```
Timeline:
  Page 1 fetched: products with created_at between T10 and T5
  Cursor = (T5, id=5000)
  
  50 products inserted with created_at = NOW() = T11 (newer than anything)

  Page 2 query: WHERE (created_at, id) < (T5, 5000)
```

The 50 new products have `created_at = T11 > T5`, so they satisfy `(T11, id) > (T5, 5000)`. They are **NOT** included in any page 2+ query. They would appear on page 1 if the user refreshes. ✓

**No duplicate:** The cursor strictly excludes everything ≥ cursor position.  
**No skip:** The cursor strictly includes everything < cursor position that wasn't already seen.

### Contrast with offset

```sql
-- Page 2 with OFFSET
SELECT ... FROM products ORDER BY created_at DESC LIMIT 20 OFFSET 20;
```

If 50 rows were inserted (now at the top), every existing row shifts down by 50 in the logical order. Page 2 (offset 20) now returns rows 21-40 of the **new** ordering — which includes rows 21-40 of the old page 1 (rows the user already saw). **Duplicates.**

---

## 3. Why Cursor Pagination Performs Better Than Offset

### Offset is O(n)

PostgreSQL must:
1. Scan the table/index from the beginning.
2. Count and discard `OFFSET` rows.
3. Return the next `LIMIT` rows.

For `OFFSET 199980`, PostgreSQL discards 199,980 rows before returning 20. Even with an index, this is O(n) work.

### Cursor is O(log n)

PostgreSQL uses a B-tree index to **seek directly** to the cursor position in O(log n) time. No rows before the cursor are touched.

```
EXPLAIN ANALYZE for cursor query at "page 10,000":
  Index Scan using idx_products_cursor on products
  (cost=0.57..1.20 rows=20 width=...)   ← constant cost
  Index Cond: (ROW(created_at, id) < ROW('2024-...', 5000))
  Rows Removed by Filter: 0
```

The execution plan looks identical whether it's page 1 or page 10,000.

### Benchmark intuition

| Method | Rows scanned for page 10,000 | Time |
|--------|------------------------------|------|
| OFFSET | ~200,000 | ~500ms+ |
| Cursor | ~21 (just the page) | ~2ms |

---

## 4. What Indexes Were Created and Why

### Index 1: `idx_products_cursor`
```sql
CREATE INDEX idx_products_cursor ON products (created_at DESC, id DESC);
```
**Purpose:** Covers the primary sort order for all-products queries.

**How it's used:** When no category filter is present, PostgreSQL performs an index scan from the cursor position forward, reading exactly `LIMIT` index entries, then fetching those rows.

**Why DESC:** Without DESC, PostgreSQL would have to scan the index backward (slightly less efficient). Matching the index sort direction to the query sort direction is best practice.

### Index 2: `idx_products_category_cursor`
```sql
CREATE INDEX idx_products_category_cursor ON products (category, created_at DESC, id DESC);
```
**Purpose:** Covers category-filtered queries without a post-filter step.

**How it's used:** PostgreSQL does an equality seek on `category`, then a range scan within that category using `(created_at DESC, id DESC)` — both in one index pass.

**Without this index:** PostgreSQL would use `idx_products_cursor`, scan by date, and filter rows by category. For a category containing 40,000 of 200,000 rows, this could scan 5x more rows than needed.

### Index 3: `idx_products_category`
```sql
CREATE INDEX idx_products_category ON products (category);
```
**Purpose:** Supports fast `COUNT(*)` by category and any analytics queries.

### The Auto-Updated Trigger
```sql
CREATE TRIGGER trg_products_updated_at ...
```
Ensures `updated_at` is always accurate without relying on application code.

---

## 5. What Improvements Would Be Made With More Time

### 1. Input Validation Middleware
Centralize query parameter validation using a library like `zod` or `joi`. Currently validation is ad-hoc inside the route handler.

### 2. Cursor Signing (Security)
Sign the cursor with HMAC-SHA256 to prevent clients from crafting arbitrary cursor values. A tampered cursor could potentially expose internal data structure. Example:
```
cursor = base64(payload) + "." + hmac(secret, payload)
```

### 3. Total Count / Estimated Count
`COUNT(*)` on large tables requires a full scan. For UX ("Showing 20 of ~200,000"), use PostgreSQL's `pg_class.reltuples` for an instant approximation:
```sql
SELECT reltuples::bigint AS approx_count FROM pg_class WHERE relname = 'products';
```

### 4. Caching Layer
Add Redis for:
- **First page caching** — the most frequently requested page is always page 1.
- **Category counts** — cache for 60 seconds to avoid repeated COUNT queries.

### 5. Full-Text Search
Add a `tsvector` column and GIN index for product name search:
```sql
ALTER TABLE products ADD COLUMN search_vector tsvector;
CREATE INDEX idx_products_fts ON products USING GIN(search_vector);
```

### 6. Rate Limiting
Add `express-rate-limit` to protect against abuse. Without it, a client can slam the API with thousands of requests per second.

### 7. Database Connection Pooling with PgBouncer
On Neon or self-hosted Postgres, add PgBouncer in transaction mode to handle thousands of concurrent requests with a small pool of actual connections. Neon's pooler endpoint does this automatically.

### 8. Comprehensive Test Suite
- Unit tests for `encodeCursor` / `decodeCursor`
- Integration tests for the `/products` endpoint (pagination correctness, concurrent insert handling)
- Load tests with k6 to verify O(log n) page performance

### 9. Graceful Shutdown
Handle `SIGTERM` to drain in-flight requests before shutting down, preventing 502 errors during Render deployments:
```js
process.on('SIGTERM', () => {
  server.close(() => pool.end());
});
```

### 10. Structured Logging
Replace `console.log` with a structured logger (e.g., `pino`) for log aggregation and searchability in production.
