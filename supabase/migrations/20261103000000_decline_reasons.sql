-- Declining with a reason, and putting a declined suggestion back.
--
-- Braxton's call (11/28/26): the student can say why they decline a suggestion. With a reason, the
-- suggestion leaves the text but stays in the margin with it, and the person who suggested it can
-- withdraw it, or put it back (open again) with an optional note on why it should go in. The
-- connector can do the same with its own suggestions (read them, withdraw, put back), and decline
-- one with a reason for the student when they ask it to.

alter table public.suggestions
  add column if not exists decline_reason text not null default '' check (length(decline_reason) <= 1000),
  add column if not exists again_note text not null default '' check (length(again_note) <= 1000);

-- Who may change what:
-- - the student resolves (accepts, declines, reopens) and writes the reason; never the content or
--   the suggester's note;
-- - the suggester rewords their own open suggestion, or puts their declined one back as it was,
--   with a note; never the student's reason;
-- - a connector function, which has checked its link itself, says so (average_app.connector) and
--   may change the status, the reason and the note, never the content.
create or replace function public.check_suggestion_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d uuid := public.piece_desk(old.piece_id);
  content_changed boolean := new.kind <> old.kind or new.anchor_from <> old.anchor_from
    or new.anchor_to is distinct from old.anchor_to or new.quote <> old.quote or new.body <> old.body
    or new.note <> old.note;
  by_connector boolean := coalesce(current_setting('average_app.connector', true), '') <> '';
begin
  if new.id <> old.id or new.piece_id <> old.piece_id or new.author_id <> old.author_id
     or new.source <> old.source then
    raise exception 'those fields cannot change';
  end if;
  if by_connector then
    if content_changed then raise exception 'the connector does not edit a suggestion'; end if;
    if new.status is distinct from old.status then
      new.resolved_at := case when new.status = 'open' then null else now() end;
      new.resolved_by := case when new.status = 'open' then null else (select owner_id from public.desks where id = d) end;
    end if;
  elsif public.is_desk_owner(d) then
    if old.author_id = auth.uid() and old.source <> 'ai' and old.status = 'open' and new.status = 'open' then
      null; -- the student rewording their own open suggestion
    else
      if content_changed or new.again_note <> old.again_note then
        raise exception 'the student accepts or declines, and does not edit, a suggestion';
      end if;
      new.resolved_at := case when new.status = 'open' then null else now() end;
      new.resolved_by := case when new.status = 'open' then null else auth.uid() end;
    end if;
  elsif old.author_id = auth.uid() then
    if new.decline_reason <> old.decline_reason then
      raise exception 'the reason is the student''s';
    end if;
    if old.status = 'open' and new.status = 'open' then
      null; -- rewording their own open suggestion
    elsif old.status = 'declined' and new.status = 'open' then
      if content_changed then raise exception 'a declined suggestion goes back as it was'; end if;
      new.resolved_at := null;
      new.resolved_by := null;
    else
      raise exception 'only the student resolves a suggestion';
    end if;
  else
    raise exception 'not allowed';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- A new suggestion has no reason or note yet.
drop policy if exists "make suggestions" on public.suggestions;
create policy "make suggestions" on public.suggestions
  for insert with check (
    author_id = auth.uid() and status = 'open' and decline_reason = '' and again_note = ''
    and public.can_suggest_desk(public.piece_desk(piece_id))
  );

-- The suggester can withdraw one that was declined, too (it leaves the margin).
drop policy if exists "withdraw own suggestions" on public.suggestions;
create policy "withdraw own suggestions" on public.suggestions
  for delete using (author_id = auth.uid() and status in ('open', 'declined'));

