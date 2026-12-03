import { MarketError, facingValue, fishCode, fishDesign, priceValue, textValue } from '../fish-design.mjs';
import starterFish from '../starter-fish.json' with { type: 'json' };

const pageSize = 24;
const pageLimit = pageSize + 1;
const maxRequestBytes = 16384;
const listColumns = "id, code, name, price, facing, random_key, review_count, json_extract(stages, '$[0]') AS fry";
const defaultFishCodes = starterFish.map(fish => fish.code);

function reply(body, status = 200) {
  return Response.json(body, {
    status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function randomKey() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

function publicFish(row, summary = false) {
  return {
    code: row.code, name: row.name, price: row.price, facing: row.facing, reviews: row.review_count,
    ...(summary ? { fry: JSON.parse(row.fry) } : { stages: JSON.parse(row.stages) }),
  };
}

function cursorValue(search, mode, length) {
  const token = search.get('before');
  if (!token) return null;
  const [prefix, ...parts] = token.split('.');
  const values = parts.map(Number);
  if (prefix !== mode || parts.length !== length || values.at(-1) <= 0
      || parts.some((part, index) => !/^\d{1,16}$/.test(part) || !Number.isSafeInteger(values[index]))) {
    throw new MarketError(400, 'Invalid position in the fish library.');
  }
  return values;
}

async function randomFish(db, cursor) {
  const [pivot, lastKey, lastId] = cursor || [randomKey(), null, null];
  const wrapped = lastKey !== null && lastKey < pivot;
  const first = wrapped ? [] : (await db.prepare(`SELECT ${listColumns} FROM fish
    WHERE (random_key, id) > (?, ?) ORDER BY random_key, id LIMIT ?`)
    .bind(lastKey ?? pivot, lastId ?? 0, pageLimit).all()).results;
  const remaining = pageLimit - first.length;
  if (!remaining) return { records: first, pivot };
  const second = (await db.prepare(`SELECT ${listColumns} FROM fish
    WHERE random_key < ? AND (random_key, id) > (?, ?) ORDER BY random_key, id LIMIT ?`)
    .bind(pivot, wrapped ? lastKey : 0, wrapped ? lastId : 0, remaining).all()).results;
  return { records: [...first, ...second], pivot };
}

async function listFish(db, search) {
  const mode = search.get('sort') || 'recent';
  if (mode === 'default') {
    const slots = defaultFishCodes.map(() => '?').join(', ');
    const { results } = await db.prepare(`SELECT ${listColumns} FROM fish
      WHERE code IN (${slots}) ORDER BY id DESC`).bind(...defaultFishCodes).all();
    return { fish: results.map(row => publicFish(row, true)), before: null };
  }
  let records;
  let pivot;
  if (mode === 'random') {
    ({ records, pivot } = await randomFish(db, cursorValue(search, mode, 3)));
  } else if (mode === 'popular') {
    const [count, id] = cursorValue(search, mode, 2) || [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    ({ results: records } = await db.prepare(`SELECT ${listColumns} FROM fish
      WHERE (review_count, id) < (?, ?) ORDER BY review_count DESC, id DESC LIMIT ?`)
      .bind(count, id, pageLimit).all());
  } else if (mode === 'recent') {
    const [id] = cursorValue(search, mode, 1) || [Number.MAX_SAFE_INTEGER];
    ({ results: records } = await db.prepare(`SELECT ${listColumns} FROM fish
      WHERE id < ? ORDER BY id DESC LIMIT ?`).bind(id, pageLimit).all());
  } else {
    throw new MarketError(400, 'Unknown sort order.');
  }
  const page = records.slice(0, pageSize);
  let before = null;
  if (records.length > pageSize) {
    const last = page.at(-1);
    if (mode === 'random') before = `random.${pivot}.${last.random_key}.${last.id}`;
    else if (mode === 'popular') before = `popular.${last.review_count}.${last.id}`;
    else before = `recent.${last.id}`;
  }
  return { fish: page.map(row => publicFish(row, true)), before };
}

async function firstFish(db, code) {
  const row = await db.prepare('SELECT * FROM fish WHERE code = ?').bind(code).first();
  if (!row) throw new MarketError(404, 'Fish not found. Check its code.');
  return row;
}

async function fishDetail(db, code) {
  const row = await firstFish(db, code);
  let review;
  if (row.review_count) {
    review = await db.prepare('SELECT comment FROM reviews WHERE fish_id = ? AND random_key >= ? ORDER BY random_key LIMIT 1')
      .bind(row.id, randomKey()).first();
    review ||= await db.prepare('SELECT comment FROM reviews WHERE fish_id = ? ORDER BY random_key LIMIT 1').bind(row.id).first();
  }
  return { ...publicFish(row), comment: review?.comment ?? null };
}

async function identity(request) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!token) throw new MarketError(401, 'Open the aquarium to restore your browser identity.');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token[1]));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readJSON(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    throw new MarketError(415, 'Send JSON data.');
  }
  if (Number(request.headers.get('Content-Length')) > maxRequestBytes) throw new MarketError(413, 'The request is too large.');
  if (!request.body) throw new MarketError(400, 'Invalid request data.');
  const bytes = new Uint8Array(maxRequestBytes);
  const reader = request.body.getReader();
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length + length > maxRequestBytes) throw new MarketError(413, 'The request is too large.');
      bytes.set(value, length);
      length += value.length;
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch (error) {
    if (error instanceof MarketError) throw error;
  } finally {
    reader.releaseLock();
  }
  throw new MarketError(400, 'Invalid request data.');
}

