-- Run after legacy-fixture.sql, modular_project_control.sql and project-roles.sql.
-- Apply drawing_revisions.sql before running these checks.
set role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',false);

insert into storage.objects(bucket_id,name) values
('project-drawings','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/11111111-1111-1111-1111-111111111111.pdf'),
('project-drawings','10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/22222222-2222-2222-2222-222222222222.pdf'),
('project-drawings','10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000002/33333333-3333-3333-3333-333333333333.pdf');

select public.release_drawing_revision(
 '10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',
 'MPC-1','Cabin layout','A','First release',
 '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/11111111-1111-1111-1111-111111111111.pdf');
select public.release_drawing_revision(
 '10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',
 'mpc-1','Cabin layout','B','Updated layout',
 '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/22222222-2222-2222-2222-222222222222.pdf');
select public.release_drawing_revision(
 '10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',
 'mpc-1','Cabin layout','B','Updated layout',
 '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/22222222-2222-2222-2222-222222222222.pdf');
select public.release_drawing_revision(
 '10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002',
 'MPC-1','Separate project','A','First release',
 '10000000-0000-0000-0000-000000000002/20000000-0000-0000-0000-000000000002/33333333-3333-3333-3333-333333333333.pdf');

do $$ begin
  if (select count(*) from public.drawing_revisions)<>3
    or (select revision from public.drawing_revisions
        where project_id='10000000-0000-0000-0000-000000000001' order by id desc limit 1)<>'B'
    then raise exception 'Current drawing or immutable history is incorrect'; end if;
end $$;

select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000002',false);
do $$ begin
  if (select count(*) from public.drawing_revisions)<>2
    or (select count(*) from storage.objects where bucket_id='project-drawings')<>2
    then raise exception 'Observer must only see drawings in their project'; end if;
  begin
    perform public.release_drawing_revision(
      '10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',
      'MPC-1','Cabin layout','C','Unauthorized change',
      '10000000-0000-0000-0000-000000000001/20000000-0000-0000-0000-000000000001/22222222-2222-2222-2222-222222222222.pdf');
    raise exception 'Observer must not release drawings';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- Remove the membership but retain the legacy task assignment.
delete from public.project_memberships where user_id='30000000-0000-0000-0000-000000000002';
set role authenticated;
do $$ begin
  if (select count(*) from public.drawing_revisions)<>2
    or (select count(*) from storage.objects where bucket_id='project-drawings')<>2
    then raise exception 'Resource drawing scope differs from task assignments'; end if;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000099',false);
do $$ begin
  if exists(select from public.drawing_revisions)
    or exists(select from storage.objects where bucket_id='project-drawings')
    then raise exception 'Drawing access leaked to an unrelated account'; end if;
end $$;
reset role;
