import assert from 'node:assert/strict';
import test from 'node:test';
import { createOperationsFixture } from './test-support/operations-database.ts';
import { hostedCheckoutMigration as migration } from './test-support/hosted-checkout-database.ts';
import { salesReport } from './ai/organiser-tools.ts';
void test('organiser AI SQL reuses real ticket engines, enforces event/role scope and returns only aggregate data', async () => {
  const fixture = await createOperationsFixture('live');
  const { db, ids, app } = fixture;
  const tool = async (
    kind: string,
    events: string[] = [],
    user = ids.owner,
    org = ids.org,
  ) =>
    (
      await db.query<{ v: unknown }>(
        'select public.ai_read_organiser($1,$2,$3,$4::uuid[]) v',
        [user, org, kind, events],
      )
    ).rows[0].v;
  try {
    const paid = await fixture.buy(ids.group, 2, true);
    await fixture.buy(ids.group, 1, false);
    for (const name of [
      '202609200002_organiser_sales_analytics.sql',
      '202609200003_private_organiser_function_permissions.sql',
      '202610160004_integration_readiness.sql',
      '202610170001_hosted_checkout_links.sql',
      '202610170002_hosted_report_efficiency.sql',
      '202610180001_integration_lifecycle.sql',
      '202611120001_integrated_testing.sql',
      '202611130001_single_project_testing.sql',
      '20261201012106_naija_ticket_ai_foundation.sql',
      '20261201013419_naija_ticket_ai_organiser_tools.sql',
    ])
      await db.exec(migration(name));
    await db.query(
      "update public.orders set discount_kobo=50000,total_kobo=subtotal_kobo-50000+fee_kobo,status='partially_refunded' where id=$1",
      [paid.orderId],
    );
    await db.query(
      "update public.payments set amount_kobo=(select total_kobo from public.orders where id=$1),payment_environment='test' where order_id=$1",
      [paid.orderId],
    );
    await db.query(
      "insert into public.refunds(order_id,requested_by,reason,amount_kobo,status,provider_confirmed_at) values($1,$2,'Fixture refund',25000,'completed',now())",
      [paid.orderId, ids.owner],
    );
    await db.query(
      "update public.tickets set status='refunded' where id=(select t.id from public.tickets t join public.order_items oi on oi.id=t.order_item_id where oi.order_id=$1 limit 1)",
      [paid.orderId],
    );
    const sales = salesReport(await tool('sales'));
    assert.equal(sales.data.data.totals.revenueKobo, '8925000');
    assert.equal(sales.data.data.totals.ticketsSold, '9');
    assert.equal(sales.data.data.totals.heldAdmissions, '5');
    assert.equal(sales.data.data.totals.remainingAdmissions, '75');
    assert.equal(sales.artifact.rows[0].display, '₦89,250.00');
    const availability = (await tool('availability', [ids.event])) as {
      data: {
        ticketTypeId: string;
        remainingAdmissions: number;
        remainingPackages: number;
        admissionsPerPackage: number;
      }[];
    };
    const group = availability.data.find((t) => t.ticketTypeId === ids.group)!;
    assert.equal(group.admissionsPerPackage, 5);
    assert.equal(group.remainingAdmissions, 35);
    assert.equal(group.remainingPackages, 7);
    const payments = (await tool('payments')) as {
      data: {
        verifiedByEnvironment: {
          environment: string;
          orders: number;
          completedRefundsKobo: string;
        }[];
      };
    };
    assert.equal(payments.data.verifiedByEnvironment[0].environment, 'test');
    assert.equal(payments.data.verifiedByEnvironment[0].orders, 1);
    assert.equal(
      payments.data.verifiedByEnvironment[0].completedRefundsKobo,
      '25000',
    );
    const serial = JSON.stringify([sales, availability, payments]);
    for (const privateField of [
      'buyer@example.test',
      '08012345678',
      'qr_token',
      'purchaser_email',
      'provider_reference',
      'authorization_url',
      'invite_token',
    ])
      assert.ok(!serial.includes(privateField));
    // Foreign event IDs are rejected even if public; foreign tenant IDs are never
    // interpreted as a request to switch the selected conversation workspace.
    for (const kind of [
      'events',
      'availability',
      'sales',
      'payments',
      'links',
    ]) {
      await assert.rejects(tool(kind, [ids.otherEvent]), /Event not found/);
      await assert.rejects(
        tool(kind, [ids.event], ids.customer),
        /access required/,
      );
      await assert.rejects(
        tool(kind, [ids.event], ids.owner, ids.otherOrg),
        /access required/,
      );
    }
    await db.query(
      'insert into public.event_staff_assignments(event_id,staff_id,assigned_by)values($1,$2,$3)',
      [ids.event, ids.customer, ids.owner],
    );
    await assert.rejects(tool('sales', [], ids.customer), /access required/);
    await assert.rejects(tool('execute_sql'), /Invalid report/);
    await db.query(
      'insert into public.organiser_memberships(organiser_id,user_id,title)values($1,$2,$3)',
      [ids.otherOrg, ids.customer, 'Owner'],
    );
    const other = (await tool('events', [], ids.customer, ids.otherOrg)) as {
      data: { id: string }[];
    };
    assert.deepEqual(
      other.data.map((e) => e.id),
      [ids.otherEvent],
    );
    // Public links are retrieved, not created by the agent. No checkout access
    // hashes or return/cancel URL configuration enters its provider context.
    await db.query(
      "select public.manage_hosted_checkout_link($1,$2,$3,'live','https://partner.example/done','https://partner.example/done',true)",
      [ids.owner, app.id, ids.event],
    );
    const links = (await tool('links')) as { data: { publicId: string }[] };
    assert.match(links.data[0].publicId, /^nt_link_/);
    await db.exec('begin read only');
    for (const kind of ['events', 'sales', 'payments', 'links'])
      await tool(kind);
    await tool('availability', [ids.event]);
    await db.exec('rollback');
    const permissions = await db.query<{ bad: number }>(
      "select count(*)::integer bad from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and left(p.proname,3)='ai_' and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))",
    );
    assert.equal(permissions.rows[0].bad, 0);

    await db.query(
      "update public.integrations set status='disabled' where id=$1",
      [app.id],
    );
    assert.deepEqual(((await tool('links')) as { data: unknown[] }).data, []);
    await db.query(
      "update public.integrations set status='active' where id=$1",
      [app.id],
    );
    await db.query(
      'update public.organiser_memberships set can_manage_integrations=false where user_id=$1 and organiser_id=$2',
      [ids.owner, ids.org],
    );
    await assert.rejects(tool('links'), /permission required/);
    assert.equal(
      salesReport(await tool('sales')).data.data.totals.revenueKobo,
      '8925000',
    );
    const hiddenOrg = '20000000-0000-4000-8000-000000000099',
      hiddenEvent = '30000000-0000-4000-8000-000000000099';
    await db.query(
      "insert into public.organisers(id,name,slug,contact_email,is_test)values($1,'Test copy','test-copy','test@example.test',true)",
      [hiddenOrg],
    );
    await db.query(
      "insert into public.events(id,organiser_id,category_id,title,slug,presenter_line,description,venue_name,address,city,state,starts_at,ends_at,status)select $1,$2,category_id,'Hidden Test copy','hidden-test-copy',presenter_line,description,venue_name,address,city,state,starts_at,ends_at,status from public.events where id=$3",
      [hiddenEvent, hiddenOrg, ids.event],
    );
    await assert.rejects(tool('sales', [hiddenEvent]), /Event not found/);
    await db.exec('set role authenticated');
    await assert.rejects(
      db.query("select public.ai_read_organiser($1,$2,'sales','{}')", [
        ids.owner,
        ids.org,
      ]),
      /permission denied/,
    );
    await db.exec('reset role');
    await db.query(
      'delete from public.organiser_memberships where organiser_id=$1 and user_id=$2',
      [ids.org, ids.owner],
    );
    await assert.rejects(tool('events'), /access required/);
  } finally {
    await db.close();
  }
});
