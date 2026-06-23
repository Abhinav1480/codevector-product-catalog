# Product Catalog API

A high-performance backend that serves ~200,000 products with **cursor-based pagination**, designed for correctness and scalability.

---

## Table of Contents
1. [Why Cursor Pagination?](#1-why-cursor-pagination)
2. [Why Not Offset Pagination?](#2-why-not-offset-pagination)
3. [Indexing Strategy](#3-indexing-strategy)
4. [Database Design](#4-database-design)
5. [Project Structure](#5-project-structure)
6. [How to Run Locally](#6-how-to-run-locally)
7. [How to Deploy (Neon + Render)](#7-how-to-deploy-neon--render)
8. [API Reference](#8-api-reference)

---

## 1. Why Cursor Pagination?

Cursor pagination (also called **keyset pagination** or the **seek method**) uses a pointer into the dataset based on actual column values rather than a row count. Each response includes a `nextCursor` token encoding the position of the last returned row.

**Key properties:**
- **Stable under concurrent writes.** A cursor encodes `(created_at, id)` — immutable fields. When new products are inserted during browsing, they get new `(created_at, id)` values that either fall before the first page or after the last page, never inside a page the user is currently viewing.
- **No duplicates, no skips.** Because the cursor boundary is based on column values (not row counts), shifting rows cannot cause the same row to appear twice or disappear.
- **Constant-time pages.** PostgreSQL can seek directly to the cursor position using an index. Page 10,000 is as fast as page 1.

---

## 2. Why Not Offset Pagination?

`LIMIT 20 OFFSET 199980` forces PostgreSQL to **scan and discard** 199,980 rows before returning results. Even with perfect indexes, this is O(n) work per page.

| Problem | Impact |
|---------|--------|
| Performance degrades linearly | Page 10,000 of 200,000 products is ~10,000× slower than page 1 |
| Concurrent inserts cause duplicates | A new row inserted at position 10 shifts all rows right; re-fetching with the same offset shows the same row twice |
| Concurrent inserts cause skips | Deleting a row shifts all rows left; the next page skips a row |

**Offset pagination is fundamentally broken for live data and large datasets.**

---

## 3. Indexing Strategy

Three indexes are created on the `products` table:

### `idx_products_cursor` — Primary sort index
```sql
CREATE INDEX idx_products_cursor ON products (created_at DESC, id DESC);
```
- Supports `ORDER BY created_at DESC, id DESC` without a sort step.
- Supports the cursor comparison `(created_at, id) < (ts, id)` as a seek.
- Used for all-category queries.

### `idx_products_category_cursor` — Category-filtered sort index
```sql
CREATE INDEX idx_products_category_cursor ON products (category, created_at DESC, id DESC);
```
- Combines category equality + sort in one index.
- PostgreSQL can scan only rows for the requested category, already in order.
- Without this, Postgres would use the first index and filter rows post-scan — much slower.

### `idx_products_category` — Category stats index
```sql
CREATE INDEX idx_products_category ON products (category);
```
- Supports fast `COUNT` and analytics queries by category.

---

## 4. Database Design

```sql
CREATE TABLE products (
  id          BIGSERIAL       PRIMARY KEY,
  name        TEXT            NOT NULL,
  category    TEXT            NOT NULL,
  price       NUMERIC(10, 2)  NOT NULL,
  created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);
```

**Design decisions:**
- `BIGSERIAL` for `id` — avoids integer overflow at 200k+ rows and future scale.
- `NUMERIC(10,2)` for `price` — exact decimal arithmetic, no floating-point errors.
- `TIMESTAMPTZ` — stores UTC, displays in any timezone correctly.
- `updated_at` is auto-maintained by a `BEFORE UPDATE` trigger.
- `(created_at, id)` is the cursor key — both fields are immutable after insert.

---

## 5. Project Structure

```
intership1/
├── public/
│   └── index.html          # Minimal React-less frontend
├── src/
│   ├── db/
│   │   ├── pool.js         # pg connection pool
│   │   └── schema.sql      # Table definition + indexes
│   ├── routes/
│   │   └── products.routes.js  # GET /products
│   ├── scripts/
│   │   ├── migrate.js      # Applies schema.sql
│   │   └── seed.js         # Bulk inserts 200,000 rows
│   ├── utils/
│   │   └── cursor.js       # Base64 cursor encode/decode
│   └── server.js           # Express app entry point
├── .env.example
├── .gitignore
├── package.json
├── render.yaml             # Render deployment config
└── README.md
```

---

## 6. How to Run Locally

### Prerequisites
- Node.js 18+
- A PostgreSQL database (Neon free tier works)

### Steps

```bash
# 1. Clone and install
git clone <your-repo-url>
cd intership1
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env and set DATABASE_URL to your Neon connection string
# Example: postgresql://user:pass@host/dbname?sslmode=require

# 3. Apply schema (creates table + indexes)
npm run migrate

# 4. Seed 200,000 products (~30-60 seconds)
npm run seed

# 5. Start dev server
npm run dev

# API is now at http://localhost:3000
# Frontend is at http://localhost:3000 (opens index.html)
```

---

## 7. How to Deploy (Neon + Render)

### Step 1 — Neon Database
1. Create a free account at [neon.tech](https://neon.tech)
2. Create a new project and database
3. Copy the **connection string** (format: `postgresql://user:pass@host/db?sslmode=require`)
4. Run schema + seed **locally** pointing at Neon:
   ```bash
   # In your .env, set DATABASE_URL to the Neon connection string
   npm run migrate
   npm run seed
   ```

### Step 2 — GitHub
```bash
git init
git add .
git commit -m "Initial commit"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

### Step 3 — Render
1. Go to [render.com](https://render.com) → New → Web Service
2. Connect your GitHub repository
3. Render auto-detects `render.yaml`
4. Add environment variable:
   - `DATABASE_URL` = your Neon connection string
5. Click **Deploy**

Your API will be live at `https://your-app.onrender.com`

> **Note:** Render free tier spins down after 15 minutes of inactivity. The first request after spin-down will be slow. Upgrade to a paid plan for always-on service.

---

## 8. API Reference

### `GET /products`

| Parameter  | Type    | Default | Description                          |
|------------|---------|---------|--------------------------------------|
| `limit`    | integer | 20      | Rows per page (max 100)              |
| `cursor`   | string  | —       | Opaque token from previous response  |
| `category` | string  | —       | Filter: Electronics, Books, etc.     |

**Examples:**
```
GET /products
GET /products?category=Books
GET /products?limit=50
GET /products?category=Electronics&cursor=eyJjcmVhdGVkX2F0IjoiMjAyNC0...
```

**Response:**
```json
{
  "products": [
    {
      "id": 42000,
      "name": "Premium Headphones",
      "category": "Electronics",
      "price": "149.99",
      "created_at": "2024-11-15T10:23:45.000Z",
      "updated_at": "2024-11-15T10:23:45.000Z"
    }
  ],
  "nextCursor": "eyJjcmVhdGVkX2F0IjoiMjAyNC0xMS0xNVQxMDoyMzo0NS4wMDBaIiwiaWQiOiI0MjAwMCJ9"
}
```

When `nextCursor` is `null`, you have reached the last page.

### `GET /health`
Returns `{ "status": "ok", "timestamp": "..." }` — used by Render for health checks.
