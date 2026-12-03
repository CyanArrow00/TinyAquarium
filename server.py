import argparse
from contextlib import closing
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import sqlite3
from urllib.parse import parse_qs, unquote, urlsplit

import game
from game import APIError, fish_record


ROOT = Path(__file__).resolve().parent
PRICE = 20
PAGE_SIZE = 24
CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
PALETTE = {'gold', 'blue', 'ice', 'ivory'}
STATIC = {
    '/': ('cloudflare/_aquarium.html', 'text/html; charset=utf-8'),
    '/index.html': ('cloudflare/_aquarium.html', 'text/html; charset=utf-8'),
    '/market.js': ('market.js', 'text/javascript; charset=utf-8'),
    '/menu.js': ('menu.js', 'text/javascript; charset=utf-8'),
    '/menu.css': ('menu.css', 'text/css; charset=utf-8'),
    '/i18n.js': ('i18n.js', 'text/javascript; charset=utf-8'),
}

SCHEMA = '''
CREATE TABLE IF NOT EXISTS guests (
    token TEXT PRIMARY KEY,
    coins INTEGER NOT NULL CHECK (coins >= 0)
);
CREATE TABLE IF NOT EXISTS fish (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    sprite TEXT NOT NULL,
    color TEXT NOT NULL,
    author TEXT NOT NULL REFERENCES guests(token)
);
CREATE TABLE IF NOT EXISTS collections (
    guest TEXT NOT NULL REFERENCES guests(token),
    fish INTEGER NOT NULL REFERENCES fish(id),
    PRIMARY KEY (guest, fish)
);
'''


def guest_record(db, token):
    coins = db.execute('SELECT coins FROM guests WHERE token = ?', (token,)).fetchone()['coins']
    owned = db.execute('''SELECT fish.* FROM collections
        JOIN fish ON fish.id = collections.fish WHERE guest = ? AND published = 1 ORDER BY fish.id''', (token,))
    return {'coins': coins, 'owned': [fish_record(row) for row in owned]}


def validate_fish(body):
    name, sprite, color = (body.get(key) for key in ('name', 'sprite', 'color'))
    if not all(isinstance(value, str) for value in (sprite, color)):
        raise APIError(400, 'Enter a name, ASCII art and color.')
    name = validate_name(name)
    lines = sprite.replace('\r\n', '\n').strip('\n').split('\n')
    if (not 1 <= len(lines) <= 5 or not any(line.strip() for line in lines)
            or any(not re.fullmatch(r'[ -~]{0,11}', line) for line in lines)):
        raise APIError(400, 'Draw 1 to 5 lines of ASCII, up to 11 characters per line.')
    if color not in PALETTE:
        raise APIError(400, 'Choose a fish color.')
    return name, '\n'.join(line.rstrip() for line in lines), color


def validate_name(value):
    name = value.strip() if isinstance(value, str) else ''
    if not 1 <= len(name) <= 28 or not name.isprintable():
        raise APIError(400, 'Use 1 to 28 printable characters for the fish name.')
    return name


def validate_facing(value):
    if value not in ('left', 'right'):
        raise APIError(400, 'Choose a left- or right-facing fish head.')
    return value


def adult_sprite(stages):
    return '\n'.join(''.join(cell[0] if cell else ' ' for cell in row).rstrip() for row in stages[2])


def seed_starter_fish(db):
    catalog = json.loads((ROOT / 'starter-fish.json').read_text(encoding='utf-8'))
    missing = [item for item in catalog if db.execute(
        'SELECT 1 FROM fish WHERE code = ?', (item['code'],)
    ).fetchone() is None]
    if not missing:
        return

    author = secrets.token_urlsafe(32)
    db.execute('INSERT INTO guests (token, coins) VALUES (?, 0)', (author,))
    for item in missing:
        palette = {glyph: color for glyphs, color in item['accents'] for glyph in glyphs}
        art = [[[None if glyph == ' ' else [glyph, palette.get(glyph, item['color'])]
                 for glyph in row] for row in stage] for stage in item['stages']]
        stages = game.validate_design({'stages': art})
        db.execute('''INSERT INTO fish (code, name, sprite, color, author, stages, price, published, facing)
            VALUES (?, ?, ?, 'blue', ?, ?, ?, 1, 'left')''',
            (item['code'], item['name'], adult_sprite(stages), author, json.dumps(stages), item['price']))


def lookup_fish(db, code, author=None):
    compact = re.sub(r'[\s-]', '', code.upper())
    if not re.fullmatch(rf'TQ[{CODE_ALPHABET}]{{8}}', compact):
        raise APIError(404, 'Fish not found. Check its code.')
    canonical = f'TQ-{compact[2:6]}-{compact[6:]}'
    row = db.execute('SELECT * FROM fish WHERE code = ?', (canonical,)).fetchone()
    if row is None or not (row['published'] or row['author'] == author):
        raise APIError(404, 'Fish not found. Check its code.')
    return row


