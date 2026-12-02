import json
import math
import random
import re
import time


STARTING_COINS = 6
FEED_COST = 1
MAX_BOARD_SIZE = 16
GROWTH_TOTALS = (2, 8)
ALL_ARCHIVE_STAGES = 0b111
GROWTH_DELAY = 10
BUBBLE_INTERVAL = 8
BUBBLE_RISE = 5
BUBBLE_CHANCES = (.12, .28, .48)
LEGACY_COLORS = {'gold': '#ffc349', 'blue': '#5facd3', 'ice': '#97dde9', 'ivory': '#fff4e1'}
STARTERS = {
    'starter-gold': ('Goldfish', 'gold', ('>(o>', '>((o>', '><(((o>')),
    'starter-blue': ('Blue Fish', 'blue', ('>{o>', '><{{o>', '><{{{o>')),
    'starter-ice': ('Ice Fish', 'ice', ('>-o>', '><(o>', '><((o>')),
}

AQUARIUM_SCHEMA = """
CREATE TABLE IF NOT EXISTS aquariums (
    guest TEXT PRIMARY KEY REFERENCES guests(token),
    clock REAL NOT NULL DEFAULT 0,
    next_roll REAL NOT NULL DEFAULT 8,
    last_live REAL NOT NULL DEFAULT 0
);
"""

SCHEMA = AQUARIUM_SCHEMA + """
CREATE TABLE IF NOT EXISTS aquarium_pages (
    guest TEXT NOT NULL REFERENCES guests(token),
    page TEXT NOT NULL,
    seen REAL NOT NULL,
    PRIMARY KEY (guest, page)
);
CREATE TABLE IF NOT EXISTS swimmers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guest TEXT NOT NULL REFERENCES guests(token),
    species TEXT NOT NULL,
    stage INTEGER NOT NULL,
    eaten INTEGER NOT NULL,
    ready_at REAL,
    x REAL NOT NULL,
    y REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS swimmers_by_guest ON swimmers(guest);
CREATE TABLE IF NOT EXISTS pellets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guest TEXT NOT NULL REFERENCES guests(token),
    x REAL NOT NULL,
    y REAL NOT NULL,
    started REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS pellets_by_guest ON pellets(guest);
CREATE TABLE IF NOT EXISTS aquarium_bubbles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guest TEXT NOT NULL REFERENCES guests(token),
    swimmer INTEGER NOT NULL,
    started REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS bubbles_by_guest ON aquarium_bubbles(guest);
CREATE TABLE IF NOT EXISTS archives (
    guest TEXT NOT NULL REFERENCES guests(token),
    species TEXT NOT NULL,
    stage_mask INTEGER NOT NULL DEFAULT 7 CHECK (stage_mask BETWEEN 1 AND 7),
    PRIMARY KEY (guest, species)
);
CREATE TABLE IF NOT EXISTS fish_comments (
    guest TEXT NOT NULL REFERENCES guests(token),
    fish INTEGER NOT NULL REFERENCES fish(id),
    comment TEXT NOT NULL,
    PRIMARY KEY (guest, fish)
);
"""


class APIError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message


def migrate(db):
    for table, columns in {
        'fish': {
            'stages': 'TEXT',
            'price': 'INTEGER NOT NULL DEFAULT 20',
            'published': 'INTEGER NOT NULL DEFAULT 1',
            'facing': "TEXT NOT NULL DEFAULT 'right' CHECK (facing IN ('left', 'right'))",
        },
        'collections': {
            'claimed': 'INTEGER NOT NULL DEFAULT 0',
            'matured': 'INTEGER NOT NULL DEFAULT 0',
        },
    }.items():
        existing = {row['name'] for row in db.execute(f'PRAGMA table_info({table})')}
        for name, definition in columns.items():
            if name not in existing:
                db.execute(f'ALTER TABLE {table} ADD COLUMN {name} {definition}')
    db.executescript(SCHEMA)
    db.execute('BEGIN IMMEDIATE')
    if not any(row['name'] == 'stage_mask' for row in db.execute('PRAGMA table_info(archives)')):
        db.execute('ALTER TABLE archives ADD COLUMN stage_mask INTEGER NOT NULL DEFAULT 7 CHECK (stage_mask BETWEEN 1 AND 7)')
    if any(row['name'] == 'inventory' for row in db.execute('PRAGMA table_info(aquariums)')):
        db.execute('ALTER TABLE aquariums RENAME TO previous_aquariums')
        db.execute(AQUARIUM_SCHEMA)
        db.execute('''INSERT INTO aquariums (guest, clock, next_roll, last_live)
            SELECT guest, clock, next_roll, last_live FROM previous_aquariums''')
        db.execute('''UPDATE guests SET coins = coins + (
            SELECT inventory FROM previous_aquariums WHERE guest = guests.token
        ) WHERE token IN (SELECT guest FROM previous_aquariums WHERE inventory > 0)''')
        db.execute('DROP TABLE previous_aquariums')
    db.execute('''INSERT OR IGNORE INTO archives (guest, species)
        SELECT author, code FROM fish''')


