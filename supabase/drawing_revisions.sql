-- Apply after modular_project_control.sql.
begin;
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('project-drawings', 'project-drawings', false, 20971520, array['application/pdf']);

create table public.drawing_revisions (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  drawing_number text not null check (char_length(drawing_number) between 1 and 80),
  title text not null check (char_length(title) between 1 and 180),
  revision text not null check (char_length(revision) between 1 and 40),
  change_note text not null check (char_length(change_note) between 1 and 1000),
  storage_path text not null unique,
  released_at timestamptz not null default clock_timestamp(),
  released_by uuid not null default auth.uid(),
  unique (project_id, drawing_number, revision)
);
create index drawing_revisions_project_order on public.drawing_revisions(project_id, id desc);
alter table public.drawing_revisions enable row level security;
revoke all on public.drawing_revisions from public, anon, authenticated;
grant select on public.drawing_revisions to authenticated;

create policy drawing_revision_read on public.drawing_revisions for select to authenticated using (
  public.is_project_owner(project_id)
  or private.project_member_role(project_id) is not null
  or private.has_assigned_task_access(task_id)
);

create function private.can_upload_drawing(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.tasks t
    where t.project_id::text=split_part(p_path,'/',1)
      and t.id::text=split_part(p_path,'/',2)
      and t.active and not t.is_summary and public.is_project_owner(t.project_id)
  ) and split_part(p_path,'/',3) ~ '^[0-9a-f-]{36}\.pdf$' and char_length(p_path)-char_length(replace(p_path,'/',''))=2
$$;
revoke all on function private.can_upload_drawing(text) from public, anon;
grant execute on function private.can_upload_drawing(text) to authenticated;

create policy drawing_file_upload on storage.objects for insert to authenticated with check (
  bucket_id='project-drawings' and private.can_upload_drawing(name)
);
create policy drawing_file_read on storage.objects for select to authenticated using (
  bucket_id='project-drawings' and exists (
    select 1 from public.drawing_revisions r where r.storage_path=objects.name
  )
);

-- Serialize releases for one drawing, and keep the published history immutable.
create function public.release_drawing_revision(
  p_project uuid, p_task uuid, p_number text, p_title text,
  p_revision text, p_note text, p_path text
) returns void language plpgsql security definer set search_path='' as $$
declare
  drawing_key text := upper(btrim(p_number));
begin
  if auth.uid() is null or not public.is_project_owner(p_project)
    or not private.can_upload_drawing(p_path)
    or split_part(p_path,'/',1)<>p_project::text
    or split_part(p_path,'/',2)<>p_task::text then
    raise exception 'Drawing release is not authorized' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project::text || '/' || drawing_key, 0));
  -- A retry after a lost response must not publish the same revision twice.
  if exists (select 1 from public.drawing_revisions
    where storage_path=p_path and project_id=p_project and task_id=p_task
      and drawing_number=drawing_key and revision=upper(btrim(p_revision))) then
    return;
  end if;
  if exists (select 1 from public.drawing_revisions where project_id=p_project
    and drawing_number=drawing_key and task_id<>p_task) then
    raise exception 'This drawing number is already linked to a different task';
  end if;
  if not exists (select 1 from storage.objects where bucket_id='project-drawings' and name=p_path) then
    raise exception 'The uploaded drawing PDF could not be found';
  end if;
  insert into public.drawing_revisions(project_id, task_id, drawing_number, title, revision, change_note, storage_path)
  values (p_project,p_task,drawing_key,btrim(p_title),upper(btrim(p_revision)),btrim(p_note),p_path);
end
$$;
revoke all on function public.release_drawing_revision(uuid,uuid,text,text,text,text,text) from public, anon;
grant execute on function public.release_drawing_revision(uuid,uuid,text,text,text,text,text) to authenticated;
commit;
