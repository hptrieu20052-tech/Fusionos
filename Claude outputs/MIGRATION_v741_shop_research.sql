-- MIGRATION v741 · Shop Research (idempotent) — theo dõi shop Etsy bất kỳ + chụp số liệu theo ngày
create table if not exists research_shops (
  id uuid primary key default gen_random_uuid(),
  platform text not null default 'etsy',
  ext_shop_id text not null,
  name text not null,
  url text,
  icon_url text,
  sold_count int,
  favorers int,
  active_count int,
  review_avg numeric(4,2),
  review_count int,
  opened_at timestamptz,
  last_snap_at timestamptz,
  last_error text,
  tracked boolean not null default true,
  added_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (platform, ext_shop_id)
);

create table if not exists research_shop_snaps (
  shop_id uuid not null references research_shops(id) on delete cascade,
  day date not null,
  sold_count int,
  favorers int,
  active_count int,
  primary key (shop_id, day)
);

create table if not exists research_listings (
  shop_id uuid not null references research_shops(id) on delete cascade,
  listing_id text not null,
  title text not null default '',
  url text,
  img_url text,
  price numeric(12,2),
  currency text,
  tags jsonb,
  listed_at timestamptz,
  last_modified_at timestamptz,
  favs int not null default 0,
  views int not null default 0,
  qty int,
  active boolean not null default true,
  first_seen date not null default current_date,
  last_seen date not null default current_date,
  primary key (shop_id, listing_id)
);

create table if not exists research_listing_snaps (
  shop_id uuid not null references research_shops(id) on delete cascade,
  listing_id text not null,
  day date not null,
  favs int,
  views int,
  qty int,
  primary key (shop_id, listing_id, day)
);
create index if not exists idx_research_listing_snaps_day on research_listing_snaps(shop_id, day);

-- Kiểm tra: FUSION có store Etsy nào đã kết nối API chính thức chưa (cần >= 1 để kéo dữ liệu)
select count(*) as etsy_api_stores from stores where api_credentials ? 'etsy_keystring';
