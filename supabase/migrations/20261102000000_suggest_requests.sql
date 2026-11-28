-- The essay's Ask chat can ask for suggestions: a "suggest" request, answered with suggest_edits
-- (each change shows in the essay as a suggestion the student accepts or declines) and a short
-- reply in the chat. It sits in the essay's chat beside questions and rewrites, so the people the
-- desk is shared with read it there too.

alter table public.desk_requests drop constraint if exists desk_requests_kind_check;
alter table public.desk_requests add constraint desk_requests_kind_check
  check (kind in ('ask','polish','suggest','odds','interview','chat','transcript','rate'));

drop policy if exists "shared read the essay chat" on public.desk_requests;
create policy "shared read the essay chat" on public.desk_requests
  for select using (piece_id is not null and kind in ('ask', 'polish', 'suggest') and shared and status <> 'dismissed'
                    and public.can_read_desk(desk_id));
