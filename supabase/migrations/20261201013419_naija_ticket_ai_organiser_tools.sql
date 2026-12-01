-- Read-only AI projection. Reuses verified sales and inventory snapshots; never
-- reconciles with Paystack or updates financial/event/ticket records.
create function public.ai_read_organiser(p_user uuid,p_org uuid,p_kind text,p_events uuid[] default '{}') returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; count_events integer; kind text;
begin
 if not exists(select 1 from public.organiser_memberships where user_id=p_user and organiser_id=p_org)
 or exists(select 1 from public.organisers where id=p_org and is_test)
 then raise exception 'Organiser access required.' using errcode='NT403'; end if;
 if p_kind is null or p_kind not in ('events','availability','sales','payments','links') or p_events is null or cardinality(p_events)>10
 then raise exception 'Invalid report.' using errcode='NT400'; end if;
 if exists(select 1 from unnest(p_events) requested(id) where not exists(select 1 from public.events e where e.id=requested.id and e.organiser_id=p_org and not e.is_test))
 then raise exception 'Event not found.' using errcode='NT404'; end if;
 select count(*) into count_events from public.events e where e.organiser_id=p_org and not e.is_test and (cardinality(p_events)=0 or e.id=any(p_events));
 if p_kind='events' then
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'title',left(e.title,120),'status',e.status,'city',left(e.city,80),'startsAt',e.starts_at,'endsAt',e.ends_at) order by e.starts_at desc),'[]'::jsonb) into result
  from (select * from public.events e where e.organiser_id=p_org and not e.is_test and (cardinality(p_events)=0 or e.id=any(p_events)) order by e.starts_at desc,e.id limit 25) e;
 elsif p_kind='availability' then
  if cardinality(p_events)<>1 then raise exception 'Select one event.' using errcode='NT400'; end if;
  if (select count(*) from public.ticket_types where event_id=p_events[1] and active)>50 then raise exception 'Too many ticket types for this report.' using errcode='NT400'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('ticketTypeId',t.id,'name',left(t.ticket->>'name',100),'priceKobo',t.ticket->>'price_kobo','priceKind',t.ticket->>'price_kind','admissionsPerPackage',t.ticket->'admissions_per_ticket','saleStatus',case when not exists(select 1 from public.events ev where ev.id=p_events[1] and ev.status='published' and ev.ends_at>now()) then 'closed' else t.ticket->>'sale_status' end,'remainingAdmissions',t.availability->'remaining_admissions','remainingPackages',t.availability->'remaining_packages') order by t.sort_order,t.id),'[]'::jsonb) into result from public.integration_ticket_snapshot(p_events[1]) t;
 elsif p_kind='sales' then
  select jsonb_build_object('totals',jsonb_build_object('ticketsSold',coalesce(sum(s.tickets_sold),0)::text,'revenueKobo',coalesce(sum(s.revenue_kobo),0)::text,'remainingAdmissions',coalesce(sum(s.inventory_remaining),0)::text,'heldAdmissions',coalesce(sum(s.inventory_reserved),0)::text),
   'events',coalesce((select jsonb_agg(row order by starts_at desc,event_id) from(
    select s2.starts_at,s2.event_id,jsonb_build_object('eventId',s2.event_id,'title',left(s2.event_title,120),'ticketsSold',s2.tickets_sold::text,'revenueKobo',s2.revenue_kobo::text,'remainingAdmissions',s2.inventory_remaining::text,'heldAdmissions',s2.inventory_reserved::text) row
    from public.organiser_sales_analytics(p_user) s2 join public.events e2 on e2.id=s2.event_id
    where e2.organiser_id=p_org and not e2.is_test and (cardinality(p_events)=0 or e2.id=any(p_events)) order by s2.starts_at desc,s2.event_id limit 25
   ) ranked),'[]'::jsonb),
   'basis','Verified orders; issued valid/used admissions; ticket revenue after discounts and completed refunds, excluding service fees. Mirrors organiser dashboard accounting; historical main-site Test payments may be included. Not a payout or bank balance.')
  into result from public.organiser_sales_analytics(p_user) s join public.events e on e.id=s.event_id
  where e.organiser_id=p_org and not e.is_test and (cardinality(p_events)=0 or e.id=any(p_events));
 elsif p_kind='payments' then
  with scoped as(
   select o.* from public.orders o join public.events e on e.id=o.event_id
   where e.organiser_id=p_org and not e.is_test and not o.is_test and (cardinality(p_events)=0 or e.id=any(p_events))
  ), verified as(
   select o.id,o.total_kobo,coalesce(p.payment_environment,'unknown') environment,
    coalesce((select sum(coalesce(r.amount_kobo,o.subtotal_kobo-o.discount_kobo)) from public.refunds r where r.order_id=o.id and r.status='completed'),0) refund_kobo
   from scoped o join lateral(select p.payment_environment from public.payments p where p.order_id=o.id and p.status in ('verified','refunded') and p.verified_at is not null and p.amount_kobo=o.total_kobo and p.currency='NGN' order by p.verified_at desc,p.id limit 1)p on true
  )
  select jsonb_build_object('orderStatuses',coalesce((select jsonb_agg(jsonb_build_object('status',status,'orders',n))from(select status,count(*) n from scoped group by status)s),'[]'::jsonb),
   'verifiedByEnvironment',coalesce((select jsonb_agg(jsonb_build_object('environment',environment,'orders',n,'collectedKobo',collected::text,'completedRefundsKobo',refunds::text,'recordedNetKobo',net::text))from(select environment,count(*) n,sum(total_kobo)collected,sum(refund_kobo)refunds,sum(greatest(0,total_kobo-refund_kobo))net from verified group by environment)v),'[]'::jsonb),
   'basis','Recorded provider-verified NGN order totals including service fees, grouped by recorded payment environment. Refunds are completed recorded refunds. No provider reconciliation or settlement lookup was performed.') into result;
 else
  if not public.integration_manager(p_user,p_org) then raise exception 'Integration management permission required.' using errcode='NT403'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('eventId',e.id,'title',left(e.title,120),'publicId',l.public_id,'environment',l.environment)),'[]'::jsonb) into result
  from public.integration_hosted_links l join public.integrations a on a.id=l.integration_id
  join public.events e on e.id=l.event_id and e.organiser_id=p_org
  join public.integration_event_grants g on g.integration_id=a.id and g.event_id=e.id and g.organiser_id=p_org
  where l.organiser_id=p_org and a.organiser_id=p_org and a.status='active' and a.removed_at is null and a.admin_suspended_at is null
  and l.enabled and l.environment='live' and e.status='published' and e.ends_at>now() and not e.is_test
  and public.integration_manager(l.managed_by,p_org) and (cardinality(p_events)=0 or e.id=any(p_events));
 end if;
 return jsonb_build_object('kind',p_kind,'asOf',now(),'currency','NGN','totalEvents',count_events,'truncated',p_kind in ('events','sales') and count_events>25,'data',result);
end; $$;
revoke all on function public.ai_read_organiser(uuid,uuid,text,uuid[]) from public,anon,authenticated;
grant execute on function public.ai_read_organiser(uuid,uuid,text,uuid[]) to service_role;
