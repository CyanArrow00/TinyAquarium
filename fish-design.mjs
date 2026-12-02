const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const maxBoardSize = 16;

export class MarketError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function fishCode(value) {
  const code = typeof value === 'string' ? value.toUpperCase().replace(/[\s-]/g, '') : '';
  const parts = /^TQ([2-9A-HJ-NP-Z]{4})([2-9A-HJ-NP-Z]{4})$/.exec(code);
  if (!parts) throw new MarketError(404, 'Fish not found. Check its code.');
  return `TQ-${parts[1]}-${parts[2]}`;
}

export function newFishCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return fishCode('TQ' + Array.from(bytes, byte => alphabet[byte % alphabet.length]).join(''));
}

export function facingValue(value) {
  if (value !== 'left' && value !== 'right') throw new MarketError(400, 'Choose a left- or right-facing fish head.');
  return value;
}

export function priceValue(value) {
  if (!Number.isInteger(value) || value < 0 || value > 999) {
    throw new MarketError(400, 'Use a whole number from 0 to 999 for the price.');
  }
  return value;
}

export function textValue(value, limit, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || Array.from(text).length > limit || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) {
    throw new MarketError(400, `Use 1 to ${limit} printable characters for the ${field}.`);
  }
  return text;
}

function stageArt(grid) {
  if (!Array.isArray(grid) || !grid.length || grid.length > maxBoardSize) {
    throw new MarketError(400, 'Invalid dimensions for this stage.');
  }
  let top = grid.length;
  let bottom = -1;
  let left = maxBoardSize;
  let right = -1;
  const cells = grid.map((row, y) => {
    if (!Array.isArray(row) || row.length > maxBoardSize) {
      throw new MarketError(400, 'Invalid dimensions for this stage.');
    }
    return row.map((cell, x) => {
      if (cell === null) return null;
      if (!Array.isArray(cell) || cell.length !== 2 || typeof cell[0] !== 'string' || typeof cell[1] !== 'string'
          || !/^[!-~]$/.test(cell[0]) || !/^#[0-9a-fA-F]{6}$/.test(cell[1])) {
        throw new MarketError(400, 'Each cell needs one printable ASCII character and a six-digit hex color.');
      }
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
      return [cell[0], cell[1].toLowerCase()];
    });
  });
  if (bottom < 0) throw new MarketError(400, 'Draw something in all three stages.');
  return cells.slice(top, bottom + 1).map(row =>
    Array.from({ length: right - left + 1 }, (_, index) => row[left + index] ?? null));
}

export function fishDesign({ name, stages, facing = 'left' }) {
  if (!Array.isArray(stages) || stages.length !== 3) {
    throw new MarketError(400, 'Complete the fry, juvenile and adult artwork.');
  }
  return { name: textValue(name, 28, 'fish name'), stages: stages.map(stageArt), facing: facingValue(facing) };
}

export function starterFishDesign({ code, name, price, color, accents, stages }) {
  const palette = new Map(accents.flatMap(([glyphs, paint]) => [...glyphs].map(glyph => [glyph, paint])));
  const grids = stages.map(stage => stage.map(row => [...row].map(glyph =>
    glyph === ' ' ? null : [glyph, palette.get(glyph) ?? color])));
  return { code: fishCode(code), price: priceValue(price), ...fishDesign({ name, stages: grids }) };
}
