create table if not exists public.messages (
  id bigint generated always as identity primary key,
  app text not null,
  sender text not null,
  body text not null default '',
  group_name text,
  received_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','done')),
  done_at timestamptz,
  snooze_until timestamptz
);
create index if not exists messages_pending_idx on public.messages (status, app, sender);
-- Accès uniquement via l'edge function (service role) : RLS sans policy = fermé au public
alter table public.messages enable row level security;
