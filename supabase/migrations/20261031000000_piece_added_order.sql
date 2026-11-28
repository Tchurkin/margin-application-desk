-- Pieces keep the order they were added in.
--
-- A desk lists a college's pieces by sort (always 0), then created_at. now() is the start of the
-- transaction, so every piece set_up_colleges added in one call had the same created_at, and the
-- database handed them back in any order: the tabs and the board swapped them between page loads.
-- clock_timestamp() moves on within a transaction, so pieces added together keep their order.

alter table public.pieces alter column created_at set default clock_timestamp();

-- Pieces already tied: spread them a microsecond apart, in id order (the app's own tiebreak),
-- so the connector's listings agree with the app.
with tied as (
  select id, row_number() over (partition by desk_id, created_at order by id) - 1 as n
    from public.pieces
)
update public.pieces p
   set created_at = p.created_at + make_interval(secs => t.n / 1000000.0)
  from tied t
 where t.id = p.id and t.n > 0;