-- What read_piece shows: each waiting suggestion's id, whether this assistant left it, and the
-- talk about it; and the ones declined with a reason, which wait in the margin.
create or replace function public.connector_piece(token text, piece uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  p public.pieces;
begin
  select * into p from public.pieces where id = piece and desk_id = l.desk_id;
  if not found then raise exception 'No piece with that id on this desk.'; end if;
  return jsonb_build_object(
    'id', p.id, 'title', p.title, 'prompt', p.prompt, 'status', p.status, 'notes', p.notes,
    'limit_kind', p.limit_kind, 'limit_value', p.limit_value,
    'doc_state', p.doc_state,
    'updates', coalesce((select jsonb_agg(u."update" order by u.id) from public.piece_updates u where u.piece_id = p.id), '[]'::jsonb),
    'college', (select jsonb_build_object('id', c.id, 'name', c.name, 'ai_policy', c.ai_policy,
                                          'deadline', c.deadline, 'research', c.research)
                  from public.colleges c where c.id = p.college_id),
    'other_pieces', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'prompt', o.prompt,
                                          'text', o.plain_text, 'status', o.status) order by o.sort, o.created_at)
      from public.pieces o
      where o.desk_id = l.desk_id and o.id <> p.id
        and o.college_id is not distinct from p.college_id), '[]'::jsonb),
    'open_suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'author', s.author_name, 'source', s.source, 'kind', s.kind,
                                          'quote', s.quote, 'body', s.body, 'note', s.note,
                                          'decline_reason', s.decline_reason, 'again_note', s.again_note,
                                          'mine', s.source = 'ai' and s.author_name = l.label) order by s.created_at)
      from public.suggestions s where s.piece_id = p.id and s.status = 'open'), '[]'::jsonb),
    'declined_suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'author', s.author_name, 'source', s.source, 'kind', s.kind,
                                          'quote', s.quote, 'body', s.body, 'note', s.note,
                                          'decline_reason', s.decline_reason, 'again_note', s.again_note,
                                          'mine', s.source = 'ai' and s.author_name = l.label) order by s.created_at)
      from public.suggestions s where s.piece_id = p.id and s.status = 'declined' and s.decline_reason <> ''), '[]'::jsonb),
    'student', (select jsonb_build_object('name', pr.display_name, 'about', pr.about)
                  from public.desks d join public.profiles pr on pr.id = d.owner_id where d.id = l.desk_id)
  );
end;
$$;

-- Withdrawing takes back this assistant's declined ones too.
create or replace function public.connector_withdraw_suggestions(token text, piece uuid, ids uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  n integer;
begin
  if not exists (select 1 from public.pieces where id = piece and desk_id = l.desk_id) then
    raise exception 'No piece with that id on this desk.';
  end if;
  delete from public.suggestions s
   where s.piece_id = piece and s.status in ('open', 'declined') and s.source = 'ai' and s.author_name = l.label
     and (ids is null or s.id = any (ids));
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Put this assistant's declined suggestions back (open again, as they were), each with an optional
-- note on why. rows: [{id, note}]. Returns how many went back.
create or replace function public.connector_put_back_suggestions(token text, piece uuid, rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  r jsonb;
  n integer := 0;
  k integer;
begin
  perform public.connector_allow(token, 'suggest');
  if not exists (select 1 from public.pieces where id = piece and desk_id = l.desk_id) then
    raise exception 'No piece with that id on this desk.';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) = 0 or jsonb_array_length(rows) > 100 then
    raise exception 'Put back between 1 and 100 suggestions at a time.';
  end if;
  perform set_config('average_app.connector', l.label, true);
  for r in select * from jsonb_array_elements(rows) loop
    update public.suggestions s
       set status = 'open', again_note = left(coalesce(r ->> 'note', ''), 1000)
     where s.id = (r ->> 'id')::uuid and s.piece_id = piece and s.status = 'declined'
       and s.source = 'ai' and s.author_name = l.label;
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  perform set_config('average_app.connector', '', true);
  return n;
end;
$$;
revoke all on function public.connector_put_back_suggestions(text, uuid, jsonb) from public;
grant execute on function public.connector_put_back_suggestions(text, uuid, jsonb) to anon, authenticated;

-- Decline suggestions for the student, when they ask, each with an optional reason the suggester
-- reads. rows: [{id, reason}]. Comments are resolved in the app, not declined. Needs the
-- permission to write essays (it decides for the student). Returns how many were declined.
create or replace function public.connector_decline_suggestions(token text, piece uuid, rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  r jsonb;
  n integer := 0;
  k integer;
begin
  perform public.connector_allow(token, 'edit');
  if not exists (select 1 from public.pieces where id = piece and desk_id = l.desk_id) then
    raise exception 'No piece with that id on this desk.';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) = 0 or jsonb_array_length(rows) > 100 then
    raise exception 'Decline between 1 and 100 suggestions at a time.';
  end if;
  perform set_config('average_app.connector', l.label, true);
  for r in select * from jsonb_array_elements(rows) loop
    update public.suggestions s
       set status = 'declined', decline_reason = left(coalesce(r ->> 'reason', ''), 1000)
     where s.id = (r ->> 'id')::uuid and s.piece_id = piece and s.status = 'open' and s.kind <> 'comment';
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  perform set_config('average_app.connector', '', true);
  return n;
end;
$$;
revoke all on function public.connector_decline_suggestions(text, uuid, jsonb) from public;
grant execute on function public.connector_decline_suggestions(text, uuid, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