def colored_rows(sprite, color):
    return [[None if char == ' ' else [char, color] for char in line] for line in sprite.split('\n')]


def crop(rows):
    occupied = [(x, y) for y, row in enumerate(rows) for x, cell in enumerate(row) if cell]
    if not occupied:
        return []
    xs, ys = zip(*occupied)
    left, right = min(xs), max(xs) + 1
    return [(row + [None] * max(0, right - len(row)))[left:right] for row in rows[min(ys):max(ys) + 1]]


def validate_design(body):
    stages = body.get('stages')
    if not isinstance(stages, list) or len(stages) != 3:
        raise APIError(400, 'Complete the fry, juvenile and adult artwork.')
    designs = []
    for grid in stages:
        if not isinstance(grid, list) or not 1 <= len(grid) <= MAX_BOARD_SIZE:
            raise APIError(400, 'Invalid dimensions for this stage.')
        rows = []
        for row in grid:
            if not isinstance(row, list) or len(row) > MAX_BOARD_SIZE:
                raise APIError(400, 'Invalid dimensions for this stage.')
            cells = []
            for cell in row:
                if cell is None:
                    cells.append(None)
                    continue
                if (not isinstance(cell, list) or len(cell) != 2
                        or not all(isinstance(value, str) for value in cell)
                        or not re.fullmatch(r'[!-~]', cell[0])
                        or not re.fullmatch(r'#[0-9a-fA-F]{6}', cell[1])):
                    raise APIError(400, 'Each cell needs one printable ASCII character and a six-digit hex color.')
                cells.append([cell[0], cell[1].lower()])
            rows.append(cells)
        design = crop(rows)
        if not design:
            raise APIError(400, 'Draw something in all three stages.')
        designs.append(design)
    return designs


def legacy_stages(sprite, color):
    rows = colored_rows(sprite, LEGACY_COLORS[color])
    # Keep the stage previews of older single-sprite posts stable.
    return [crop([row[:size] for row in rows[:size]]) or [[['o', LEGACY_COLORS[color]]]]
            for size in (4, 8, 16)]


def fish_record(row):
    design = json.loads(row['stages']) if row['stages'] else legacy_stages(row['sprite'], row['color'])
    return {key: row[key] for key in ('code', 'name', 'sprite', 'color', 'price', 'facing')} | {'stages': design}


def starter_record(code):
    name, color, shapes = STARTERS[code]
    return {'code': code, 'name': name, 'facing': 'right',
            'stages': [colored_rows(shape, LEGACY_COLORS[color]) for shape in shapes]}


def add_swimmer(db, guest, species, stage, x, y):
    eaten = GROWTH_TOTALS[stage - 1] if stage else 0
    db.execute('INSERT INTO swimmers (guest, species, stage, eaten, x, y) VALUES (?, ?, ?, ?, ?, ?)',
               (guest, species, stage, eaten, x, y))


def ensure_aquarium(db, guest):
    created = db.execute('INSERT OR IGNORE INTO aquariums (guest, next_roll) VALUES (?, ?)',
                         (guest, BUBBLE_INTERVAL))
    if created.rowcount:
        for index, species in enumerate(STARTERS):
            add_swimmer(db, guest, species, 0, (.25, .72, .49)[index], (.30, .38, .66)[index])


