-- The connector puts a college's pieces in order (order_pieces).
--
-- Each piece of the college gets its own sort, from -n to -1, in the order given (any left out
-- keep their order after those), so pieces added later (sort 0) come after them. The app keeps
-- an order set this way as it is, and only sorts numbered pieces ("PIQ A", "Short answer 2")
-- among pieces that share a sort.

create or replace function public.connector_order_pieces(token text, college uuid, ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  total int;
begin
  perform public.connector_allow(token, 'manage');
  if college is not null and not exists (select 1 from public.colleges c where c.id = college and c.desk_id = l.desk_id) then
    raise exception 'No college with that id on this desk.';
  end if;
  if exists (
    select 1 from unnest(ids) as i(id)
     where not exists (select 1 from public.pieces p
                        where p.id = i.id and p.desk_id = l.desk_id and p.college_id is not distinct from college)
  ) then
    raise exception 'Some of those pieces aren''t in that college. Call list_my_desk to see each college''s pieces.';
  end if;
  select count(*) into total from public.pieces p where p.desk_id = l.desk_id and p.college_id is not distinct from college;
  with ranked as (
    select p.id, row_number() over (order by coalesce(array_position(ids, p.id), 1000000), p.sort, p.created_at, p.id) as n
      from public.pieces p
     where p.desk_id = l.desk_id and p.college_id is not distinct from college
  )
  update public.pieces p set sort = r.n - total - 1 from ranked r where p.id = r.id;
end;
$$;
revoke all on function public.connector_order_pieces(text, uuid, uuid[]) from public;
grant execute on function public.connector_order_pieces(text, uuid, uuid[]) to anon, authenticated;

notify pgrst, 'reload schema';
