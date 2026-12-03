import { browserGame, buyFish, findFish, leaveComment, listFish, publishDesign, saveDesign, setFishFacing } from './market.js';

const { t, errorText, fishName } = window.aquariumText;
const stages = ['Fry', 'Juvenile', 'Adult'];
const sizes = [5, 7, 9];
const maxBoardSize = 16;
const collectionFilters = {
  all: { label: 'By acquisition', matches: () => true },
  raised: { label: 'Raised', matches: fish => fish.matured, empty: 'No fish raised to adulthood yet.' },
  unraised: { label: 'Unraised', matches: fish => !fish.matured, empty: 'No unraised fish.' },
  drawn: { label: 'My Drawings', matches: fish => fish.author, empty: 'Fish you draw will appear here.' },
};
const palette = [
  '#242424', '#454545', '#777777', '#b1b1b1', '#e4e4e4', '#ffffff', '#fff4e1', '#cfa970',
  '#a75441', '#f06d59', '#fe9b70', '#ffc349', '#f1ff5e', '#d2d653', '#8cc95f', '#47a663',
  '#1a312c', '#428475', '#50b69c', '#68d2c1', '#97dde9', '#5facd3', '#377bb4', '#35558a',
  '#525ea7', '#7774c7', '#a68cda', '#c190d3', '#e6acdf', '#e870a0', '#ae5073', '#66b9ff',
];

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(text, click, parent) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', click);
  parent.append(node);
  return node;
}

function input(label, type = 'text') {
  const node = document.createElement('input');
  node.type = type;
  node.setAttribute('aria-label', label);
  return node;
}

function showHeadDirection(control, facing) {
  control.dataset.facing = facing;
  control.textContent = facing === 'left' ? '<' : '>';
  const label = t(facing === 'left' ? 'Head direction: left. Click to switch.' : 'Head direction: right. Click to switch.');
  control.title = label;
  control.setAttribute('aria-label', label);
}

function headDirectionButton(parent, facing, change) {
  const control = button('', () => {
    change(control.dataset.facing === 'left' ? 'right' : 'left', control);
  }, parent);
  showHeadDirection(control, facing);
  return control;
}

function preview(grid) {
  const node = element('pre', '', 'fish-preview');
  grid.forEach((row, y) => {
    if (y) node.append('\n');
    for (const cell of row) {
      if (!cell) {
        node.append(' ');
        continue;
      }
      const glyph = element('span', cell[0]);
      glyph.style.color = cell[1];
      node.append(glyph);
    }
  });
  return node;
}