async function publish(db, author, body) {
  const code = fishCode(body.code);
  const { name, stages, facing } = fishDesign(body);
  const price = priceValue(body.price);
  const inserted = await db.prepare(`INSERT INTO fish (code, author_hash, name, stages, facing, price, random_key)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(code) DO NOTHING RETURNING *`)
    .bind(code, author, name, JSON.stringify(stages), facing, price, randomKey()).first();
  if (inserted) return reply(publicFish(inserted), 201);
  const row = await firstFish(db, code);
  if (row.author_hash !== author) throw new MarketError(409, 'This fish code is already in use.');
  return reply(publicFish(row));
}

async function changeFacing(db, code, author, body) {
  const facing = facingValue(body.facing);
  const row = await db.prepare('UPDATE fish SET facing = ? WHERE code = ? AND author_hash = ? RETURNING *')
    .bind(facing, code, author).first();
  if (!row) throw new MarketError(403, 'Only the author can change this fish head direction.');
  return publicFish(row);
}

async function postReview(db, code, reviewer, body) {
  const comment = textValue(body.comment, 20, 'comment');
  const fish = await firstFish(db, code);
  if (fish.author_hash === reviewer) throw new MarketError(403, 'Authors cannot review their own fish.');
  await db.prepare(`INSERT INTO reviews (fish_id, reviewer_hash, comment, random_key) VALUES (?, ?, ?, ?)
    ON CONFLICT(fish_id, reviewer_hash) DO UPDATE SET comment = excluded.comment`)
    .bind(fish.id, reviewer, comment, randomKey()).run();
  return { comment };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      const path = url.pathname.slice('/api/'.length).split('/').map(decodeURIComponent);
      if (request.method === 'GET' && path[0] === 'fish') {
        if (path.length === 1) return reply(await listFish(env.DB, url.searchParams));
        if (path.length === 2) return reply(await fishDetail(env.DB, fishCode(path[1])));
      }
      if (request.method === 'POST') {
        if (path.length === 1 && path[0] === 'fish') {
          return await publish(env.DB, await identity(request), await readJSON(request));
        }
        if (path.length === 3 && path[0] === 'designs' && path[2] === 'facing') {
          return reply(await changeFacing(env.DB, fishCode(path[1]), await identity(request), await readJSON(request)));
        }
        if (path.length === 3 && path[0] === 'fish' && path[2] === 'comment') {
          return reply(await postReview(env.DB, fishCode(path[1]), await identity(request), await readJSON(request)));
        }
      }
      return reply({ error: 'Page not found.' }, 404);
    } catch (error) {
      if (error instanceof MarketError) return reply({ error: error.message }, error.status);
      if (error instanceof URIError) return reply({ error: 'Invalid URL.' }, 400);
      console.error(error);
      return reply({ error: 'Fish library is busy. Try again.' }, 503);
    }
  },
};
