create table public.project_creation_permissions (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.project_creation_permissions enable row level security;
revoke all on public.project_creation_permissions from public, anon, authenticated;
grant select on public.project_creation_permissions to authenticated;

create policy "Read own project creation permission"
on public.project_creation_permissions for select to authenticated
using (user_id = (select auth.uid()));

create policy "Require permission to create a project"
on public.projects as restrictive for insert to authenticated, anon
with check (
  owner_user_id = (select auth.uid())
  and char_length(btrim(name)) between 1 and 120
  and exists (
    select 1 from public.project_creation_permissions
    where user_id = (select auth.uid())
  )
);
