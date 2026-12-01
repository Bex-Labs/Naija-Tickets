-- Additive AI storage only. Does not modify payment/event/issuance functions.
create table public.ai_conversations (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id) on delete cascade,
 organiser_id uuid not null references public.organisers(id) on delete cascade,
 agent text not null default 'organiser' check(agent='organiser'),
 created_at timestamptz not null default now(),
 unique(id,user_id,organiser_id)
);
create index ai_conversations_owner on public.ai_conversations(user_id,created_at desc);
create table public.ai_turns (
 id uuid primary key default gen_random_uuid(),
 conversation_id uuid not null,
 user_id uuid not null,
 organiser_id uuid not null,
 status text not null default 'running' check(status in ('running','succeeded','failed','aborted')),
 reserved_tokens integer not null default 90000 check(reserved_tokens=90000),
 input_tokens integer not null default 0 check(input_tokens>=0),
 output_tokens integer not null default 0 check(output_tokens>=0),
 charged_tokens integer not null default 90000 check(charged_tokens between 0 and 90000),
 provider text not null default 'groq' check(provider='groq'),
 model text not null default 'openai/gpt-oss-120b' check(model='openai/gpt-oss-120b'),
 error_code text check(error_code ~ '^[A-Z_]{1,60}$'),
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '75 seconds',
 finished_at timestamptz,
 unique(id,conversation_id,user_id,organiser_id),
 foreign key(conversation_id,user_id,organiser_id) references public.ai_conversations(id,user_id,organiser_id) on delete cascade
);
create index ai_turns_budget on public.ai_turns(user_id,created_at desc);
create table public.ai_messages (
 id uuid primary key default gen_random_uuid(),
 turn_id uuid not null,
 conversation_id uuid not null,
 user_id uuid not null,
 organiser_id uuid not null,
 role text not null check(role in ('user','assistant')),
 content text not null check(char_length(content) between 1 and 16000),
 artifacts jsonb not null default '[]'::jsonb check(jsonb_typeof(artifacts)='array' and octet_length(artifacts::text)<=20000),
 created_at timestamptz not null default now(),
 unique(turn_id,role),
 foreign key(turn_id,conversation_id,user_id,organiser_id) references public.ai_turns(id,conversation_id,user_id,organiser_id) on delete cascade
);
create index ai_messages_history on public.ai_messages(conversation_id,created_at,id);
create table public.ai_tool_audits (
 id bigint generated always as identity primary key,
 turn_id uuid not null references public.ai_turns(id) on delete cascade,
 tool_name text not null check(tool_name ~ '^[a-z_]{1,80}$'),
 outcome text not null check(outcome in ('started','succeeded','denied','failed')),
 created_at timestamptz not null default now()
);
create index ai_tool_audits_turn on public.ai_tool_audits(turn_id,created_at);

alter table public.ai_conversations enable row level security;
alter table public.ai_turns enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ai_tool_audits enable row level security;
revoke all on public.ai_conversations,public.ai_turns,public.ai_messages,public.ai_tool_audits from public,anon,authenticated;
grant select on public.ai_conversations,public.ai_messages to authenticated;
grant all on public.ai_conversations,public.ai_turns,public.ai_messages,public.ai_tool_audits to service_role;
grant usage,select on sequence public.ai_tool_audits_id_seq to service_role;
create policy ai_conversations_private_read on public.ai_conversations for select to authenticated
 using(user_id=(select auth.uid()) and exists(select 1 from public.organiser_memberships m where m.user_id=(select auth.uid()) and m.organiser_id=ai_conversations.organiser_id));
create policy ai_messages_private_read on public.ai_messages for select to authenticated
 using(user_id=(select auth.uid()) and exists(select 1 from public.organiser_memberships m where m.user_id=(select auth.uid()) and m.organiser_id=ai_messages.organiser_id));

