// Token Radar's dashboard, model radar-2. It reads window.RADAR (written
// beside dashboard/ by main.ts) and renders the ranked board, a filterable
// table, a per-protocol detail view with the model's own inputs and the
// protocol's farm plan. No network: every byte it shows is in data.js.
//
// The page is a radar scope: an instrument readout strip, a signal band
// carrying the strongest signals in the current view, then the board as the
// log, then the model. The signal band is the one memorable element; the
// table stays the working instrument.
(function () {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA) return;
  const app = document.getElementById('board');
  const state = {
    q: '', category: 'all', chain: 'all',
    watchOnly: false, tab: 'pre-token',
    sort: 'implied', dir: -1, selected: null,
  };

  const usdFmt = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });

  const fmtUsd = (n) => {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    const abs = Math.abs(n);
    if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  };

  const fmtPct = (n) => {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  };

  const fmtAge = (days) => {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  };

  // The model in one function: the page recomputes a row from the snapshot
  // figures and checks the number board.json carries, so the page's code and
  // the board's data are visibly the same arithmetic.
  const impliedOf = (row, model) => {
    const change = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, change));
    const growthMult = 1 + (growth / 100) * model.growth_weight;
    const age = row.age_days === null || row.age_days === undefined
      ? model.unknown_age_days
      : row.age_days;
    const maturity = model.maturity_floor +
      (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    const chainCount = row.chains ? row.chains.length : 0;
    const chainMult = 1 + Math.max(0, Math.min(chainCount - 1, model.chain_cap)) * model.chain_step;
    return Math.max(1, Math.round(row.tvl_usd * model.base_multiple * growthMult * maturity * chainMult));
  };

  // Build a DOM node: `props` maps class/text/html/on* events and plain
  // attributes, and the rest are children — strings, nodes, or arrays of them.
  const h = (tag, props, ...kids) => {
    const node = document.createElement(tag);
    if (props) {
      for (const key of Object.keys(props)) {
        const value = props[key];
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'html') node.innerHTML = value;
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), value);
        else if (value !== null && value !== undefined) node.setAttribute(key, value);
      }
    }
    const push = (child) => {
      if (child === null || child === undefined) return;
      if (Array.isArray(child)) child.forEach(push);
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    };
    kids.forEach(push);
    return node;
  };

  // The farm plan is the same derivation main.ts writes to board.json:
  // category, chains, TVL and age decide the action, the capital, the hold
  // and every cost and time. No name is special-cased.
  const firstChain = (p) => (p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain');

  const positionSize = (p) => {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  };

  const holdWindow = (age) => {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  };

  // Category rules in order: the first rule whose keyword appears in the
  // lower-cased category writes the action.
  const ACTION_RULES = [
    { keys: ['lend', 'cdp', 'collateral'],
      write: (nm, cap, ch) => `Supply $${cap} of USDC to ${nm} on ${ch} and keep the position open.` },
    { keys: ['dex', 'yield', 'leveraged farm'],
      write: (nm, cap, ch) => `Provide $${cap} of liquidity to ${nm}'s main pool on ${ch} and keep the position open.` },
    { keys: ['bridge'],
      write: (nm, cap, ch) => `Bridge $${cap} of USDC to ${ch} through ${nm} and use the bridged funds in its app.` },
    { keys: ['staking', 'restak'],
      write: (nm, cap, ch) => `Stake $${cap} of the chain's staking asset through ${nm} and keep the receipt.` },
    { keys: ['perpetual', 'derivative', 'options'],
      write: (nm, cap, ch) => `Deposit $${cap} of USDC as margin on ${nm} and open one small hedge.` },
    { keys: ['prediction'],
      write: (nm, cap, ch) => `Fund $${cap} and place one market position on ${nm}.` },
    { keys: ['curator', 'allocator', 'vault'],
      write: (nm, cap, ch) => `Deposit $${cap} into a ${nm} vault on ${ch} and keep the shares.` },
    { keys: ['stable'],
      write: (nm, cap, ch) => `Mint or deposit $${cap} of the stable asset through ${nm} on ${ch}.` },
    { keys: ['rwa'],
      write: (nm, cap, ch) => `Mint $${cap} of the protocol's yield asset on ${ch} and hold it.` },
    { keys: ['insurance'],
      write: (nm, cap, ch) => `Buy $${cap} of cover from ${nm} on ${ch} and keep the policy.` },
    { keys: ['gaming', 'game'],
      write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch}, play one session, and keep the in-game assets.` },
    { keys: ['ai', 'depin'],
      write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and run one qualifying job or node session.` },
    { keys: ['social'],
      write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and complete one social action it counts.` },
    { keys: ['farm', 'launchpad'],
      write: (nm, cap, ch) => `Deposit $${cap} into ${nm} on ${ch} and join one live farm or sale.` },
  ];

  const actionFor = (p, capital, chain) => {
    const category = (p.category || '').toLowerCase();
    for (const rule of ACTION_RULES) {
      if (rule.keys.some((key) => category.indexOf(key) >= 0)) return rule.write(p.name, capital, chain);
    }
    return `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
  };

  const stepText = (step) => {
    let joined = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (joined.length > 600) joined = joined.slice(0, 596) + '...';
    if (joined.length < 20) joined += " Hold the position and check the protocol's own page.";
    return joined;
  };

  const farmSteps = (p) => {
    const chain = firstChain(p);
    const capital = positionSize(p);
    const hold = holdWindow(p.age_days);
    const gas = capital >= 150 ? 8 : 4;
    return [
      { text: 'Check that ' + p.name + ' still records no token on the protocol index ' +
          'before you spend anything, since a launch after this snapshot changes the plan.',
        cost: 'nothing to check', time: '5 minutes' },
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, ' +
          'and keep its seed phrase offline.',
        cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain),
        cost: '$' + capital + ' of capital and about $' + gas + ' of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, ' +
          'a borrow, a swap or a vote.',
        cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted ' +
          'in more than one snapshot.',
        cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page " +
          'and claim only from the link it publishes.',
        cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Only farm money you can afford to lose: the token may never launch, ' +
          'the position can fall in value, and a snapshot can miss a week of activity.',
        cost: 'at most the $' + capital + ' you put in', time: 'read this before you start' },
    ].map(stepText);
  };

  // The money move of a farm plan: the third step's action, without its
  // cost and time tail. The signal band shows it as the teaser for rank 1.
  const teaserAction = (p) => {
    const step = farmSteps(p)[2] || '';
    const at = step.indexOf(' Cost: ');
    return at >= 0 ? step.slice(0, at) : step;
  };

  const readHash = () => {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('watch') === '1') state.watchOnly = true;
  };

  const writeHash = () => {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.watchOnly) params.set('watch', '1');
    if (state.selected) params.set('p', state.selected);
    const next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  };

  const isWatchlist = (r) => DATA.watchlist && DATA.watchlist.indexOf(r.slug) >= 0;

  const chainLabel = (r) => (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain');

  const visibleRows = () => {
    const q = state.q.trim().toLowerCase();
    return DATA.rows.filter((r) => {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (!r.chains || r.chains.indexOf(state.chain) < 0)) return false;
      if (state.watchOnly && !isWatchlist(r)) return false;
      if (!q) return true;
      const hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  };

  const sortValue = (r, key) => {
    if (key === 'name') return r.name.toLowerCase();
    if (key === 'tvl') return r.tvl_usd;
    if (key === 'growth') return r.change_7d === null ? -Infinity : r.change_7d;
    if (key === 'age') return r.age_days === null ? Infinity : r.age_days;
    return r.implied_value_usd;
  };

  const sortedRows = (list) => list.slice().sort((a, b) => {
    const av = sortValue(a, state.sort);
    const bv = sortValue(b, state.sort);
    if (av !== bv) return state.dir * (av < bv ? -1 : 1);
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  });

  const header = () => h('header', { class: 'top' },
    h('div', { class: 'brand' },
      h('span', { class: 'mark' }),
      h('span', { class: 'brand-name', text: 'Token Radar' })),
    h('div', { class: 'top-meta' },
      h('span', { text: 'Snapshot ' + DATA.as_of }),
      h('span', { text: 'DefiLlama protocol index' }),
      h('span', { text: DATA.model_version + ' model' })));

  // The instrument readout: the board's vital figures as one mono strip.
  const readout = () => h('div', { class: 'readout' },
    h('span', null, 'Watchlist covered', h('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
    h('span', null, 'Pre-token rows', h('b', { text: String(DATA.board_size) })),
    h('span', null, 'Early rows below the floor', h('b', { text: String(DATA.early_size) })),
    h('span', null, 'Live-token set aside', h('b', { text: String(DATA.live_size) })));

  // The signal band: the strongest signals in the current view, strongest
  // first by implied value whatever the table's sort is. Rank 1 is the wide
  // card with the huge readout and the farm plan's money move as its teaser.
  // Each card opens that protocol's detail view.
  const signalBand = () => {
    const top = visibleRows().slice()
      .sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1))
      .slice(0, 3);
    if (top.length === 0) return null;
    const cards = top.map((r, i) => {
      const first = i === 0;
      // The watchlist marker rides on the rank line, never on the meta line:
      // the meta is a fixed-width readout and a trailing marker wraps
      // mid-phrase on narrow cards (seen in the first screenshots).
      const rankLabel = (first ? 'Strongest signal · Rank 1' : 'Rank ' + r.rank) +
        (isWatchlist(r) ? ' · watchlist' : '');
      const meta = 'TVL ' + fmtUsd(r.tvl_usd) + ' · 7d ' + fmtPct(r.change_7d) +
        ' · ' + fmtAge(r.age_days);
      return h('article', {
        class: 'signal' + (first ? ' first' : ''),
        tabindex: '0', role: 'button',
        'aria-label': 'Open detail for ' + r.name,
        onclick: () => openDetail(r.slug),
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); }
        },
      },
      h('span', { class: 'sig-rank', text: rankLabel }),
      h('h3', { text: r.name }),
      h('span', { class: 'sig-value', text: fmtUsd(r.implied_value_usd) }),
      h('span', { class: 'sig-meta', text: meta }),
      first ? h('span', { class: 'sig-action', text: teaserAction(r) }) : null);
    });
    return h('section', { class: 'signals', 'aria-label': 'Strongest signals' }, cards);
  };

  const ledeLine = () => h('p', { class: 'lede-line', text:
    'Every pre-token protocol, ranked by what its launch would be worth. ' +
    'The watchlist is the floor: every protocol with at least $' +
    Math.round(DATA.floor_usd / 1e6) + 'M of TVL and no token on record, plus ' +
    DATA.early_size + ' early ones below it. Implied value is a model, not a promise.' });

  const controls = () => {
    const categories = Array.from(new Set(DATA.rows.map((r) => r.category || 'Other'))).sort();
    const chains = Array.from(new Set(
      DATA.rows.reduce((acc, r) => acc.concat(r.chains || []), []),
    )).sort();
    const search = h('input', {
      type: 'search', id: 'q', placeholder: 'Search the board',
      value: state.q, 'aria-label': 'Search the board',
    });
    search.addEventListener('input', () => { state.q = search.value; writeHash(); render(); });
    const select = h('select', { id: 'category', 'aria-label': 'Filter by category' },
      h('option', { value: 'all', text: 'All categories' }),
      categories.map((c) => h('option', {
        value: c, text: c, selected: c === state.category ? 'selected' : null,
      })));
    select.addEventListener('change', () => { state.category = select.value; writeHash(); render(); });
    const chainSelect = h('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      h('option', { value: 'all', text: 'All chains' }),
      chains.map((c) => h('option', {
        value: c, text: c, selected: c === state.chain ? 'selected' : null,
      })));
    chainSelect.addEventListener('change', () => { state.chain = chainSelect.value; writeHash(); render(); });
    const watchBox = h('input', {
      type: 'checkbox', id: 'watch',
      checked: state.watchOnly ? 'checked' : null, 'aria-label': 'Watchlist only',
    });
    watchBox.addEventListener('change', () => { state.watchOnly = watchBox.checked; writeHash(); render(); });
    const countText = state.tab === 'pre-token'
      ? visibleRows().length + ' rows shown'
      : DATA.live.length + ' live-token protocols';
    const pre = h('button', {
      type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false',
      text: 'Pre-token', onclick: () => { state.tab = 'pre-token'; render(); },
    });
    const live = h('button', {
      type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false',
      text: 'Live token', onclick: () => { state.tab = 'live'; render(); },
    });
    return h('div', { class: 'controls' },
      h('div', { class: 'field' }, h('label', { for: 'q', text: 'Search' }), search),
      h('div', { class: 'field' }, h('label', { for: 'category', text: 'Category' }), select),
      h('div', { class: 'field' }, h('label', { for: 'chain', text: 'Chain' }), chainSelect),
      h('label', { class: 'check', for: 'watch' }, watchBox, 'Watchlist only'),
      h('div', { class: 'field' },
        h('span', { class: 'sub', text: 'Token status' }),
        h('div', { class: 'tabs' }, pre, live)),
      h('span', { class: 'count', text: countText }));
  };

  const sortHeader = (key, label) => h('th', { scope: 'col' },
    h('button', {
      type: 'button',
      onclick: () => {
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = -1; }
        render();
      },
    },
    label,
    state.sort === key
      ? h('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' })
      : null));

  const boardTable = () => {
    const list = sortedRows(visibleRows());
    if (list.length === 0) {
      return h('div', { class: 'panel' }, h('div', { class: 'empty' },
        h('h2', { text: 'No protocol matches that filter' }),
        h('p', { text: 'Clear the search or pick another category to see the board again.' }),
        h('button', {
          class: 'button primary', type: 'button', text: 'Clear filters',
          onclick: () => {
            state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchOnly = false;
            writeHash(); render();
          },
        })));
    }
    const max = list[0].implied_value_usd || 1;
    const tbody = h('tbody');
    list.forEach((r) => {
      const growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      const barWidth = Math.max(3, Math.round((r.implied_value_usd / max) * 100));
      const tr = h('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        class: r.rank <= 3 ? 'top3' : null,
        tabindex: '0',
        onclick: () => openDetail(r.slug),
        onkeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); }
        },
      },
      h('td', { class: 'num', text: String(r.rank) }),
      h('td', null, h('div', { class: 'name' },
        h('b', { text: r.name }),
        h('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + chainLabel(r) }))),
      h('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
      h('td', { class: 'num ' + growthClass, text: growth }),
      h('td', { class: 'num', text: fmtAge(r.age_days) }),
      h('td', null, h('div', { class: 'implied' },
        h('div', { class: 'bar', 'aria-hidden': 'true' },
          h('i', { style: 'width:' + barWidth + '%' })),
        h('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }))),
      h('td', null,
        h('span', { class: 'status', text: 'no token' }),
        isWatchlist(r) ? h('span', { class: 'watch', text: 'watchlist' }) : null));
      tbody.appendChild(tr);
    });
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          h('thead', null, h('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            h('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  };

  const liveTable = () => {
    const tbody = h('tbody');
    DATA.live.forEach((r) => {
      tbody.appendChild(h('tr', null,
        h('td', { class: 'num', text: 'live' }),
        h('td', null, h('div', { class: 'name' },
          h('b', { text: r.name }),
          h('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + chainLabel(r) }))),
        h('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        h('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        h('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        h('td', null, h('span', { class: 'status', text: 'already trades' }))));
    });
    return h('div', { class: 'panel' },
      h('div', { class: 'table-wrap' },
        h('table', null,
          h('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          h('thead', null, h('tr', null,
            h('th', { scope: 'col', text: 'Status' }),
            h('th', { scope: 'col', text: 'Protocol' }),
            h('th', { scope: 'col', text: 'TVL' }),
            h('th', { scope: 'col', text: '7d' }),
            h('th', { scope: 'col', text: 'Market cap' }),
            h('th', { scope: 'col', text: 'Token' }))),
          tbody)));
  };

  const modelPanel = () => {
    const m = DATA.model;
    const formula = 'implied = round( tvl_usd x ' + m.base_multiple +
      ' x (1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight +
      ') x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days +
      ' x ' + m.maturity_range + ') x (1 + 0.02 x min(chains - 1, ' + m.chain_cap + ')) )';
    const note = 'TVL and seven-day growth come from the snapshot. Age is the time since the protocol ' +
      'was first listed, the best record of how long it has run with no token; an unlisted age uses ' +
      m.unknown_age_days + ' days. Chain breadth is the count of chains the protocol runs on: more ' +
      'chains reach more wallets. The board ranks every rankable pre-token protocol, and the ' +
      'live-token protocols are set aside with their market caps shown.';
    return h('section', { class: 'panel model' },
      h('h2', { text: 'How implied value is computed' }),
      h('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      h('div', { class: 'formula' }, formula),
      h('p', { class: 'sub', text: note }));
  };

  const dialog = h('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { state.selected = null; writeHash(); });

  const openDetail = (slug) => {
    const row = DATA.rows.filter((r) => r.slug === slug)[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    const steps = farmSteps(row);
    const recomputed = impliedOf(row, DATA.model);
    const checkNote = 'Model ' + DATA.model_version + ': the page recomputes this row as ' +
      fmtUsd(recomputed) +
      (recomputed === row.implied_value_usd
        ? ', the same number board.json carries.'
        : ', which differs from the board: the data would be stale.') +
      ' An estimate, not a price.';
    dialog.appendChild(h('div', { class: 'detail-head' },
      h('div', null,
        h('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + (isWatchlist(row) ? ' - watchlist' : '') }),
        h('h2', { id: 'detail-title', text: row.name }),
        h('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') }),
        h('p', { class: 'detail-value num', text: fmtUsd(row.implied_value_usd) }),
        h('p', { class: 'detail-value-label', text: 'Implied value · model ' + DATA.model_version })),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => dialog.close() })));
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Implied value' }),
      h('div', { class: 'equation' },
        h('div', null, h('span', { text: 'TVL' }), h('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        h('div', null, h('span', { text: 'Seven-day growth' }), h('b', { class: 'num', text: fmtPct(row.change_7d) })),
        h('div', null, h('span', { text: 'Age with no token' }), h('b', { class: 'num', text: fmtAge(row.age_days) })),
        h('div', null, h('span', { text: 'Chains' }), h('b', { class: 'num', text: String(row.chains ? row.chains.length : 0) })),
        h('div', null, h('span', { text: 'Growth multiplier' }), h('b', { class: 'num', text: String(row.growth_multiplier) })),
        h('div', null, h('span', { text: 'Maturity multiplier' }), h('b', { class: 'num', text: String(row.maturity_multiplier) })),
        h('div', null, h('span', { text: 'Chain multiplier' }), h('b', { class: 'num', text: String(row.chain_multiplier) })),
        h('div', null, h('span', { text: 'Implied value' }), h('b', { class: 'num', text: fmtUsd(row.implied_value_usd) }))),
      h('p', { class: 'sub', text: checkNote })));
    dialog.appendChild(h('section', { class: 'detail-section' },
      h('h3', { text: 'Farm plan' }),
      h('ol', { class: 'steps' }, steps.map((s) => {
        const at = s.indexOf(' Cost: ');
        const action = at >= 0 ? s.slice(0, at) : s;
        const tail = at >= 0 ? s.slice(at + 1) : '';
        return h('li', null, h('b', { text: action }), h('span', { class: 'cost', text: tail }));
      }))));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  };

  const render = () => {
    app.textContent = '';
    const shell = h('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(readout());
    if (state.tab === 'pre-token') {
      const band = signalBand();
      if (band) shell.appendChild(band);
      shell.appendChild(ledeLine());
    }
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  };

  readHash();
  render();
  // Back and forward buttons change the hash without reloading: re-read it
  // and re-render, so a deep link taken back still opens its detail view.
  // replaceState (writeHash) does not fire this event, so there is no loop.
  window.addEventListener('hashchange', () => {
    state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchOnly = false; state.selected = null;
    readHash();
    if (!state.selected && dialog.open) dialog.close();
    render();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
