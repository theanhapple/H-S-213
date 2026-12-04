-- Thế Anh Apple: schema Supabase (chạy toàn bộ trong SQL Editor)
create extension if not exists pgcrypto;

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.applications (
  id uuid primary key,
  customer_name_enc text not null,
  phone_enc text not null,
  zalo_phone_enc text,
  home_address_enc text not null,
  job_enc text,
  facebook_link_enc text,
  mother_name_enc text,
  father_name_enc text,
  parent_phone_enc text,
  device_type_enc text not null,
  device_color_enc text,
  storage_enc text,
  imei_enc text,
  serial_number_enc text,
  device_price_enc text,
  seller_store_enc text,
  debt_amount_enc text,
  installment_months_enc text,
  consent_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.documents (
  id bigint generated always as identity primary key,
  application_id uuid not null references public.applications(id) on delete cascade,
  kind text not null check (kind in ('cccd_front','cccd_back','portrait')),
  storage_path text not null,
  mime_type text not null,
  created_at timestamptz not null default now(),
  unique(application_id,kind)
);

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id),
  action text not null,
  application_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.submission_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 1
);

create or replace function public.consume_submission_slot(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare current_count integer;
begin
  insert into public.submission_limits(ip_hash,window_started_at,request_count)
  values(p_ip_hash,now(),1)
  on conflict(ip_hash) do update set
    request_count = case when public.submission_limits.window_started_at < now() - interval '1 hour' then 1 else public.submission_limits.request_count + 1 end,
    window_started_at = case when public.submission_limits.window_started_at < now() - interval '1 hour' then now() else public.submission_limits.window_started_at end
  returning request_count into current_count;
  return current_count <= 5;
end;
$$;

alter table public.admin_users enable row level security;
alter table public.applications enable row level security;
alter table public.documents enable row level security;
alter table public.audit_log enable row level security;
alter table public.submission_limits enable row level security;
revoke all on public.admin_users, public.applications, public.documents, public.audit_log, public.submission_limits from anon, authenticated;
revoke all on function public.consume_submission_slot(text) from public, anon, authenticated;
grant execute on function public.consume_submission_slot(text) to service_role;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('private-customer-documents','private-customer-documents',false,1048576,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false,file_size_limit=1048576,allowed_mime_types=array['image/jpeg','image/png','image/webp'];

-- Không tạo policy cho anon/authenticated. Chỉ Vercel Function dùng service_role mới được đọc/ghi.