-- Fixed service-only entrypoints. Each rechecks database memberships; callers
-- cannot write assistant messages, audit results or budgets through the Data API.
create function public.ai_create_conversation(p_user uuid,p_org uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
 if not exists(select 1 from public.organiser_memberships where user_id=p_user and organiser_id=p_org)
 then raise exception 'Organiser access required.' using errcode='NT403'; end if;
 perform pg_advisory_xact_lock(hashtextextended('naija-ai:'||p_user::text,0));
 if (select count(*) from public.ai_conversations where user_id=p_user)>=100
 then raise exception 'Conversation limit reached.' using errcode='NT429'; end if;
 insert into public.ai_conversations(user_id,organiser_id) values(p_user,p_org) returning id into result;
 return result;
end; $$;
create function public.ai_begin_turn(p_user uuid,p_conversation uuid,p_message text) returns uuid
language plpgsql security definer set search_path='' as $$
declare c public.ai_conversations%rowtype; result uuid;
begin
 select * into c from public.ai_conversations where id=p_conversation and user_id=p_user;
 if not found or not exists(select 1 from public.organiser_memberships where user_id=p_user and organiser_id=c.organiser_id)
 then raise exception 'Conversation not found.' using errcode='NT404'; end if;
 if p_message is null or char_length(trim(p_message)) not between 1 and 2000
 then raise exception 'Invalid message.' using errcode='NT400'; end if;
 perform pg_advisory_xact_lock(hashtextextended('naija-ai:'||p_user::text,0));
 update public.ai_turns set status='aborted',finished_at=now(),error_code='LEASE_EXPIRED' where user_id=p_user and status='running' and expires_at<=now();
 if exists(select 1 from public.ai_turns where user_id=p_user and status='running')
 then raise exception 'Another AI response is still running.' using errcode='NT409'; end if;
 if (select count(*) from public.ai_turns where user_id=p_user and created_at>now()-interval '1 minute')>=8
 or (select count(*) from public.ai_turns where user_id=p_user and created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')>=100
 or (select coalesce(sum(charged_tokens),0) from public.ai_turns where user_id=p_user and created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')+90000>900000
 then raise exception 'AI usage limit reached. Try again later.' using errcode='NT429'; end if;
 if (select count(*) from public.ai_messages where conversation_id=c.id)>=200
 then raise exception 'Start a new conversation.' using errcode='NT409'; end if;
 insert into public.ai_turns(conversation_id,user_id,organiser_id) values(c.id,p_user,c.organiser_id) returning id into result;
 insert into public.ai_messages(turn_id,conversation_id,user_id,organiser_id,role,content)
 values(result,c.id,p_user,c.organiser_id,'user',trim(p_message));
 return result;
end; $$;
create function public.ai_finish_turn(p_user uuid,p_turn uuid,p_status text,p_content text,p_artifacts jsonb,p_input integer,p_output integer,p_error text default null) returns uuid
language plpgsql security definer set search_path='' as $$
declare t public.ai_turns%rowtype; result uuid;
begin
 select * into t from public.ai_turns where id=p_turn and user_id=p_user for update;
 if not found or t.status<>'running' or t.expires_at<=now() then raise exception 'AI turn is no longer active.' using errcode='NT409'; end if;
 if p_status not in ('succeeded','failed','aborted') or p_input<0 or p_output<0 or p_input+p_output>90000 or p_input is null or p_output is null
 then raise exception 'Invalid AI completion.' using errcode='NT400'; end if;
 if p_status='succeeded' then
  if not exists(select 1 from public.organiser_memberships where user_id=p_user and organiser_id=t.organiser_id)
  then raise exception 'Organiser access required.' using errcode='NT403'; end if;
  insert into public.ai_messages(turn_id,conversation_id,user_id,organiser_id,role,content,artifacts)
  values(t.id,t.conversation_id,t.user_id,t.organiser_id,'assistant',p_content,p_artifacts) returning id into result;
 end if;
 update public.ai_turns set status=p_status,input_tokens=p_input,output_tokens=p_output,
 charged_tokens=case when p_status='succeeded' then p_input+p_output else reserved_tokens end,
 error_code=p_error,finished_at=now() where id=p_turn;
 return result;
end; $$;
create function public.ai_audit_tool(p_user uuid,p_turn uuid,p_tool text,p_outcome text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from public.ai_turns where id=p_turn and user_id=p_user and status='running' and expires_at>now())
 then raise exception 'AI turn unavailable.' using errcode='NT409'; end if;
 insert into public.ai_tool_audits(turn_id,tool_name,outcome) values(p_turn,p_tool,p_outcome);
end; $$;
revoke all on function public.ai_create_conversation(uuid,uuid),public.ai_begin_turn(uuid,uuid,text),public.ai_finish_turn(uuid,uuid,text,text,jsonb,integer,integer,text),public.ai_audit_tool(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.ai_create_conversation(uuid,uuid),public.ai_begin_turn(uuid,uuid,text),public.ai_finish_turn(uuid,uuid,text,text,jsonb,integer,integer,text),public.ai_audit_tool(uuid,uuid,text,text) to service_role;
