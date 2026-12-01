import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createPromoTestDatabase } from './test-support/promo-database.ts';
const migration = readFileSync(
  new URL(
    '../supabase/migrations/20261201012106_naija_ticket_ai_foundation.sql',
    import.meta.url,
  ),
  'utf8',
);
export const aiIds = {
  a: '10000000-0000-4000-8000-000000000001',
  b: '10000000-0000-4000-8000-000000000002',
  c: '10000000-0000-4000-8000-000000000003',
  orgA: '20000000-0000-4000-8000-000000000001',
  orgB: '20000000-0000-4000-8000-000000000002',
};
void test('AI database enforces private RLS, member revocation, durable quotas and immutable messages/audits', async () => {
  const db = await createPromoTestDatabase();
  const { a, b, c, orgA, orgB } = aiIds;
  try {
    await db.exec(migration);
    await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema public,auth to authenticated; grant select on public.organiser_memberships to authenticated;
 insert into auth.users values('${a}'),('${b}'),('${c}');insert into public.profiles(id,full_name)values('${a}','Owner A'),('${b}','Owner B'),('${c}','Customer');
 insert into public.organisers(id,name,slug,contact_email)values('${orgA}','A','a','a@example.test'),('${orgB}','B','b','b@example.test');
 insert into public.organiser_memberships(organiser_id,user_id,title)values('${orgA}','${a}','Owner'),('${orgB}','${b}','Owner');`);
    const create = async (user = a, org = orgA) =>
      (
        await db.query<{ id: string }>(
          'select public.ai_create_conversation($1,$2) id',
          [user, org],
        )
      ).rows[0].id;
    const conversation = await create(),
      other = await create(b, orgB);
    await assert.rejects(create(a, orgB), /access required/);
    await assert.rejects(create(c, orgA), /access required/);
    const turn = (
      await db.query<{ id: string }>(
        'select public.ai_begin_turn($1,$2,$3) id',
        [a, conversation, 'hello'],
      )
    ).rows[0].id;
    await assert.rejects(
      db.query('select public.ai_begin_turn($1,$2,$3)', [
        a,
        conversation,
        'second',
      ]),
      /still running/,
    );
    await assert.rejects(
      db.query('select public.ai_begin_turn($1,$2,$3)', [
        b,
        conversation,
        'steal',
      ]),
      /not found/,
    );
    await db.query('select public.ai_audit_tool($1,$2,$3,$4)', [
      a,
      turn,
      'get_agent_capabilities',
      'succeeded',
    ]);
    await db.query(
      "select public.ai_finish_turn($1,$2,'succeeded','Read-only answer','[]',20,10,null)",
      [a, turn],
    );
    assert.equal(
      (
        await db.query<{ charged_tokens: number }>(
          'select charged_tokens from public.ai_turns where id=$1',
          [turn],
        )
      ).rows[0].charged_tokens,
      30,
    );
    await db.exec(
      `set role authenticated;select set_config('request.jwt.claim.sub','${b}',false);`,
    );
    assert.equal(
      (await db.query('select * from public.ai_messages')).rows.length,
      0,
    );
    assert.equal(
      (await db.query('select id from public.ai_conversations')).rows.length,
      1,
    );
    await assert.rejects(
      db.query(
        "insert into public.ai_tool_audits(turn_id,tool_name,outcome)values($1,'execute_sql','succeeded')",
        [turn],
      ),
      /permission denied/,
    );
    await assert.rejects(
      db.query("select public.ai_begin_turn($1,$2,'forge')", [b, other]),
      /permission denied/,
    );
    await db.exec(`select set_config('request.jwt.claim.sub','${a}',false);`);
    assert.equal(
      (await db.query('select * from public.ai_messages')).rows.length,
      2,
    );
    await assert.rejects(
      db.query("update public.ai_messages set content='forged'"),
      /permission denied/,
    );
    await db.exec(
      `reset role;delete from public.organiser_memberships where user_id='${a}';set role authenticated;`,
    );
    assert.equal(
      (await db.query('select * from public.ai_conversations')).rows.length,
      0,
    );
    assert.equal(
      (await db.query('select * from public.ai_messages')).rows.length,
      0,
    );
    await db.exec(
      `reset role;insert into public.organiser_memberships(organiser_id,user_id,title)values('${orgA}','${a}','Owner');`,
    );
    for (let n = 0; n < 7; n++) {
      const t = (
        await db.query<{ id: string }>(
          'select public.ai_begin_turn($1,$2,$3) id',
          [a, conversation, `question ${n}`],
        )
      ).rows[0].id;
      await db.query(
        "select public.ai_finish_turn($1,$2,'succeeded','Answer','[]',20,10,null)",
        [a, t],
      );
    }
    await assert.rejects(
      db.query("select public.ai_begin_turn($1,$2,'rate limit')", [
        a,
        conversation,
      ]),
      /usage limit/,
    );
    await db.exec(
      `update public.ai_turns set created_at=now()-interval '2 minutes';`,
    );
    const expired = (
      await db.query<{ id: string }>(
        'select public.ai_begin_turn($1,$2,$3) id',
        [a, conversation, 'expired turn'],
      )
    ).rows[0].id;
    await db.query(
      "update public.ai_turns set expires_at=now()-interval '1 second' where id=$1",
      [expired],
    );
    const newTurn = (
      await db.query<{ id: string }>(
        'select public.ai_begin_turn($1,$2,$3) id',
        [a, conversation, 'recover'],
      )
    ).rows[0].id;
    assert.equal(
      (
        await db.query<{ status: string }>(
          'select status from public.ai_turns where id=$1',
          [expired],
        )
      ).rows[0].status,
      'aborted',
    );
    await db.query(
      "select public.ai_finish_turn($1,$2,'failed','','[]',0,0,'PROVIDER_ERROR')",
      [a, newTurn],
    );
    assert.equal(
      (
        await db.query<{ charged_tokens: number }>(
          'select charged_tokens from public.ai_turns where id=$1',
          [newTurn],
        )
      ).rows[0].charged_tokens,
      90000,
    );
    await db.exec(
      "update public.ai_turns set charged_tokens=90000,created_at=now()-interval '2 minutes';",
    );
    await assert.rejects(
      db.query("select public.ai_begin_turn($1,$2,'daily budget')", [
        a,
        conversation,
      ]),
      /usage limit/,
    );
    await db.exec(
      "update public.ai_turns set created_at=now()-interval '1 day';",
    );
    assert.ok(
      (
        await db.query<{ id: string }>(
          "select public.ai_begin_turn($1,$2,'new day') id",
          [a, conversation],
        )
      ).rows[0].id,
    );
  } finally {
    await db.close();
  }
});
