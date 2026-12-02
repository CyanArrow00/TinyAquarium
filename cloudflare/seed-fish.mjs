import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fishCode, fishDesign, priceValue } from '../fish-design.mjs';

const starterFish = JSON.parse(readFileSync(new URL('../starter-fish.json', import.meta.url), 'utf8'));

const systemAuthor = createHash('sha256').update('tiny-aquarium:starter-market').digest('hex');
const quote = value => `'${value.replaceAll("'", "''")}'`;

const rows = starterFish.map(({ code, name, price, color, accents, stages }) => {
  const palette = new Map(accents.flatMap(([glyphs, paint]) => [...glyphs].map(glyph => [glyph, paint])));
  const grids = stages.map(stage => stage.map(row => [...row].map(glyph =>
    glyph === ' ' ? null : [glyph, palette.get(glyph) ?? color])));
  const design = fishDesign({ name, stages: grids });
  return `(${[fishCode(code), systemAuthor, design.name, JSON.stringify(design.stages), design.facing].map(quote).join(', ')}, ${priceValue(price)}, (random() & 4294967295))`;
});

console.log(`INSERT INTO fish (code, author_hash, name, stages, facing, price, random_key) VALUES
${rows.join(',\n')}
ON CONFLICT(code) DO NOTHING;`);