function createEditor(submit, report) {
  const editor = element('div');
  const tabs = element('div', '', 'stage-tabs');
  const tools = element('div', '', 'game-form editor-tools');
  const colors = element('div', '', 'palette');
  const board = element('div', '', 'paint-board');
  const grid = element('div', '', 'paint-grid');
  board.append(grid);
  const addColumn = button('+', () => expandBoard('column'), board);
  addColumn.className = 'add-column';
  const addRow = button('+', () => expandBoard('row'), board);
  addRow.className = 'add-row';
  const form = element('form', '', 'game-form');
  form.noValidate = true;
  const name = input('');
  name.maxLength = 28;
  name.required = true;
  const save = element('button');
  save.type = 'submit';
  form.append(name, save);
  const help = element('p');
  editor.append(tabs, tools, colors, help, board, form);

  const hex = input('');
  hex.value = palette[11];
  hex.maxLength = 7;
  let drawings = emptyDrawings();
  let stage = 0;
  let facing = 'left';
  let lastGlyph;
  let drawingPointer;
  let lastCell;

  function emptyDrawings() {
    return sizes.map(size => Array.from({ length: size }, () => Array(size).fill(null)));
  }

  function markColors() {
    for (const swatch of colors.children) {
      swatch.setAttribute('aria-pressed', String(swatch.title === hex.value.toLowerCase()));
    }
  }

  const colorLabel = document.createTextNode('');
  const headLabel = document.createTextNode('');
  tools.append(colorLabel, hex, headLabel);
  const head = headDirectionButton(tools, facing, next => {
    facing = next;
    showHeadDirection(head, facing);
  });
  for (const color of palette) {
    const swatch = button('#', () => { hex.value = color; markColors(); }, colors);
    swatch.title = color;
    swatch.setAttribute('aria-label', color);
    swatch.style.setProperty('--paint', color);
  }
  hex.addEventListener('input', markColors);
  markColors();

  const tabButtons = stages.map((_, index) => button('', () => {
    stage = index;
    drawGrid();
  }, tabs));

  function updateCell(cell, value) {
    cell.value = value?.[0] || '';
    cell.style.setProperty('--paint', value?.[1] || '');
  }

  function cellInk(glyph) {
    const color = hex.value.trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(color)) {
      report('Enter a six-digit hex color like #ffc349.');
      return undefined;
    }
    return [glyph, color];
  }

  function paint(x, y, value) {
    const drawing = drawings[stage];
    drawing[y][x] = value;
    updateCell(grid.children[y * drawing[0].length + x], value);
  }

  function stampBlank(x, y, ink) {
    if (ink && !drawings[stage][y][x]) paint(x, y, ink);
  }

  function typeGlyph(tile, x, y, glyph) {
    if (!glyph || glyph === ' ') {
      paint(x, y, null);
    } else if (!/^[!-~]$/.test(glyph)) {
      report('Enter one printable ASCII character.');
      updateCell(tile, drawings[stage][y][x]);
    } else {
      const ink = cellInk(glyph);
      if (ink) {
        paint(x, y, ink);
        lastGlyph = glyph;
        report('');
      } else {
        updateCell(tile, drawings[stage][y][x]);
      }
    }
    tile.select();
  }

  function paintBetween(from, to, value) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const steps = Math.max(1, Math.abs(dx), Math.abs(dy));
    for (let step = 1; step <= steps; step += 1) {
      stampBlank(Math.round(from.x + dx * step / steps), Math.round(from.y + dy * step / steps), value);
    }
  }

  function expandBoard(direction) {
    const drawing = drawings[stage];
    if (direction === 'column' && drawing[0].length < maxBoardSize) {
      for (const row of drawing) row.push(null);
    } else if (direction === 'row' && drawing.length < maxBoardSize) {
      drawing.push(Array(drawing[0].length).fill(null));
    }
    drawGrid();
  }

  function drawGrid() {
    const drawing = drawings[stage];
    drawingPointer = undefined;
    lastCell = undefined;
    grid.replaceChildren();
    grid.style.setProperty('--columns', drawing[0].length);
    addColumn.disabled = drawing[0].length >= maxBoardSize;
    addRow.disabled = drawing.length >= maxBoardSize;
    tabButtons.forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === stage)));
    drawing.forEach((row, y) => row.forEach((value, x) => {
      const tile = input(t('Row {row} / column {column}', { row: y + 1, column: x + 1 }));
      tile.className = 'paint-cell';
      tile.placeholder = '.';
      tile.autocomplete = 'off';
      tile.setAttribute('autocapitalize', 'off');
      tile.setAttribute('autocorrect', 'off');
      tile.spellcheck = false;
      tile.dataset.x = x;
      tile.dataset.y = y;
      updateCell(tile, value);
      tile.addEventListener('focus', () => tile.select());
      tile.addEventListener('click', () => {
        if (lastGlyph && !drawings[stage][y][x]) stampBlank(x, y, cellInk(lastGlyph));
        tile.focus();
        tile.select();
      });
      tile.addEventListener('input', event => {
        if (!event.isComposing) typeGlyph(tile, x, y, event.data ?? tile.value);
      });
      tile.addEventListener('compositionend', event => {
        typeGlyph(tile, x, y, event.data || tile.value);
      });
      grid.append(tile);
    }));
  }

  function cellPosition(cell) {
    if (cell?.parentElement !== grid) return null;
    return { x: Number(cell.dataset.x), y: Number(cell.dataset.y) };
  }

  const cellDirections = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  grid.addEventListener('keydown', event => {
    const direction = cellDirections[event.key];
    if (!direction || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const cell = cellPosition(event.target);
    if (!cell) return;
    event.preventDefault();
    const x = cell.x + direction[0];
    const y = cell.y + direction[1];
    const drawing = drawings[stage];
    const width = drawing[0].length;
    if (drawing[y] && x >= 0 && x < width) grid.children[y * width + x].focus();
  });

  grid.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drawingPointer !== undefined || !lastGlyph) return;
    const point = cellPosition(event.target);
    if (!point) return;
    drawingPointer = event.pointerId;
    lastCell = point;
    event.target.setPointerCapture(drawingPointer);
    stampBlank(point.x, point.y, cellInk(lastGlyph));
  });
  grid.addEventListener('pointermove', event => {
    if (drawingPointer !== event.pointerId || !lastGlyph) return;
    const point = cellPosition(document.elementFromPoint(event.clientX, event.clientY));
    if (!point) {
      lastCell = null;
      return;
    }
    const ink = cellInk(lastGlyph);
    if (ink) paintBetween(lastCell || point, point, ink);
    lastCell = point;
  });
  grid.addEventListener('lostpointercapture', event => {
    if (event.pointerId === drawingPointer) drawingPointer = undefined;
  });
  grid.addEventListener('contextmenu', event => {
    const point = cellPosition(event.target);
    if (!point) return;
    event.preventDefault();
    paint(point.x, point.y, null);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!name.value.trim()) {
      report('Use 1 to 28 printable characters for the fish name.');
      name.focus();
      return;
    }
    save.disabled = true;
    try {
      await submit(name.value, drawings, facing);
      name.value = '';
      drawings = emptyDrawings();
      stage = 0;
      facing = 'left';
      showHeadDirection(head, facing);
      drawGrid();
    } catch (error) {
      report(error);
    } finally {
      save.disabled = false;
    }
  });

  function refreshLanguage() {
    addColumn.setAttribute('aria-label', t('Add column'));
    addRow.setAttribute('aria-label', t('Add row'));
    name.placeholder = t('Fish name');
    name.setAttribute('aria-label', name.placeholder);
    save.textContent = t('Save to collection');
    help.textContent = t('Click a cell and type. Arrow keys move between cells. Right-click to erase.');
    hex.setAttribute('aria-label', t('Hex color'));
    colorLabel.textContent = t('Color');
    headLabel.textContent = t('Head direction');
    showHeadDirection(head, facing);
    tabButtons.forEach((tab, index) => { tab.textContent = t(stages[index]); });
    drawGrid();
  }

  refreshLanguage();
  return { node: editor, refreshLanguage };
}

