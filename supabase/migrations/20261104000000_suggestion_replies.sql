-- Replies on a suggestion or comment, without resolving it.
--
-- Braxton's call (11/28/26): anyone who can suggest on a desk (the student, and people with
-- suggest or edit access) can reply under a suggestion or comment waiting in the margin, or one
-- declined with a reason, to talk it over without accepting or declining it. Replies are live
-- for everyone who can read the desk; each author can delete their own. The connector reads them
-- in read_piece and replies too (reply_to_suggestions). Replies go with their suggestion.

create table if not exists public.suggestion_replies (
  id            uuid primary key default gen_random_uuid(),
  suggestion_id uuid not null references public.suggestions (id) on delete cascade,
  -- The suggestion's piece, so a piece's replies can be read and followed live in one go.
  piece_id      uuid not null references public.pieces (id) on delete cascade,
  author_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  author_name   text not null default '' check (length(author_name) <= 80),
  source        text not null default 'person' check (source in ('person', 'ai')),
  body          text not null check (length(btrim(body)) > 0 and length(body) <= 2000),
  created_at    timestamptz not null default now()
);
create index if not exists suggestion_replies_suggestion on public.suggestion_replies (suggestion_id, created_at);
create index if not exists suggestion_replies_piece on public.suggestion_replies (piece_id);

-- A reply goes on a suggestion of the piece it names, still in the margin: open, or declined with
-- a reason. Its time is the server's.
create or replace function public.check_suggestion_reply()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  s public.suggestions;
begin
  select * into s from public.suggestions where id = new.suggestion_id;
  if not found or s.piece_id <> new.piece_id then
    raise exception 'That suggestion isn''t on this piece.';
  end if;
  if not (s.status = 'open' or (s.status = 'declined' and s.decline_reason <> '')) then
    raise exception 'That suggestion has been dealt with.';
  end if;
  new.created_at := now();
  return new;
end;
$$;
drop trigger if exists suggestion_replies_check on public.suggestion_replies;
create trigger suggestion_replies_check
  before insert on public.suggestion_replies
  for each row execute function public.check_suggestion_reply();

alter table public.suggestion_replies enable row level security;

drop policy if exists "read replies" on public.suggestion_replies;
create policy "read replies" on public.suggestion_replies
  for select using (public.can_read_desk(public.piece_desk(piece_id)));
drop policy if exists "reply to suggestions" on public.suggestion_replies;
create policy "reply to suggestions" on public.suggestion_replies
  for insert with check (
    author_id = auth.uid() and source = 'person'
    and public.can_suggest_desk(public.piece_desk(piece_id))
  );
-- The assistant's replies carry the student's id (source 'ai'): the student's delete leaves them.
drop policy if exists "delete own replies" on public.suggestion_replies;
create policy "delete own replies" on public.suggestion_replies
  for delete using (author_id = auth.uid() and source = 'person');

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'suggestion_replies') then
    alter publication supabase_realtime add table public.suggestion_replies;
  end if;
end;
$$;

-- A suggestion's replies, oldest first, as read_piece shows them: who (the student, this
-- assistant, or someone else by name) and what they said.
create or replace function public.connector_suggestion_replies(s uuid, label text, owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'author', r.author_name, 'source', r.source, 'body', r.body,
           'student', r.author_id = owner and r.source = 'person',
           'mine', r.source = 'ai' and r.author_name = label) order by r.created_at), '[]'::jsonb)
    from public.suggestion_replies r where r.suggestion_id = s;
$$;
revoke all on function public.connector_suggestion_replies(uuid, text, uuid) from public, anon, authenticated;

-- read_piece: each waiting suggestion's replies too.
create or replace function public.connector_piece(token text, piece uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  p public.pieces;
  owner uuid;
begin
  select * into p from public.pieces where id = piece and desk_id = l.desk_id;
  if not found then raise exception 'No piece with that id on this desk.'; end if;
  select owner_id into owner from public.desks where id = l.desk_id;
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
                                          'mine', s.source = 'ai' and s.author_name = l.label,
                                          'replies', public.connector_suggestion_replies(s.id, l.label, owner)) order by s.created_at)
      from public.suggestions s where s.piece_id = p.id and s.status = 'open'), '[]'::jsonb),
    'declined_suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'author', s.author_name, 'source', s.source, 'kind', s.kind,
                                          'quote', s.quote, 'body', s.body, 'note', s.note,
                                          'decline_reason', s.decline_reason, 'again_note', s.again_note,
                                          'mine', s.source = 'ai' and s.author_name = l.label,
                                          'replies', public.connector_suggestion_replies(s.id, l.label, owner)) order by s.created_at)
      from public.suggestions s where s.piece_id = p.id and s.status = 'declined' and s.decline_reason <> ''), '[]'::jsonb),
    'student', (select jsonb_build_object('name', pr.display_name, 'about', pr.about)
                  from public.desks d join public.profiles pr on pr.id = d.owner_id where d.id = l.desk_id)
  );
end;
$$;

-- Reply under suggestions and comments (anyone's) still in the margin. rows: [{id, body}].
-- Returns how many replies went on; one whose suggestion was dealt with is skipped.
create or replace function public.connector_reply_to_suggestions(token text, piece uuid, rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare
  l public.connector_links := public.connector_link(token);
  owner uuid;
  r jsonb;
  n integer := 0;
  k integer;
begin
  perform public.connector_allow(token, 'suggest');
  if not exists (select 1 from public.pieces where id = piece and desk_id = l.desk_id) then
    raise exception 'No piece with that id on this desk.';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) = 0 or jsonb_array_length(rows) > 100 then
    raise exception 'Reply to between 1 and 100 suggestions at a time.';
  end if;
  select owner_id into owner from public.desks where id = l.desk_id;
  for r in select * from jsonb_array_elements(rows) loop
    if length(btrim(coalesce(r ->> 'body', ''))) = 0 or length(r ->> 'body') > 2000 then
      raise exception 'A reply needs text, at most 2000 characters.';
    end if;
    insert into public.suggestion_replies (suggestion_id, piece_id, author_id, author_name, source, body)
    select s.id, s.piece_id, owner, l.label, 'ai', btrim(r ->> 'body')
      from public.suggestions s
     where s.id = (r ->> 'id')::uuid and s.piece_id = piece
       and (s.status = 'open' or (s.status = 'declined' and s.decline_reason <> ''));
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end;
$$;
revoke all on function public.connector_reply_to_suggestions(text, uuid, jsonb) from public;
grant execute on function public.connector_reply_to_suggestions(text, uuid, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
