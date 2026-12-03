import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { newFishCode } from '../fish-design.mjs';
import worker from './worker.mjs';

const schema = readFileSync(new URL('./migrations/0001_fish_market.sql', import.meta.url), 'utf8');
const stage = [[null, ['<', '#ffc349'], null, ['o', '#97dde9']]];
const design = {
  code: 'TQ-TEST-FJSH', name: 'Test fish', facing: 'left', price: 5,
  stages: [stage, stage, stage],
};
const author = 'a'.repeat(64);
const reader = 'b'.repeat(64);

function market(t) {
  const sqlite = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  sqlite.exec(schema);
  t.after(() => sqlite.close());
  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async () => statement.get(...values) ?? null,
            all: async () => ({ results: statement.all(...values) }),
            run: async () => statement.run(...values),
          };
        },
      };
    },
  };
  async function call(path, { body, token } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const request = new Request('https://aquarium.test/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const response = await worker.fetch(request, { DB });
    return { status: response.status, data: await response.json() };
  }
  return { call, sqlite };
}

test('publication is retryable and exposes artwork without author credentials', async t => {
  const { call } = market(t);
  assert.equal((await call('fish', { body: design })).status, 401);
  const posted = await call('fish', { body: design, token: author });
  assert.equal(posted.status, 201);
  assert.deepEqual(posted.data.stages[0], [[['<', '#ffc349'], null, ['o', '#97dde9']]]);
  assert.equal(posted.data.facing, 'left');
  assert.equal(posted.data.author_hash, undefined);
  assert.equal((await call('fish', { body: design, token: author })).status, 200);
  assert.equal((await call('fish', { body: design, token: reader })).status, 409);
  assert.deepEqual((await call('fish?sort=recent')).data.fish, [{
    code: design.code, name: design.name, price: 5, reviews: 0, facing: 'left', fry: posted.data.stages[0],
  }]);
  assert.equal((await call('fish/' + design.code)).data.comment, null);
  assert.equal((await call('game/tick', { body: {} })).status, 404);
  assert.equal((await call('fish/' + design.code + '/buy', { body: {} })).status, 404);
});

test('a reviewer may replace a short review and authors may update their own direction', async t => {
  const { call } = market(t);
  await call('fish', { body: design, token: author });
  const reviewPath = 'fish/' + design.code + '/comment';
  assert.equal((await call(reviewPath, { body: { comment: 'My fish' }, token: author })).status, 403);
  assert.equal((await call(reviewPath, { body: { comment: '长'.repeat(21) }, token: reader })).status, 400);
  await call(reviewPath, { body: { comment: '游得真好' }, token: reader });
  await call(reviewPath, { body: { comment: '我的评价' }, token: reader });
  const editPath = 'designs/' + design.code + '/facing';
  assert.equal((await call(editPath, { body: { facing: 'right' }, token: reader })).status, 403);
  assert.equal((await call(editPath, { body: { facing: 'right' }, token: author })).status, 200);
  const { data } = await call('fish/' + design.code);
  assert.equal(data.comment, '我的评价');
  assert.equal(data.reviews, 1);
  assert.equal(data.facing, 'right');
  assert.equal(data.reviewer_hash, undefined);
});

test('the default fish filter excludes player works', async t => {
  const { call } = market(t);
  const starter = { ...design, code: 'TQ-LUNA-JELY', name: 'Moon Jellyfish' };
  await call('fish', { body: starter, token: author });
  await call('fish', { body: design, token: reader });
  const result = await call('fish?sort=default');
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.fish.map(fish => fish.code), [starter.code]);
  assert.equal(result.data.before, null);
});

test('recent, random and popular pagination cover all work once', async t => {
  const { call, sqlite } = market(t);
  const count = 75;
  const add = sqlite.prepare(`INSERT INTO fish (code, author_hash, name, stages, price, facing, random_key, review_count)
    VALUES (?, 'author', 'Fish', ?, 0, 'left', ?, ?)`);
  const expected = new Set();
  for (let i = 0; i < count; i += 1) {
    const code = newFishCode();
    expected.add(code);
    add.run(code, JSON.stringify(design.stages), i * 55000000, i % 5);
  }
  for (const sort of ['recent', 'random', 'popular']) {
    let cursor = '';
    const seen = [];
    do {
      const result = await call(`fish?sort=${sort}${cursor ? '&before=' + cursor : ''}`);
      assert.equal(result.status, 200);
      seen.push(...result.data.fish);
      cursor = result.data.before;
      assert.ok(seen.length <= count, 'pagination repeated a page');
    } while (cursor);
    assert.equal(seen.length, count);
    assert.deepEqual(new Set(seen.map(item => item.code)), expected);
    if (sort === 'popular') {
      assert.ok(seen.every((item, i) => i === 0 || seen[i - 1].reviews >= item.reviews));
    }
  }
  assert.equal((await call('fish?sort=popular&before=random.0.1.1')).status, 400);
});