def aquarium_record(db, guest):
    aquarium = db.execute('SELECT * FROM aquariums WHERE guest = ?', (guest,)).fetchone()
    coins = db.execute('SELECT coins FROM guests WHERE token = ?', (guest,)).fetchone()['coins']
    swimmers = [dict(row) for row in db.execute(
        'SELECT id, species, stage, x, y FROM swimmers WHERE guest = ? ORDER BY id', (guest,))]
    pellets = [dict(row) for row in db.execute(
        'SELECT id, x, y, started FROM pellets WHERE guest = ? ORDER BY id', (guest,))]
    bubbles = [dict(row) for row in db.execute(
        'SELECT id, swimmer, started FROM aquarium_bubbles WHERE guest = ? ORDER BY id', (guest,))]
    archive_stages = {
        row['species']: [stage for stage in range(3) if row['stage_mask'] & (1 << stage)]
        for row in db.execute('SELECT species, stage_mask FROM archives WHERE guest = ?', (guest,))
    }
    holdings = db.execute('''SELECT fish.*, collections.claimed, collections.matured FROM collections
        JOIN fish ON fish.id = collections.fish WHERE collections.guest = ? ORDER BY collections.rowid''', (guest,))
    owned = []
    species = {code: starter_record(code) for code in STARTERS}
    for row in holdings:
        code = row['code']
        species[code] = fish_record(row)
        owned.append({'code': code, 'author': row['author'] == guest, 'published': bool(row['published']),
                      'claimed': bool(row['claimed']), 'matured': bool(row['matured'])})
    return {'coins': coins, 'clock': aquarium['clock'], 'feedCost': FEED_COST,
            'bubbleRise': BUBBLE_RISE, 'swimmers': swimmers, 'pellets': pellets,
            'bubbles': bubbles, 'archive': list(archive_stages), 'archiveStages': archive_stages,
            'owned': owned, 'species': species}


def advance_growth(db, guest, clock):
    ready = db.execute('SELECT * FROM swimmers WHERE guest = ? AND ready_at <= ?', (guest, clock)).fetchall()
    for swimmer in ready:
        stage = swimmer['stage'] + 1
        next_growth = None
        if stage == 1 and swimmer['eaten'] >= GROWTH_TOTALS[1]:
            next_growth = swimmer['ready_at'] + GROWTH_DELAY
            if next_growth <= clock:
                stage = 2
                next_growth = None
        db.execute('UPDATE swimmers SET stage = ?, ready_at = ? WHERE id = ?',
                   (stage, next_growth, swimmer['id']))
        if stage == 2:
            db.execute('''UPDATE collections SET matured = 1 WHERE guest = ?
                AND fish = (SELECT id FROM fish WHERE code = ?)''', (guest, swimmer['species']))


def advance_clock(db, guest, page):
    if not isinstance(page, str) or not re.fullmatch(r'[a-f0-9]{32}', page):
        raise APIError(400, 'Invalid aquarium session.')
    now = time.time()
    aquarium = db.execute('SELECT * FROM aquariums WHERE guest = ?', (guest,)).fetchone()
    previous = db.execute('SELECT seen FROM aquarium_pages WHERE guest = ? AND page = ?', (guest, page)).fetchone()
    db.execute('''INSERT INTO aquarium_pages VALUES (?, ?, ?)
        ON CONFLICT(guest, page) DO UPDATE SET seen = MAX(seen, excluded.seen)''', (guest, page, now))
    db.execute('DELETE FROM aquarium_pages WHERE guest = ? AND seen < ?', (guest, now - 86400 * 7))
    if not previous:
        return aquarium['clock']
    clock = aquarium['clock'] + max(0, now - max(previous['seen'], aquarium['last_live']))
    roll = aquarium['next_roll']
    credits = db.execute('DELETE FROM aquarium_bubbles WHERE guest = ? AND started <= ?',
                         (guest, clock - BUBBLE_RISE)).rowcount
    while roll <= clock:
        advance_growth(db, guest, roll)
        for swimmer in db.execute('SELECT id, stage FROM swimmers WHERE guest = ?', (guest,)):
            if random.random() >= BUBBLE_CHANCES[swimmer['stage']]:
                continue
            if roll + BUBBLE_RISE <= clock:
                credits += 1
            else:
                db.execute('INSERT INTO aquarium_bubbles (guest, swimmer, started) VALUES (?, ?, ?)',
                           (guest, swimmer['id'], roll))
        roll += BUBBLE_INTERVAL
    if credits:
        db.execute('UPDATE guests SET coins = coins + ? WHERE token = ?', (credits, guest))
    advance_growth(db, guest, clock)
    db.execute('UPDATE aquariums SET clock = ?, next_roll = ?, last_live = MAX(last_live, ?) WHERE guest = ?',
               (clock, roll, now, guest))
    return clock