export function createMenu({ act, place, onClose, initialView }) {
  const shell = document.querySelector('#game-menu');
  const toggle = document.querySelector('#menu-toggle');
  const panel = document.querySelector('#menu-panel');
  const nav = panel.querySelector('nav');
  const content = panel.querySelector('.menu-content');
  const tutorial = content.querySelector('.tutorial-copy');
  const status = panel.querySelector('.menu-status');
  const views = { tutorial: 'Tutorial', market: 'Fish', editor: 'Draw', archive: 'Collection' };
  let view = initialView;
  let collectionFilter = 'all';
  let snapshot;
  let viewKey;
  let detail;
  let marketList = [];
  let marketLoaded = false;
  let marketSort = 'recent';
  let before;
  let busy = false;
  let drag;
  let readyToPlace;
  let updateSequence = 0;
  let lastReport = [''];

  const navButtons = Object.fromEntries(Object.entries(views).map(([id, label]) => [
    id, button(t(label), () => { void show(id); }, nav),
  ]));
  function report(message, values) {
    lastReport = [message, values];
    status.textContent = typeof message === 'string' ? t(message, values) : errorText(message);
  }

  function open(value) {
    shell.open = value;
  }

  async function run(task, control) {
    if (busy) return;
    busy = true;
    if (control) control.disabled = true;
    report('');
    try {
      await task();
    } catch (error) {
      report(error);
    } finally {
      busy = false;
      if (control) control.disabled = false;
      updateLabels();
    }
  }

  function drawOpenMenu() {
    if (view === 'market' && !detail) void show('market');
    else draw();
  }

  shell.addEventListener('toggle', () => {
    if (!shell.open) {
      onClose();
      return;
    }
    readyToPlace = undefined;
    drawOpenMenu();
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      open(false);
      toggle.focus();
    }
  });

  async function show(id) {
    const sequence = ++updateSequence;
    view = id;
    detail = undefined;
    report('');
    draw();
    if (id !== 'market') return;
    try {
      const results = await listFish(null, marketSort);
      if (sequence !== updateSequence) return;
      marketList = results.fish;
      marketLoaded = true;
      before = results.before;
      draw();
    } catch (error) {
      if (sequence === updateSequence) report(error);
    }
  }

  async function showNewFish(code) {
    collectionFilter = 'all';
    await show('archive');
    content.querySelector(`[data-collection-code="${CSS.escape(code)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  const editor = createEditor(async (name, art, facing) => {
    const { fish } = await saveDesign(name, art, facing);
    await act('tick');
    await showNewFish(fish.code);
    report('Saved to collection.');
  }, report);

  document.addEventListener('aquarium-language-change', () => {
    const focused = document.activeElement;
    for (const [id, label] of Object.entries(views)) navButtons[id].textContent = t(label);
    editor.refreshLanguage();
    report(...lastReport);
    draw();
    if (focused?.matches('[data-language]')) focused.focus({ preventScroll: true });
  });

  function updateLabels() {
    if (!snapshot || !shell.open) return;
    const label = panel.querySelector('[data-balance]');
    label.hidden = false;
    label.textContent = t('Fish Bubbles: {balance} o / Feed: {cost} o', { balance: snapshot.coins, cost: snapshot.feedCost });
    const purchase = content.querySelector('[data-fish-price]');
    if (purchase) purchase.disabled = busy || snapshot.coins < Number(purchase.dataset.fishPrice);
    panel.querySelector('[data-crowd]').hidden = snapshot.swimmers.length <= 18;
  }

  function bindPlacement(control, code, stage) {
    control.draggable = true;
    control.addEventListener('dragstart', event => {
      drag = { code, stage };
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', code);
    });
    control.addEventListener('dragend', () => { drag = undefined; });
  }

  function placeControl(parent, code, stage, art) {
    const control = button('', () => {
      readyToPlace = { code, stage };
      open(false);
      document.querySelector('#tank').focus();
    }, parent);
    const label = t(stages[stage]);
    control.setAttribute('aria-label', t('Place {name} ({stage})', { name: fishName(snapshot.species[code]), stage: label }));
    control.append(preview(art), element('span', label, 'stage-label'));
    bindPlacement(control, code, stage);
  }

  function publishForm(parent, code) {
    const form = element('form', '', 'game-form');
    form.noValidate = true;
    const price = input(t('Price in fish bubbles'), 'number');
    price.min = 0;
    price.max = 999;
    price.required = true;
    price.placeholder = t('Price 0-999');
    const submit = element('button', t('Publish'));
    form.append(price, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const amount = price.valueAsNumber;
      if (!Number.isInteger(amount) || amount < 0 || amount > 999) {
        report('Use a whole number from 0 to 999 for the price.');
        price.focus();
        return;
      }
      void run(async () => {
        await publishDesign(code, amount);
        await act('tick');
        report('Published as {code}.', { code });
      }, submit);
    });
    parent.append(form);
  }

  function collectedStages(code) {
    return snapshot.archiveStages?.[code] ?? (snapshot.archive.includes(code) ? [0, 1, 2] : []);
  }

  function adultsInTank() {
    return new Set(snapshot.swimmers.filter(fish => fish.stage === 2).map(fish => fish.species));
  }

  function collectionEntries() {
    const ownedCodes = new Set(snapshot.owned.map(fish => fish.code));
    const adults = adultsInTank();
    const starters = Object.keys(snapshot.species).filter(code => !ownedCodes.has(code)).map(code => ({
      code, matured: adults.has(code) || collectedStages(code).includes(2),
    }));
    return [...starters, ...snapshot.owned];
  }

  function renderCollection() {
    const filters = element('div', '', 'game-actions');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', t('Filter collection'));
    for (const [mode, { label }] of Object.entries(collectionFilters)) {
      const control = button(t(label), () => {
        collectionFilter = mode;
        draw();
        content.querySelector(`[data-collection-filter="${mode}"]`)?.focus();
      }, filters);
      if (mode === 'all') control.title = t('All fish, oldest acquired first');
      control.dataset.collectionFilter = mode;
      control.setAttribute('aria-pressed', String(collectionFilter === mode));
    }
    content.append(filters);

    const filter = collectionFilters[collectionFilter];
    const entries = collectionEntries()
      .filter(filter.matches)
      .map(fish => {
        const waiting = !fish.author && fish.claimed === false;
        return { fish, waiting, available: waiting ? [0] : collectedStages(fish.code) };
      });
    if (!entries.length && filter.empty) content.append(element('p', t(filter.empty)));
    if (entries.some(entry => entry.available.length)) {
      content.append(element('p', t('Drag a fish to the tank, or select it and click the water.')));
    }
    for (const { fish: owned, waiting, available } of entries) {
      const { code } = owned;
      const species = snapshot.species[code];
      const entry = element('article', '', 'fish-entry');
      entry.dataset.collectionCode = code;
      const heading = element('div', '', 'collection-heading');
      heading.append(element('strong', fishName(species)));
      if (owned.matured) heading.append(element('span', t('[RAISED]'), 'collection-raised'));
      if (waiting) heading.append(element('span', t('[TO PLACE]'), 'collection-waiting'));
      else if (!available.length) heading.append(element('small', t('In tank')));
      entry.append(heading);
      if (available.length) {
        const diagrams = element('div', '', 'fish-stages');
        for (const stage of available) placeControl(diagrams, code, stage, species.stages[stage]);
        entry.append(diagrams);
      }
      if (owned.author) {
        const controls = element('div', '', 'game-actions');
        controls.append(document.createTextNode(t('Head direction')));
        headDirectionButton(controls, species.facing ?? 'right', (facing, control) => {
          void run(async () => {
            await setFishFacing(code, facing);
            await act('tick');
          }, control);
        });
        entry.append(controls);
        if (!owned.published) publishForm(entry, code);
      }
      if (owned.published) {
        const actions = element('div', '', 'game-actions');
        button(t(owned.matured && !owned.author ? 'View and comment' : 'Fish details'), () => {
          void run(() => openDetail(code));
        }, actions);
        entry.append(element('small', code), actions);
      }
      content.append(entry);
    }
  }

  async function openDetail(code) {
    const sequence = ++updateSequence;
    const fish = await findFish(code);
    if (sequence !== updateSequence) return;
    view = 'market';
    detail = fish;
    draw();
  }

  function renderMarket() {
    if (detail) {
      const owned = snapshot.owned.find(fish => fish.code === detail.code);
      button(t('Back to fish'), () => { void show('market'); }, content);
      const entry = element('article', '', 'fish-entry');
      entry.append(element('strong', fishName(detail)), element('small', `${detail.code} / ${detail.price} o`));
      const diagrams = element('div', '', 'fish-stages');
      detail.stages.forEach((art, stage) => {
        const figure = element('div');
        figure.append(element('small', t(stages[stage])), preview(art));
        diagrams.append(figure);
      });
      entry.append(diagrams);
      if (detail.comment) entry.append(element('p', detail.comment));
      if (!owned) {
        const code = detail.code;
        const purchase = button(t(detail.price ? 'Buy fry' : 'Claim free fry'), () => {
          void run(async () => {
            await buyFish(code);
            await act('tick');
            await showNewFish(code);
          }, purchase);
        }, entry);
        purchase.dataset.fishPrice = detail.price;
      } else if (owned.matured && !owned.author) {
        const form = element('form', '', 'game-form');
        form.noValidate = true;
        const comment = input(t('Comment'));
        comment.required = true;
        comment.placeholder = t('Comment (20 chars max)');
        const submit = element('button', t('Post comment'));
        form.append(comment, submit);
        form.addEventListener('submit', event => {
          event.preventDefault();
          const message = comment.value.trim();
          if (!message) {
            report('Use 1 to 20 printable characters for the comment.');
            comment.focus();
            return;
          }
          void run(async () => {
            if ([...message].length > 20) throw new Error('Use 20 characters or fewer.');
            await leaveComment(detail.code, message);
            await openDetail(detail.code);
            report('Comment saved.');
          }, submit);
        });
        entry.append(form);
      }
      content.append(entry);
      return;
    }
    if (browserGame) {
      const sorts = element('div', '', 'game-actions');
      const options = [['recent', 'Recent'], ['random', 'Random'], ['popular', 'Popular'], ['default', 'Default Fish']];
      for (const [mode, name] of options) {
        const sort = button(t(name), () => {
          marketSort = mode;
          marketLoaded = false;
          marketList = [];
          before = null;
          void show('market');
        }, sorts);
        sort.setAttribute('aria-pressed', String(mode === marketSort));
      }
      content.append(sorts);
    }
    const lookup = element('form', '', 'game-form');
    lookup.noValidate = true;
    const code = input(t('Fish code'));
    code.placeholder = t('Enter fish code');
    code.required = true;
    const find = element('button', t('Find'));
    lookup.append(code, find);
    lookup.addEventListener('submit', event => {
      event.preventDefault();
      if (!code.value.trim()) {
        report('Enter fish code');
        code.focus();
        return;
      }
      void run(() => openDetail(code.value), find);
    });
    content.append(lookup);
    if (marketLoaded && !marketList.length) content.append(element('p', t('No fish published yet.')));
    for (const fish of marketList) {
      const entry = element('article', '', 'fish-entry');
      entry.append(preview(fish.fry ?? fish.stages[2]));
      button(`${fishName(fish)} / ${fish.price} o`, () => { void run(() => openDetail(fish.code)); }, entry);
      content.append(entry);
    }
    if (before) {
      const more = button(t('Load more'), () => {
        void run(async () => {
          const sequence = updateSequence;
          const results = await listFish(before, marketSort);
          if (sequence !== updateSequence) return;
          const existing = new Set(marketList.map(fish => fish.code));
          marketList.push(...results.fish.filter(fish => !existing.has(fish.code)));
          before = results.before;
          draw();
        }, more);
      }, content);
    }
  }

  function dataKey() {
    const archive = snapshot.archive.map(code => [code, snapshot.species[code].facing, snapshot.archiveStages?.[code]]);
    return JSON.stringify([archive, snapshot.owned, [...adultsInTank()]]);
  }

  function draw() {
    if (!shell.open) return;
    for (const [id, control] of Object.entries(navButtons)) {
      control.setAttribute('aria-pressed', String(id === view));
    }
    content.replaceChildren();
    if (!snapshot) {
      content.append(element('p', t('Connecting...')));
      return;
    }
    viewKey = dataKey();
    if (view === 'tutorial') content.append(tutorial);
    else if (view === 'editor') content.append(editor.node);
    else if (view === 'market') renderMarket();
    else renderCollection();
    updateLabels();
  }

  return {
    update(next) {
      const starting = !snapshot;
      snapshot = next;
      if (starting && shell.open) {
        drawOpenMenu();
        return;
      }
      if (viewKey === undefined || ((view === 'archive' || view === 'market') && viewKey !== dataKey())) draw();
      updateLabels();
    },
    report,
    allowDrop(event) {
      if (!drag) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    drop(event) {
      if (!drag) return;
      event.preventDefault();
      const current = drag;
      drag = undefined;
      void run(async () => { await place(current, event); open(false); });
    },
    placeSelected(event) {
      if (!readyToPlace) return false;
      const selection = readyToPlace;
      readyToPlace = undefined;
      void run(() => place(selection, event));
      return true;
    },
  };
}
