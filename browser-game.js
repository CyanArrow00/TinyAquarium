import { MarketError, facingValue, fishCode, fishDesign, newFishCode, priceValue } from './fish-design.mjs';

const growthTotals = [2, 8];
const stages = [0, 1, 2];
const allArchiveStages = (1 << stages.length) - 1;
const growthDelay = 10;
const bubbleRise = 5;
const bubbleInterval = 8;
const bubbleChances = [.12, .28, .48];
const feedCost = 1;
const starters = [
  ['starter-gold', 'Goldfish', '#ffc349', ['>(o>', '>((o>', '><(((o>'], .25, .30],
  ['starter-blue', 'Blue Fish', '#5facd3', ['>{o>', '><{{o>', '><{{{o>'], .72, .38],
  ['starter-ice', 'Ice Fish', '#97dde9', ['>-o>', '><(o>', '><((o>'], .49, .66],
];

function newSave() {
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
  const state = {
    token, coins: 6, clock: 0, pages: {}, lastLive: 0, nextRoll: bubbleInterval, nextId: 1,
    swimmers: [], pellets: [], bubbles: [], archive: [], archiveStageMasks: {}, owned: [], species: {},
  };
  for (const [code, name, color, shapes, x, y] of starters) {
    state.species[code] = { code, name, facing: 'right', stages: shapes.map(shape => [Array.from(shape, glyph => [glyph, color])]) };
    addSwimmer(state, code, 0, x, y);
  }
  return state;
}

let database;

function openDatabase() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('tiny-aquarium', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('saves');
    request.onerror = () => {
      database = undefined;
      reject(new Error('Browser save could not be opened.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
  });
}

async function withSave(change) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('saves', 'readwrite');
    const store = transaction.objectStore('saves');
    const read = store.get('aquarium');
    let result;
    let failure;
    read.onsuccess = () => {
      try {
        const state = read.result || newSave();
        state.archiveStageMasks ??= {};
        result = change(state);
        store.put(state, 'aquarium');
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure || transaction.error || new Error('Browser save could not be written.'));
  });
}

function addSwimmer(state, species, stage, x, y) {
  state.swimmers.push({
    id: state.nextId++, species, stage, x, y, eaten: stage ? growthTotals[stage - 1] : 0, readyAt: null,
  });
}

function advanceGrowth(state, clock) {
  for (const swimmer of state.swimmers) {
    while (swimmer.readyAt !== null && swimmer.readyAt <= clock) {
      swimmer.stage += 1;
      swimmer.readyAt = swimmer.stage === 1 && swimmer.eaten >= growthTotals[1] ? swimmer.readyAt + growthDelay : null;
      if (swimmer.stage === 2) {
        const owned = state.owned.find(item => item.code === swimmer.species);
        if (owned) owned.matured = true;
      }
    }
  }
}

function advanceClock(state, page) {
  if (typeof page !== 'string' || !/^[a-f0-9]{32}$/.test(page)) return;
  const now = Date.now() / 1000;
  const previous = state.pages[page];
  state.pages[page] = now;
  for (const [id, visited] of Object.entries(state.pages)) {
    if (visited < now - 86400 * 7) delete state.pages[id];
  }
  if (previous === undefined) return;

  const clock = state.clock + Math.max(0, now - Math.max(previous, state.lastLive));
  const emitted = state.bubbles;
  state.bubbles = emitted.filter(bubble => bubble.started + bubbleRise > clock);
  state.coins += emitted.length - state.bubbles.length;
  for (; state.nextRoll <= clock; state.nextRoll += bubbleInterval) {
    advanceGrowth(state, state.nextRoll);
    for (const swimmer of state.swimmers) {
      if (Math.random() >= bubbleChances[swimmer.stage]) continue;
      if (state.nextRoll + bubbleRise <= clock) state.coins += 1;
      else state.bubbles.push({ id: state.nextId++, swimmer: swimmer.id, started: state.nextRoll });
    }
  }
  advanceGrowth(state, clock);
  state.clock = clock;
  state.lastLive = Math.max(state.lastLive, now);
}

function coordinates({ x, y }) {
  if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new MarketError(400, 'Choose a spot in the aquarium.');
  }
  return { x, y };
}

function feed(state, body) {
  const point = coordinates(body);
  if (state.coins < feedCost) throw new MarketError(409, 'Not enough bubbles.');
  state.coins -= feedCost;
  state.pellets.push({ id: state.nextId++, ...point, started: state.clock });
}

