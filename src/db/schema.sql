-- ============================================================
-- schema.sql
-- Product Catalog Database Schema
-- ============================================================

-- Drop table if re-running
DROP TABLE IF EXISTS products;

-- ============================================================
-- Products Table
-- ============================================================
CREATE TABLE products (
  id          BIGSERIAL       PRIMARY KEY,
  name        TEXT            NOT NULL,
  category    TEXT            NOT NULL,
  price       NUMERIC(10, 2)  NOT NULL,
  created_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- ============================================================
-- Indexes
-- ============================================================

-- Index 1: Composite index for cursor-based pagination (newest first)
-- Supports: ORDER BY created_at DESC, id DESC
-- Also supports cursor comparison:
--   WHERE (created_at, id) < (cursor_ts, cursor_id)
-- The DESC ordering requires a matching DESC index for index-only scans.
CREATE INDEX idx_products_cursor
  ON products (created_at DESC, id DESC);

-- Index 2: Category + cursor composite index
-- Supports filtered queries:
--   WHERE category = $1 ORDER BY created_at DESC, id DESC
-- Without this, Postgres would scan idx_products_cursor then filter by category.
-- This index makes category-filtered cursor pagination an index scan.
CREATE INDEX idx_products_category_cursor
  ON products (category, created_at DESC, id DESC);

-- Index 3: Category alone (for COUNT queries, optional analytics)
CREATE INDEX idx_products_category
  ON products (category);

-- ============================================================
-- Auto-update updated_at on row change
-- ============================================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON products
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();