def save_fish(db, guest, name, sprite, color, stages=None, facing='right'):
    while True:
        suffix = ''.join(secrets.choice(CODE_ALPHABET) for _ in range(8))
        code = f'TQ-{suffix[:4]}-{suffix[4:]}'
        result = db.execute('''INSERT OR IGNORE INTO fish
            (code, name, sprite, color, author, stages, price, published, facing)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)''',
            (code, name, sprite, color, guest, json.dumps(stages) if stages else None, PRICE, int(stages is None),
             facing))
        if result.rowcount:
            break
    db.execute('INSERT INTO collections (guest, fish) VALUES (?, ?)', (guest, result.lastrowid))
    db.execute('INSERT OR IGNORE INTO archives (guest, species) VALUES (?, ?)', (guest, code))
    return fish_record(lookup_fish(db, code, guest))


class AquariumServer(ThreadingHTTPServer):
    def __init__(self, address, database):
        self.database = database
        with closing(self.connect()) as db, db:
            db.execute('PRAGMA journal_mode = WAL')
            db.executescript(SCHEMA)
            game.migrate(db)
            seed_starter_fish(db)
        super().__init__(address, AquariumHandler)

    def connect(self):
        db = sqlite3.connect(self.database, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys = ON')
        return db


class AquariumHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        location = urlsplit(self.path)
        if location.path in STATIC:
            filename, content_type = STATIC[location.path]
            body = (ROOT / filename).read_bytes()
            if filename == 'cloudflare/_aquarium.html':
                body = body.replace(b'data-market="online"', b'data-market="python"', 1)
            self.respond(200, body, content_type)
        else:
            self.handle_api(location)

    def do_POST(self):
        self.handle_api(urlsplit(self.path))

    def respond(self, status, body, content_type, cookie=None):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-store' if content_type.startswith('application/json') else 'no-cache')
        if cookie:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(body)

    def handle_api(self, location):
        self.guest_cookie = None
        try:
            with closing(self.server.connect()) as db, db:
                if self.command == 'POST':
                    body = self.read_json()
                    db.execute('BEGIN IMMEDIATE')
                    status, payload = self.write_api(db, location.path, body)
                else:
                    status, payload = 200, self.read_api(db, location)
        except APIError as error:
            status, payload = error.status, {'error': error.message}
            self.guest_cookie = None
        except sqlite3.OperationalError:
            status, payload = HTTPStatus.SERVICE_UNAVAILABLE, {'error': 'Fish library is busy. Try again.'}
            self.guest_cookie = None
        self.respond(status, json.dumps(payload, ensure_ascii=False).encode(), 'application/json; charset=utf-8', self.guest_cookie)

    def read_json(self):
        if self.headers.get_content_type() != 'application/json':
            raise APIError(415, 'Send JSON data.')
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 16384:
                raise APIError(413, 'The request is empty or too large.')
            body = json.loads(self.rfile.read(size))
        except (ValueError, UnicodeError):
            raise APIError(400, 'Invalid request data.') from None
        if not isinstance(body, dict):
            raise APIError(400, 'Invalid request data.')
        return body

    def guest(self, db):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get('Cookie', ''))
        except CookieError:
            pass
        if 'aquarium_guest' in cookies:
            token = cookies['aquarium_guest'].value
            if db.execute('SELECT 1 FROM guests WHERE token = ?', (token,)).fetchone():
                return token
        token = secrets.token_urlsafe(32)
        db.execute('INSERT INTO guests VALUES (?, ?)', (token, game.STARTING_COINS))
        self.guest_cookie = f'aquarium_guest={token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict'
        if self.headers.get('X-Forwarded-Proto') == 'https':
            self.guest_cookie += '; Secure'
        return token

    def read_api(self, db, location):
        if location.path == '/api/me':
            return guest_record(db, self.guest(db))
        if location.path == '/api/fish':
            try:
                before = int(parse_qs(location.query).get('before', [str(2**63 - 1)])[0])
            except ValueError:
                raise APIError(400, 'Invalid position in the fish library.') from None
            if not 0 < before < 2**63:
                raise APIError(400, 'Invalid position in the fish library.')
            records = db.execute('SELECT * FROM fish WHERE published = 1 AND id < ? ORDER BY id DESC LIMIT ?',
                                 (before, PAGE_SIZE + 1)).fetchall()
            more = records[PAGE_SIZE - 1]['id'] if len(records) > PAGE_SIZE else None
            return {'fish': [fish_record(row) for row in records[:PAGE_SIZE]], 'before': more}
        match = re.fullmatch(r'/api/fish/([^/]+)', location.path)
        if match:
            row = lookup_fish(db, unquote(match[1]))
            comment = db.execute('SELECT comment FROM fish_comments WHERE fish = ? ORDER BY RANDOM() LIMIT 1',
                                 (row['id'],)).fetchone()
            return fish_record(row) | {'comment': comment['comment'] if comment else None}
        raise APIError(404, 'Page not found.')

    def write_api(self, db, path, body):
        if path == '/api/fish':
            name, sprite, color = validate_fish(body)
            guest = self.guest(db)
            fish = save_fish(db, guest, name, sprite, color)
            return 201, {'fish': fish, 'guest': guest_record(db, guest)}
        if path == '/api/designs':
            name, stages = validate_name(body.get('name')), game.validate_design(body)
            facing = validate_facing(body.get('facing', 'left'))
            return 201, {'fish': save_fish(db, self.guest(db), name, adult_sprite(stages), 'blue', stages, facing)}
        match = re.fullmatch(r'/api/designs/([^/]+)/facing', path)
        if match:
            guest = self.guest(db)
            row = lookup_fish(db, unquote(match[1]), guest)
            if row['author'] != guest:
                raise APIError(403, 'Only the author can change this fish head direction.')
            facing = validate_facing(body.get('facing'))
            db.execute('UPDATE fish SET facing = ? WHERE id = ?', (facing, row['id']))
            return 200, fish_record(row) | {'facing': facing}
        match = re.fullmatch(r'/api/game/(tick|feed|eat|place|archive)', path)
        if match:
            return 200, game.write_action(db, self.guest(db), match[1], body)
        match = re.fullmatch(r'/api/fish/([^/]+)/publish', path)
        if match:
            guest = self.guest(db)
            row = lookup_fish(db, unquote(match[1]), guest)
            if row['author'] != guest:
                raise APIError(403, 'Only the author can publish this fish.')
            price = body.get('price')
            if type(price) is not int or not 0 <= price <= 999:
                raise APIError(400, 'Use a whole number from 0 to 999 for the price.')
            db.execute('UPDATE fish SET price = ?, published = 1 WHERE id = ? AND published = 0',
                       (price, row['id']))
            return 200, fish_record(lookup_fish(db, row['code']))
        match = re.fullmatch(r'/api/fish/([^/]+)/comment', path)
        if match:
            row = lookup_fish(db, unquote(match[1]))
            guest = self.guest(db)
            eligible = db.execute('SELECT matured FROM collections WHERE guest = ? AND fish = ?',
                                  (guest, row['id'])).fetchone()
            if not eligible or not eligible['matured'] or row['author'] == guest:
                raise APIError(403, 'Raise the fish you bought to adulthood to leave a comment.')
            value = body.get('comment')
            comment = value.strip() if isinstance(value, str) else ''
            if not 1 <= len(comment) <= 20 or not comment.isprintable():
                raise APIError(400, 'Use 1 to 20 printable characters for the comment.')
            db.execute('''INSERT INTO fish_comments VALUES (?, ?, ?)
                ON CONFLICT(guest, fish) DO UPDATE SET comment = excluded.comment''', (guest, row['id'], comment))
            return 200, {'comment': comment}
        match = re.fullmatch(r'/api/fish/([^/]+)/buy', path)
        if match:
            row = lookup_fish(db, unquote(match[1]))
            guest = self.guest(db)
            owned = db.execute('SELECT 1 FROM collections WHERE guest = ? AND fish = ?', (guest, row['id'])).fetchone()
            if not owned:
                price = row['price']
                changed = db.execute('UPDATE guests SET coins = coins - ? WHERE token = ? AND coins >= ?',
                                     (price, guest, price))
                if not changed.rowcount:
                    raise APIError(409, 'Not enough bubbles.')
                db.execute('UPDATE guests SET coins = coins + ? WHERE token = ?', (price, row['author']))
                db.execute('INSERT INTO collections (guest, fish) VALUES (?, ?)', (guest, row['id']))
            return 200, {'fish': fish_record(row), 'guest': guest_record(db, guest)}
        raise APIError(404, 'Page not found.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Serve Tiny Aquarium and its shared fish library.')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', default=8000, type=int)
    parser.add_argument('--db', default=ROOT / 'aquarium.sqlite3', type=Path)
    args = parser.parse_args()
    with AquariumServer((args.host, args.port), args.db) as server:
        print(f'Tiny Aquarium is running at http://{args.host}:{server.server_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