function eat(state, body) {
  const swimmer = state.swimmers.find(item => item.id === body.swimmer);
  const pellet = state.pellets.findIndex(item => item.id === body.pellet);
  if (!swimmer || pellet < 0) return;
  state.pellets.splice(pellet, 1);
  if (swimmer.stage === 2) return;
  swimmer.eaten += 1;
  if (swimmer.readyAt === null && swimmer.eaten >= growthTotals[swimmer.stage]) {
    swimmer.readyAt = state.clock + growthDelay;
  }
}

function place(state, body) {
  const { code, stage } = body;
  const { x, y } = coordinates(body);
  if (typeof code !== 'string' || !stages.includes(stage)) throw new MarketError(400, 'Choose a growth stage.');
  const savedStages = state.archiveStageMasks[code] ?? allArchiveStages;
  if (!state.archive.includes(code) || !(savedStages & (1 << stage))) {
    const fish = state.owned.find(item => item.code === code);
    if (!fish || fish.claimed || stage !== 0) throw new MarketError(409, 'This fish cannot be placed in the tank yet.');
    fish.claimed = true;
  }
  addSwimmer(state, code, stage, x, y);
}

function archive(state, body) {
  const index = state.swimmers.findIndex(item => item.id === body.swimmer);
  if (index < 0) throw new MarketError(409, 'Choose a fish in the tank to collect.');
  const [swimmer] = state.swimmers.splice(index, 1);
  const code = swimmer.species;
  const alreadyArchived = state.archive.includes(code);
  const previous = alreadyArchived ? state.archiveStageMasks[code] ?? allArchiveStages : 0;
  const available = swimmer.stage === 2 ? allArchiveStages : 1 << swimmer.stage;
  if (!alreadyArchived) state.archive.push(code);
  state.archiveStageMasks[code] = previous | available;
}

const actions = { tick() {}, feed, eat, place, archive };

export function aquarium(action, body) {
  return withSave(state => {
    const handler = Object.hasOwn(actions, action) ? actions[action] : null;
    if (!handler) throw new MarketError(404, 'Action not found.');
    advanceClock(state, body.page);
    handler(state, body);
    const { coins, clock, swimmers, pellets, bubbles, archive, archiveStageMasks, owned, species } = state;
    const archiveStages = Object.fromEntries(archive.map(code => {
      const mask = archiveStageMasks[code] ?? allArchiveStages;
      return [code, stages.filter(stage => mask & (1 << stage))];
    }));
    return { coins, clock, feedCost, bubbleRise, swimmers, pellets, bubbles, archive, archiveStages, owned, species };
  });
}

export function getGuest() {
  return withSave(state => ({ coins: state.coins, owned: state.owned.map(item => state.species[item.code]) }));
}

export function saveDesign(body) {
  const design = fishDesign(body);
  return withSave(state => {
    let code = newFishCode();
    while (state.species[code]) code = newFishCode();
    const fish = { ...design, code, price: 0 };
    state.species[code] = fish;
    state.archive.push(code);
    state.owned.push({ code, author: true, published: false, claimed: false, matured: false });
    return { fish };
  });
}

export function buyFish(fish) {
  const code = fishCode(fish.code);
  const price = priceValue(fish.price);
  return withSave(state => {
    if (!state.owned.some(item => item.code === code)) {
      if (state.coins < price) throw new MarketError(409, 'Not enough bubbles.');
      state.coins -= price;
      const { comment, ...design } = fish;
      state.species[code] = design;
      state.owned.push({ code, author: false, published: true, claimed: false, matured: false });
    }
    return { fish: state.species[code], guest: { coins: state.coins } };
  });
}

export function authorDesign(code) {
  return withSave(state => {
    const entry = state.owned.find(item => item.code === code && item.author);
    if (!entry) throw new MarketError(403, 'Only the author can edit this fish.');
    return { token: state.token, fish: state.species[code], published: entry.published };
  });
}

export function publishDesign(fish) {
  return withSave(state => {
    state.owned.find(item => item.code === fish.code && item.author).published = true;
    state.species[fish.code] = fish;
    return fish;
  });
}

export function setFishFacing(code, facing) {
  return withSave(state => {
    const fish = state.species[code];
    fish.facing = facingValue(facing);
    return fish;
  });
}

export function reviewerToken(code) {
  return withSave(state => {
    if (!state.owned.some(item => item.code === code && item.matured && !item.author)) {
      throw new MarketError(403, 'Raise the fish you bought to adulthood to leave a comment.');
    }
    return state.token;
  });
}