def coordinates(body):
    x, y = body.get('x'), body.get('y')
    if not all(type(value) in (int, float) and 0 <= value <= 1 and math.isfinite(value) for value in (x, y)):
        raise APIError(400, 'Choose a spot in the aquarium.')
    return x, y


def record_id(value):
    if type(value) is not int or not 0 < value < 2**63:
        raise APIError(400, 'Invalid aquarium record.')
    return value


def feed(db, guest, body, clock):
    x, y = coordinates(body)
    used = db.execute('UPDATE guests SET coins = coins - ? WHERE token = ? AND coins >= ?',
                      (FEED_COST, guest, FEED_COST))
    if not used.rowcount:
        raise APIError(409, 'Not enough bubbles.')
    db.execute('INSERT INTO pellets (guest, x, y, started) VALUES (?, ?, ?, ?)', (guest, x, y, clock))


def eat(db, guest, body, clock):
    swimmer = db.execute('SELECT * FROM swimmers WHERE guest = ? AND id = ?',
                          (guest, record_id(body.get('swimmer')))).fetchone()
    if not swimmer:
        return
    taken = db.execute('DELETE FROM pellets WHERE guest = ? AND id = ?', (guest, record_id(body.get('pellet'))))
    stage = swimmer['stage']
    if taken.rowcount and stage < 2:
        eaten = swimmer['eaten'] + 1
        ready = swimmer['ready_at']
        if ready is None and eaten >= GROWTH_TOTALS[stage]:
            ready = clock + GROWTH_DELAY
        db.execute('UPDATE swimmers SET eaten = ?, ready_at = ? WHERE id = ?', (eaten, ready, swimmer['id']))


def place_fish(db, guest, body):
    species, stage = body.get('code'), body.get('stage')
    if not isinstance(species, str) or type(stage) is not int or not 0 <= stage <= 2:
        raise APIError(400, 'Choose a growth stage.')
    x, y = coordinates(body)
    archived = db.execute('''SELECT 1 FROM archives WHERE guest = ? AND species = ? AND (stage_mask & ?) != 0''',
                          (guest, species, 1 << stage)).fetchone()
    if not archived:
        claimed = db.execute('''UPDATE collections SET claimed = 1 WHERE guest = ? AND claimed = 0
            AND fish = (SELECT id FROM fish WHERE code = ?)''', (guest, species)) if stage == 0 else None
        if not claimed or not claimed.rowcount:
            raise APIError(409, 'This fish cannot be placed in the tank yet.')
    add_swimmer(db, guest, species, stage, x, y)


def archive_fish(db, guest, body):
    swimmer = db.execute('SELECT id, species, stage FROM swimmers WHERE guest = ? AND id = ?',
                          (guest, record_id(body.get('swimmer')))).fetchone()
    if not swimmer:
        raise APIError(409, 'Choose a fish in the tank to collect.')
    available = ALL_ARCHIVE_STAGES if swimmer['stage'] == 2 else 1 << swimmer['stage']
    db.execute('''INSERT INTO archives (guest, species, stage_mask) VALUES (?, ?, ?)
        ON CONFLICT(guest, species) DO UPDATE SET stage_mask = archives.stage_mask | excluded.stage_mask''',
        (guest, swimmer['species'], available))
    db.execute('DELETE FROM swimmers WHERE id = ?', (swimmer['id'],))


def write_action(db, guest, action, body):
    ensure_aquarium(db, guest)
    clock = advance_clock(db, guest, body.get('page'))
    if action == 'feed':
        feed(db, guest, body, clock)
    elif action == 'eat':
        eat(db, guest, body, clock)
    elif action == 'place':
        place_fish(db, guest, body)
    elif action == 'archive':
        archive_fish(db, guest, body)
    elif action != 'tick':
        raise APIError(404, 'Action not found.')
    return aquarium_record(db, guest)
