-- ZuZweit – Gemeinsamer Planer: Supabase-Schema
-- Dieses SQL einmalig im Supabase SQL Editor ausführen.

create table if not exists public.planner_rooms (
  code text primary key,
  p1_name text not null default 'Alex',
  p2_name text not null default 'Sam',
  meals jsonb not null default '{}'::jsonb,
  notes jsonb not null default '[]'::jsonb,
  fav_items jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.planner_events (
  id text primary key,
  room_code text not null references public.planner_rooms(code) on delete cascade,
  title text not null,
  date text not null,
  time text not null default '',
  who text not null default 'both',
  note text not null default '',
  repeat text not null default '',
  repeat_until text not null default '',
  countdown boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.planner_shopping (
  id text primary key,
  room_code text not null references public.planner_rooms(code) on delete cascade,
  title text not null,
  qty text not null default '',
  category text not null default '',
  done boolean not null default false,
  by text not null default 'p1',
  updated_at timestamptz not null default now()
);

create table if not exists public.planner_goals (
  id text primary key,
  room_code text not null references public.planner_rooms(code) on delete cascade,
  title text not null,
  target numeric not null default 1,
  saved numeric not null default 0,
  deadline text not null default '',
  history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_events_room on public.planner_events(room_code);
create index if not exists idx_shopping_room on public.planner_shopping(room_code);
create index if not exists idx_goals_room on public.planner_goals(room_code);

-- Realtime aktivieren (damit Änderungen sofort auf dem zweiten Gerät erscheinen)
do $$
begin
  begin
    alter publication supabase_realtime add table public.planner_rooms;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.planner_events;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.planner_shopping;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.planner_goals;
  exception when duplicate_object then null;
  end;
end $$;

-- Row Level Security (RLS) aktivieren
alter table public.planner_rooms enable row level security;
alter table public.planner_events enable row level security;
alter table public.planner_shopping enable row level security;
alter table public.planner_goals enable row level security;

-- Berechtigungen für die Supabase-API-Rollen (anon / authenticated) explizit setzen
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.planner_rooms to anon, authenticated;
grant select, insert, update, delete on table public.planner_events to anon, authenticated;
grant select, insert, update, delete on table public.planner_shopping to anon, authenticated;
grant select, insert, update, delete on table public.planner_goals to anon, authenticated;

-- Einfache Starter-Policies für den schnellen privaten Einstieg mit langem Raum-Code.
-- Tipp: Wählt einen langen, schwer erratbaren Raum-Code (z. B. 20+ Zeichen)
-- oder ergänzt später Supabase Auth für echte Benutzerkonten.
drop policy if exists "rooms_all" on public.planner_rooms;
create policy "rooms_all" on public.planner_rooms for all using (true) with check (true);

drop policy if exists "events_all" on public.planner_events;
create policy "events_all" on public.planner_events for all using (true) with check (true);

drop policy if exists "shopping_all" on public.planner_shopping;
create policy "shopping_all" on public.planner_shopping for all using (true) with check (true);

drop policy if exists "goals_all" on public.planner_goals;
create policy "goals_all" on public.planner_goals for all using (true) with check (true);
