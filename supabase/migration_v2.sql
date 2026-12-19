-- v2 : contacts (catégorie, VIP, ignoré)
create table if not exists public.contacts (
  app text not null,
  sender text not null,
  category text check (category in ('perso','asso','clients','taf')),
  vip boolean not null default false,
  muted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (app, sender)
);
alter table public.contacts enable row level security;
grant all on table public.contacts to service_role;
-- l'app passe uniquement par l'edge function : on ferme l'accès direct anon/authenticated
revoke all on table public.messages from anon, authenticated;
revoke all on table public.contacts from anon, authenticated;
-- nettoyage des codes de vérification déjà stockés
delete from public.messages
where body ~ '\m\d{4,8}\M'
  and body ~* '(votre code|your code|code de v[ée]rification|verification code|code de connexion|est votre code|is your code|ne le partagez)';
