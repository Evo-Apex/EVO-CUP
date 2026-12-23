-- 与 model.ShopModels 对应。收件信息和兑换码独立保存，不出现在公开目录和后台订单列表。

CREATE TABLE IF NOT EXISTS shop_brands (
  id varchar(64) PRIMARY KEY, name varchar(80) NOT NULL, logo_url varchar(512) NOT NULL,
  description varchar(2000) NOT NULL, website varchar(512) NOT NULL,
  active boolean NOT NULL, sort bigint NOT NULL,
  created_at timestamptz, updated_at timestamptz
);

ALTER TABLE shop_brands
  ADD COLUMN IF NOT EXISTS cover_url varchar(512) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS store_url varchar(512) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS event_ids jsonb NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS shop_products (
  id varchar(64) PRIMARY KEY, brand_id varchar(64) NOT NULL, name varchar(100) NOT NULL,
  subtitle varchar(180) NOT NULL, description varchar(5000) NOT NULL, image_url varchar(512) NOT NULL,
  category varchar(40) NOT NULL, kind varchar(16) NOT NULL, fulfillment varchar(16) NOT NULL,
  price bigint NOT NULL, stock bigint NOT NULL, planned bigint NOT NULL,
  batch_size bigint NOT NULL, release_days bigint NOT NULL, next_release_at timestamptz,
  reservable boolean NOT NULL, max_queue bigint NOT NULL, confirm_hours bigint NOT NULL DEFAULT 48,
  limit_days bigint NOT NULL, featured boolean NOT NULL, active boolean NOT NULL, sort bigint NOT NULL,
  created_at timestamptz, updated_at timestamptz,
  CONSTRAINT shop_kind CHECK (kind IN ('physical','code','cosmetic')),
  CONSTRAINT shop_price CHECK (price > 0),
  CONSTRAINT shop_stock CHECK (stock >= 0),
  CONSTRAINT shop_planned CHECK (planned >= 0)
);
ALTER TABLE shop_products
  ADD COLUMN IF NOT EXISTS release_day bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gallery jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS detail_url varchar(512) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS buy_url varchar(512) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS delivery_note varchar(1000) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS display_tier varchar(16) NOT NULL DEFAULT 'standard'
    CONSTRAINT shop_display_tier CHECK (display_tier IN ('standard','premium','flagship','limited'));
CREATE INDEX IF NOT EXISTS idx_shop_products_brand_id ON shop_products(brand_id);
CREATE INDEX IF NOT EXISTS idx_shop_products_next_release_at ON shop_products(next_release_at);

CREATE TABLE IF NOT EXISTS shop_campaigns (
  id varchar(64) PRIMARY KEY, brand_id varchar(64) NOT NULL, product_id varchar(64) NOT NULL,
  title varchar(100) NOT NULL, subtitle varchar(180) NOT NULL, image_url varchar(512) NOT NULL,
  link_url varchar(512) NOT NULL, active boolean NOT NULL, starts_at timestamptz, ends_at timestamptz,
  sort bigint NOT NULL, created_at timestamptz, updated_at timestamptz,
  CONSTRAINT shop_campaign_period CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_shop_campaigns_brand_id ON shop_campaigns(brand_id);
CREATE INDEX IF NOT EXISTS idx_shop_campaigns_product_id ON shop_campaigns(product_id);

CREATE TABLE IF NOT EXISTS shop_wishes (
  user_id uuid NOT NULL, product_id varchar(64) NOT NULL, created_at timestamptz,
  PRIMARY KEY (user_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_shop_wishes_product_id ON shop_wishes(product_id);

CREATE TABLE IF NOT EXISTS shop_orders (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, request_key varchar(96) NOT NULL,
  product_id varchar(64) NOT NULL, name varchar(100) NOT NULL, image_url varchar(512) NOT NULL,
  kind varchar(16) NOT NULL, fulfillment varchar(16) NOT NULL, price bigint NOT NULL,
  reservation boolean NOT NULL, status varchar(16) NOT NULL, expires_at timestamptz, paid_at timestamptz,
  carrier varchar(64) NOT NULL, tracking varchar(80) NOT NULL,
  created_at timestamptz, updated_at timestamptz,
  CONSTRAINT shop_order_price CHECK (price > 0),
  CONSTRAINT shop_status CHECK (status IN ('queued','ready','pending','shipped','completed','cancelled','expired'))
);
-- 不按当前品牌倒填旧订单，避免把收件信息给到选手未确认的发货方。
ALTER TABLE shop_orders
  ADD COLUMN IF NOT EXISTS confirm_hours bigint NOT NULL DEFAULT 48,
  ADD COLUMN IF NOT EXISTS brand_id varchar(64) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS brand_name varchar(80) NOT NULL DEFAULT '';
-- 已有待发货单保持未领取。领取不改变订单状态，发货、退回和放回时同时清空两列。
ALTER TABLE shop_orders
  ADD COLUMN IF NOT EXISTS claimed_by uuid,
  ADD COLUMN IF NOT EXISTS claim_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_request ON shop_orders(user_id,request_key);
CREATE INDEX IF NOT EXISTS idx_shop_queue ON shop_orders(product_id,status,created_at);
CREATE INDEX IF NOT EXISTS idx_shop_orders_expires_at ON shop_orders(expires_at);

CREATE TABLE IF NOT EXISTS shop_shippings (
  order_id uuid PRIMARY KEY, recipient varchar(64) NOT NULL, phone varchar(32) NOT NULL, address varchar(300) NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_codes (
  id uuid PRIMARY KEY, product_id varchar(64) NOT NULL, code varchar(256) NOT NULL, order_id uuid
);
CREATE INDEX IF NOT EXISTS idx_shop_codes_product_id ON shop_codes(product_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_codes_code ON shop_codes(code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_codes_order_id ON shop_codes(order_id);

CREATE TABLE IF NOT EXISTS shop_releases (
  actor_id uuid NOT NULL, request_key varchar(96) NOT NULL, product_id varchar(64) NOT NULL,
  quantity bigint NOT NULL, created_at timestamptz,
  PRIMARY KEY (actor_id, request_key)
);

CREATE TABLE IF NOT EXISTS shop_frames (
  user_id uuid PRIMARY KEY, order_id uuid NOT NULL, updated_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_frames_order_id ON shop_frames(order_id);
