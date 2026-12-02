const endpoint = new URL('./api/', import.meta.url);
const mode = document.documentElement.dataset.market;
export const browserGame = mode !== 'python';
export const sharedMarket = mode === 'online' || !browserGame;
const localGame = browserGame ? import('./browser-game.js') : null;
const viewedFish = new Map();
let catalog;

function starterCatalog() {
  return catalog ??= Promise.all([
    fetch(new URL('./starter-fish.json', import.meta.url)),
    import('./fish-design.mjs'),
  ]).then(async ([response, { starterFishDesign }]) => {
    if (!response.ok) throw new Error('Could not load the official fish.');
    return (await response.json()).map(starterFishDesign).reverse();
  }).catch(error => {
    catalog = undefined;
    throw error;
  });
}

async function request(path, data, token) {
  if (!sharedMarket) throw new Error('Open the online game to use the shared fish market.');
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(data),
  };
  const response = await fetch(new URL(path, endpoint), options);
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload === null) {
    const error = new Error(payload?.error || 'Fish library is unavailable. Try again.');
    error.status = response.ok ? 502 : response.status;
    throw error;
  }
  return payload;
}

export function getGuest() {
  return browserGame ? localGame.then(game => game.getGuest()) : request('me');
}

export async function listFish(before, sort = 'recent') {
  if (!sharedMarket) {
    const fish = (await starterCatalog()).map(({ stages, ...entry }) => ({ ...entry, fry: stages[0] }));
    if (sort === 'random') {
      for (let index = fish.length - 1; index > 0; index--) {
        const swap = Math.floor(Math.random() * (index + 1));
        [fish[index], fish[swap]] = [fish[swap], fish[index]];
      }
    }
    return { fish, before: null };
  }
  const query = new URLSearchParams();
  if (before != null) query.set('before', before);
  if (browserGame) query.set('sort', sort);
  const search = query.toString();
  return request(search ? `fish?${search}` : 'fish');
}

export async function findFish(code) {
  let fish;
  if (sharedMarket) {
    fish = await request(`fish/${encodeURIComponent(code.trim())}`);
  } else {
    const { fishCode, MarketError } = await import('./fish-design.mjs');
    const canonical = fishCode(code);
    fish = (await starterCatalog()).find(entry => entry.code === canonical);
    if (!fish) throw new MarketError(404, 'Fish not found. Check its code.');
  }
  if (browserGame) viewedFish.set(fish.code, fish);
  return fish;
}

export function publishFish({ name, sprite, color }) {
  return request('fish', { name, sprite, color });
}

export async function buyFish(code) {
  if (!browserGame) return request(`fish/${encodeURIComponent(code.trim())}/buy`, {});
  const fish = viewedFish.get(code) ?? await findFish(code);
  return (await localGame).buyFish(fish);
}

export function aquarium(action, data) {
  return browserGame ? localGame.then(game => game.aquarium(action, data)) : request(`game/${action}`, data);
}

export function saveDesign(name, stages, facing) {
  const design = { name, stages, facing };
  return browserGame ? localGame.then(game => game.saveDesign(design)) : request('designs', design);
}

export async function setFishFacing(code, facing) {
  const path = `designs/${encodeURIComponent(code)}/facing`;
  if (!browserGame) return request(path, { facing });
  const game = await localGame;
  const { published, token } = await game.authorDesign(code);
  if (published) await request(path, { facing }, token);
  return game.setFishFacing(code, facing);
}

export async function publishDesign(code, price) {
  if (!browserGame) return request(`fish/${encodeURIComponent(code)}/publish`, { price });
  const game = await localGame;
  const { token, fish } = await game.authorDesign(code);
  const { name, stages, facing } = fish;
  const publicFish = await request('fish', { code, name, stages, facing, price }, token);
  return game.publishDesign(publicFish);
}

export async function leaveComment(code, comment) {
  const token = browserGame ? await (await localGame).reviewerToken(code) : undefined;
  return request(`fish/${encodeURIComponent(code)}/comment`, { comment }, token);
}
