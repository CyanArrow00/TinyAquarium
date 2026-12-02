import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { starterFishDesign } from '../fish-design.mjs';

const starterFish = JSON.parse(readFileSync(new URL('../starter-fish.json', import.meta.url), 'utf8'));

const systemAuthor = createHash('sha256').update('tiny-aquarium:starter-market').digest('hex');
const quote = value => `'${value.replaceAll("'", "''")}'`;

const rows = starterFish.map(item => {
  const { code, name, price, stages, facing } = starterFishDesign(item);
  return `(${[code, systemAuthor, name, JSON.stringify(stages), facing].map(quote).join(', ')}, ${price}, (random() & 4294967295))`;
});

console.log(`INSERT INTO fish (code, author_hash, name, stages, facing, price, random_key) VALUES
${rows.join(',\n')}
ON CONFLICT(code) DO NOTHING;`);
