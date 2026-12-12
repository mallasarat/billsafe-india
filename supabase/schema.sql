-- =============================================================================
-- BillSafe — Supabase Postgres, Row Level Security, Storage & Realtime
-- Run this script in the Supabase Dashboard -> SQL Editor (idempotent).
-- =============================================================================

-- Server-authoritative monotonic cursor trigger for incremental sync
create or replace function public.set_server_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.server_updated_at = now();
  return new;
end;
$$;

-- 1. User Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile"
  on public.profiles for select
  using (auth.uid() = id);

drop policy if exists "Users can insert own profile" on public.profiles;
create policy "Users can insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile"
  on public.profiles for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists "Users can delete own profile" on public.profiles;
create policy "Users can delete own profile"
  on public.profiles for delete
  using (auth.uid() = id);

-- 2. Purchases
create table if not exists public.purchases (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  device_id text not null default '',
  product_name text not null,
  brand_id text,
  brand_name text not null,
  category text not null,
  store_name text not null,
  normalized_store_name text not null,
  store_type text not null,
  purchase_date text not null,
  mfg_date text,
  expected_end_of_life text,
  bis_registration_number text,
  amount_minor bigint not null default 0,
  currency text not null default 'INR',
  invoice_number text,
  seller_gstin text,
  pakka_bill_status text not null,
  protection_plan jsonb,
  payment_mode text,
  model_number text,
  serial_or_imei text,
  notes text,
  tags jsonb not null default '[]'::jsonb,
  duplicate_flag boolean not null default false,
  created_at text not null,
  updated_at text not null,
  deleted_at text,
  version integer not null default 1,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.purchases
  add column if not exists device_id text not null default '',
  add column if not exists deleted_at text,
  add column if not exists version integer not null default 1,
  add column if not exists server_updated_at timestamptz not null default now();

create index if not exists idx_purchases_user_updated
  on public.purchases (user_id, updated_at);
create index if not exists idx_purchases_user_server_updated
  on public.purchases (user_id, server_updated_at);

drop trigger if exists trg_purchases_server_updated_at on public.purchases;
create trigger trg_purchases_server_updated_at
  before insert or update on public.purchases
  for each row execute function public.set_server_updated_at();

alter table public.purchases enable row level security;

drop policy if exists "Users manage own purchases" on public.purchases;
drop policy if exists "Users select own purchases" on public.purchases;
create policy "Users select own purchases"
  on public.purchases for select
  using (auth.uid() = user_id);
drop policy if exists "Users insert own purchases" on public.purchases;
create policy "Users insert own purchases"
  on public.purchases for insert
  with check (auth.uid() = user_id);
drop policy if exists "Users update own purchases" on public.purchases;
create policy "Users update own purchases"
  on public.purchases for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "Users delete own purchases" on public.purchases;
create policy "Users delete own purchases"
  on public.purchases for delete
  using (auth.uid() = user_id);

-- 3. Deadlines
create table if not exists public.deadlines (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  device_id text not null default '',
  purchase_id text not null,
  type text not null,
  component_label text not null,
  due_date text not null,
  recurrence_months integer,
  source text not null,
  manually_overridden boolean not null default false,
  status text not null,
  created_at text not null default '',
  updated_at text not null default '',
  deleted_at text,
  version integer not null default 1,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.deadlines
  add column if not exists device_id text not null default '',
  add column if not exists created_at text not null default '',
  add column if not exists deleted_at text,
  add column if not exists version integer not null default 1,
  add column if not exists server_updated_at timestamptz not null default now();

create index if not exists idx_deadlines_user_updated
  on public.deadlines (user_id, updated_at);
create index if not exists idx_deadlines_user_server_updated
  on public.deadlines (user_id, server_updated_at);

drop trigger if exists trg_deadlines_server_updated_at on public.deadlines;
create trigger trg_deadlines_server_updated_at
  before insert or update on public.deadlines
  for each row execute function public.set_server_updated_at();

alter table public.deadlines enable row level security;

drop policy if exists "Users manage own deadlines" on public.deadlines;
drop policy if exists "Users select own deadlines" on public.deadlines;
create policy "Users select own deadlines"
  on public.deadlines for select
  using (auth.uid() = user_id);
drop policy if exists "Users insert own deadlines" on public.deadlines;
create policy "Users insert own deadlines"
  on public.deadlines for insert
  with check (auth.uid() = user_id);
drop policy if exists "Users update own deadlines" on public.deadlines;
create policy "Users update own deadlines"
  on public.deadlines for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "Users delete own deadlines" on public.deadlines;
create policy "Users delete own deadlines"
  on public.deadlines for delete
  using (auth.uid() = user_id);

-- 4. Repair Handovers
create table if not exists public.handovers (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  device_id text not null default '',
  purchase_id text not null,
  ticket_number text,
  service_center_name text not null,
  drop_off_date text not null,
  promised_date text,
  rejection_date text,
  status text not null,
  pre_handover_photo_ids jsonb not null default '[]'::jsonb,
  job_card_attachment_id text,
  rejection_reason text,
  nch_docket_number text,
  notes text,
  created_at text not null,
  updated_at text not null,
  deleted_at text,
  version integer not null default 1,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.handovers
  add column if not exists device_id text not null default '',
  add column if not exists deleted_at text,
  add column if not exists version integer not null default 1,
  add column if not exists server_updated_at timestamptz not null default now();

create index if not exists idx_handovers_user_updated
  on public.handovers (user_id, updated_at);
create index if not exists idx_handovers_user_server_updated
  on public.handovers (user_id, server_updated_at);

drop trigger if exists trg_handovers_server_updated_at on public.handovers;
create trigger trg_handovers_server_updated_at
  before insert or update on public.handovers
  for each row execute function public.set_server_updated_at();

alter table public.handovers enable row level security;

drop policy if exists "Users manage own handovers" on public.handovers;
drop policy if exists "Users select own handovers" on public.handovers;
create policy "Users select own handovers"
  on public.handovers for select
  using (auth.uid() = user_id);
drop policy if exists "Users insert own handovers" on public.handovers;
create policy "Users insert own handovers"
  on public.handovers for insert
  with check (auth.uid() = user_id);
drop policy if exists "Users update own handovers" on public.handovers;
create policy "Users update own handovers"
  on public.handovers for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "Users delete own handovers" on public.handovers;
create policy "Users delete own handovers"
  on public.handovers for delete
  using (auth.uid() = user_id);

-- 5. Service Logs
create table if not exists public.service_logs (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  device_id text not null default '',
  purchase_id text not null,
  deadline_id text,
  serviced_date text not null,
  provider_name text,
  cost_minor bigint,
  notes text,
  attachment_id text,
  created_at text not null default '',
  updated_at text not null default '',
  deleted_at text,
  version integer not null default 1,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.service_logs
  add column if not exists device_id text not null default '',
  add column if not exists created_at text not null default '',
  add column if not exists deleted_at text,
  add column if not exists version integer not null default 1,
  add column if not exists server_updated_at timestamptz not null default now();

create index if not exists idx_service_logs_user_updated
  on public.service_logs (user_id, updated_at);
create index if not exists idx_service_logs_user_server_updated
  on public.service_logs (user_id, server_updated_at);

drop trigger if exists trg_service_logs_server_updated_at on public.service_logs;
create trigger trg_service_logs_server_updated_at
  before insert or update on public.service_logs
  for each row execute function public.set_server_updated_at();

alter table public.service_logs enable row level security;

drop policy if exists "Users manage own service logs" on public.service_logs;
drop policy if exists "Users select own service logs" on public.service_logs;
create policy "Users select own service logs"
  on public.service_logs for select
  using (auth.uid() = user_id);
drop policy if exists "Users insert own service logs" on public.service_logs;
create policy "Users insert own service logs"
  on public.service_logs for insert
  with check (auth.uid() = user_id);
drop policy if exists "Users update own service logs" on public.service_logs;
create policy "Users update own service logs"
  on public.service_logs for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "Users delete own service logs" on public.service_logs;
create policy "Users delete own service logs"
  on public.service_logs for delete
  using (auth.uid() = user_id);

-- 6. Attachment Metadata + Private Storage Bucket ('receipt-vault', 1 GB Free Tier)
create table if not exists public.attachments (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  device_id text not null default '',
  purchase_id text not null,
  kind text not null,
  mime_type text not null,
  file_name text,
  width integer,
  height integer,
  byte_size integer not null,
  storage_path text not null,
  redaction_boxes jsonb,
  captured_at text not null,
  created_at text not null default '',
  updated_at text not null default '',
  deleted_at text,
  version integer not null default 1,
  server_updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.attachments
  add column if not exists device_id text not null default '',
  add column if not exists created_at text not null default '',
  add column if not exists updated_at text not null default '',
  add column if not exists deleted_at text,
  add column if not exists version integer not null default 1,
  add column if not exists server_updated_at timestamptz not null default now();

create index if not exists idx_attachments_user_updated
  on public.attachments (user_id, updated_at);
create index if not exists idx_attachments_user_server_updated
  on public.attachments (user_id, server_updated_at);

drop trigger if exists trg_attachments_server_updated_at on public.attachments;
create trigger trg_attachments_server_updated_at
  before insert or update on public.attachments
  for each row execute function public.set_server_updated_at();

alter table public.attachments enable row level security;

drop policy if exists "Users manage own attachments metadata" on public.attachments;
drop policy if exists "Users select own attachments metadata" on public.attachments;
create policy "Users select own attachments metadata"
  on public.attachments for select
  using (auth.uid() = user_id);
drop policy if exists "Users insert own attachments metadata" on public.attachments;
create policy "Users insert own attachments metadata"
  on public.attachments for insert
  with check (auth.uid() = user_id);
drop policy if exists "Users update own attachments metadata" on public.attachments;
create policy "Users update own attachments metadata"
  on public.attachments for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
drop policy if exists "Users delete own attachments metadata" on public.attachments;
create policy "Users delete own attachments metadata"
  on public.attachments for delete
  using (auth.uid() = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipt-vault',
  'receipt-vault',
  false,
  15728640,
  array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']
)
on conflict (id) do update
set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users access own receipt vault objects" on storage.objects;
drop policy if exists "Users read own receipt vault objects" on storage.objects;
drop policy if exists "Users upload own receipt vault objects" on storage.objects;
drop policy if exists "Users update own receipt vault objects" on storage.objects;
drop policy if exists "Users delete own receipt vault objects" on storage.objects;

create policy "Users read own receipt vault objects"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'receipt-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy "Users upload own receipt vault objects"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'receipt-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
    and array_length(storage.foldername(name), 1) >= 2
    and name not like '%..%'
    and coalesce((metadata->>'size')::bigint, 0) > 0
    and coalesce((metadata->>'size')::bigint, 0) <= 15728640
    and lower(coalesce(metadata->>'mimetype', '')) = any(
      array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']
    )
  );

create policy "Users update own receipt vault objects"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'receipt-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'receipt-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
    and array_length(storage.foldername(name), 1) >= 2
    and name not like '%..%'
    and coalesce((metadata->>'size')::bigint, 0) > 0
    and coalesce((metadata->>'size')::bigint, 0) <= 15728640
    and lower(coalesce(metadata->>'mimetype', '')) = any(
      array['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']
    )
  );

create policy "Users delete own receipt vault objects"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'receipt-vault'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- 7. App Dynamic Configuration (Replaces Remote Config)
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.app_config enable row level security;

drop policy if exists "Anyone can read app config" on public.app_config;
create policy "Anyone can read app config"
  on public.app_config for select
  using (true);

insert into public.app_config (key, value) values
  ('enable_cloud_vault_sync', 'true'::jsonb),
  ('enable_realtime_cloud_sync', 'true'::jsonb),
  ('enable_storage_attachment_sync', 'true'::jsonb),
  ('app_notice_banner_text', '""'::jsonb),
  ('brand_catalog_overrides_json', '[]'::jsonb)
on conflict (key) do nothing;

-- 8. Enable Supabase Realtime for Multi-Device Live Sync
do $$ begin
  alter publication supabase_realtime add table public.purchases;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.deadlines;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.handovers;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.service_logs;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.attachments;
exception when duplicate_object then null; end $$;
