// 暴击概率页面：暴击组（场上人数、暴击星数、绿卡打头 / Mighty Chain、每名从者的集星权重和集中度、配卡和要打出并暴击的牌）
// → 用 crit.js 计算 → 显示「发到选中的牌、并且暴击成功」的概率和计算过程。规则见《世界线规则.md》
(function () {
  'use strict';

  const C = window.Crit, D = window.Deal, G = window.Groups, KA = window.KillApp;
  const esc = G.escapeHtml;
  const $ = (id) => document.getElementById(id);
  const CARDS = [0, 1, 2, 3, 4];
  const MAX_PLAY = 3;                                    // 一回合最多打出 3 张指令卡
  const MAX_TERMS = 30;                                  // 计算过程最多列出几种手牌
  const ROLE_TEXT = ['不需要', '必须', '任选'];
  const ownerName = (o) => '从者' + (o + 1);
  const letter = (color) => (color === 'X' ? '' : '<b class="c-' + color + '">' + color + '</b>');

  // ---------- 输入（全角数字转半角，允许小数；百分比可以带 %，集中度可以是负数） ----------

  function normalize(text) {
    return String(text)
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[．。]/g, '.')
      .replace(/[−－—]/g, '-').replace(/＋/g, '+')
      .replace(/[,，\s]/g, '');
  }

  function parseNum(text, signed) {
    const t = normalize(String(text).replace(/[%％]\s*$/, ''));
    if (t === '') return { empty: true, value: 0 };
    if (!(signed ? /^[+-]?(\d+\.?\d*|\.\d+)$/ : /^(\d+\.?\d*|\.\d+)$/).test(t)) return { error: signed ? '请输入数字（可以是负数）' : '请输入数字' };
    return { value: Number(t) };
  }

  // ---------- 暴击组的数据 ----------
  //   servants: 场上人数 3 / 2；stars: 暴击星数；chain: 绿卡打头 / Mighty Chain；k: 任选的牌里至少几张暴击
  //   owners[o]: { deck: 配卡（'' = 不指定，只看权重）, marked: 纹章 × 5, weight: 集星权重, gather: 集中度 buff %,
  //                colors: { B, A, Q } 这种颜色的卡的集中度 buff %, picks: 要打出 × 5, roles: 0 不需要 / 1 必须 / 2 任选 × 5 }

  const blankOwner = (deck) => ({ deck, marked: [false, false, false, false, false], weight: '', gather: '', colors: { B: '', A: '', Q: '' },
    picks: [false, false, false, false, false], roles: [0, 0, 0, 0, 0] });

  function create() {
    return { servants: 3, stars: '', chain: false, k: 1, owners: [blankOwner('BBAAQ'), blankOwner(''), blankOwner('')] };
  }

  function cleanData(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.owners)) return null;
    const str = (v) => (typeof v === 'string' ? v.slice(0, 12) : typeof v === 'number' ? String(v) : '');
    const d = create();
    d.servants = raw.servants === 2 ? 2 : 3;
    d.stars = str(raw.stars);
    d.chain = raw.chain === true;
    d.k = Number.isInteger(raw.k) && raw.k >= 1 && raw.k <= MAX_PLAY ? raw.k : 1;
    raw.owners.slice(0, 3).forEach((o, i) => {
      if (!o || typeof o !== 'object') return;
      const deck = D.DECKS.indexOf(o.deck) >= 0 ? o.deck : '';
      const bools = (a) => CARDS.map((k) => !!(deck && Array.isArray(a) && a[k]));
      const picks = bools(o.picks);
      d.owners[i] = {
        deck, marked: bools(o.marked), weight: str(o.weight), gather: str(o.gather),
        colors: { B: str(o.colors && o.colors.B), A: str(o.colors && o.colors.A), Q: str(o.colors && o.colors.Q) },
        picks, roles: CARDS.map((k) => (picks[k] && Array.isArray(o.roles) && [0, 1, 2].indexOf(o.roles[k]) >= 0 ? o.roles[k] : 0)),
      };
    });
    return d;
  }

  const store = new G.GroupStore({
    key: 'killprob.crit.v1', label: '暴击组', idPrefix: 'c',
    naming: (n) => '暴击组' + n,
    create, clean: cleanData,
  });

  // ---------- 计算 ----------

  /**
   * 暴击组 → 计算用的输入。返回 { status: 'ok', spec } 或 { status: 'idle' | 'error', message }，另有 errors（输入框的 data-path → 错误说明）。
   * spec = { servants, stars, chain, k, owners: [{ cards, weight, gather, colors, picks, roles }] }（crit.js 的 compute、综合页用）
   */
  function build(d) {
    const errors = {};
    let missing = null, typed = false;
    const need = (label) => { if (!missing) missing = label; };
    const stars = (() => {
      const t = normalize(d.stars);
      if (t === '') { need('暴击星数'); return 0; }
      typed = true;
      if (!/^\d+$/.test(t)) { errors.stars = '请输入整数'; return 0; }
      if (Number(t) > C.MAX_STARS) { errors.stars = '最多 50 颗（5 张卡各 10 颗）'; return 0; }
      return Number(t);
    })();
    const owners = [];
    for (let o = 0; o < d.servants; o++) {
      const own = d.owners[o], p = 'owners.' + o + '.';
      const w = parseNum(own.weight, false);
      if (w.error) errors[p + 'weight'] = w.error;
      else if (w.empty) need(ownerName(o) + '的集星权重');
      else typed = true;
      const num = (key) => {
        const r = parseNum(key === 'gather' ? own.gather : own.colors[key], true);
        if (r.error) errors[p + (key === 'gather' ? 'gather' : 'colors.' + key)] = r.error;
        return r.value || 0;
      };
      owners.push({
        cards: own.deck ? D.deckCards(own.deck, own.marked) : null, weight: w.value || 0, gather: num('gather'),
        colors: own.deck ? { B: num('B'), A: num('A'), Q: num('Q') } : {},
        picks: own.deck ? own.picks.slice() : [false, false, false, false, false], roles: own.deck ? own.roles.slice() : [0, 0, 0, 0, 0],
      });
    }
    const res = { errors };
    if (Object.keys(errors).length) return Object.assign(res, { status: 'error', message: '请检查标红的输入' });
    const picked = owners.reduce((s, o) => s + o.picks.filter(Boolean).length, 0);
    if (picked > MAX_PLAY) return Object.assign(res, { status: 'error', message: '选了 ' + picked + ' 张牌：一回合最多打出 ' + MAX_PLAY + ' 张指令卡' });
    const roleCount = (r) => owners.reduce((s, o) => s + o.roles.filter((x, i) => o.picks[i] && x === r).length, 0);
    const must = roleCount(1), anys = roleCount(2);
    if (!must && !anys) return Object.assign(res, { status: 'idle', message: '在配卡下面选要打出的牌，「暴击」一行标成「必须」或「任选」后自动计算' });
    if (missing) return Object.assign(res, { status: 'idle', message: (typed ? '还要填：' : '输入后自动计算，还要填：') + missing });
    return Object.assign(res, { status: 'ok', spec: { servants: d.servants, stars, chain: d.chain, k: anys ? Math.min(d.k, anys) : 0, owners }, must, anys });
  }

  /** 一个暴击组的结果：{ status: 'ok', r: crit.js 的 compute 结果, spec } / { status: 'idle' | 'error', message }（按输入记住最近的几个，不要改结果） */
  const evalCache = new Map();
  function evaluate(data) {
    const key = JSON.stringify(data);
    if (evalCache.has(key)) return evalCache.get(key);
    const b = build(data);
    const out = b.status !== 'ok' ? b : { status: 'ok', spec: b.spec, r: C.compute(Object.assign({ cardTypes: D.cardTypes }, b.spec)) };
    if (evalCache.size >= 40) evalCache.delete(evalCache.keys().next().value);
    evalCache.set(key, out);
    return out;
  }

  function summary(g) {
    const e = evaluate(g.data);
    return e.status === 'ok' ? KA.formatShort(e.r.total) : '未完成';
  }

  // ---------- 文字 ----------

  const pct = KA.formatPct, short = KA.formatShort;
  const fmt = (n) => new Intl.NumberFormat('en-US').format(n);
  const num = (x) => String(Math.round(x * 1000) / 1000);

  /** 一种牌的名称：「从者1 的 B」「从者1 的纹章B」「从者2 的牌」 */
  function typeName(t, many) {
    const who = many ? ownerName(t.owner) + ' 的' : '';
    if (t.color === 'X') return ownerName(t.owner) + ' 的牌';
    return who + (t.marked ? '纹章' : '') + letter(t.color) + (t.marked ? '（第 ' + (t.members[0] + 1) + ' 张）' : '');
  }

  /** 一手牌：每种牌各几张 */
  function handText(r, y) {
    const parts = [];
    r.types.forEach((t, j) => {
      if (!y[j]) return;
      parts.push(t.color === 'X' ? ownerName(t.owner) + ' ×' + y[j] : ownerName(t.owner) + ' ' + (t.marked ? '纹章' : '') + letter(t.color) + '×' + y[j]);
    });
    return parts.join('，');
  }

  function stepsHtml(d, spec, r) {
    const out = [];
    const many = spec.owners.length > 1;
    // 1. 每种牌的权重
    const rows = r.types.map((t) => {
      const o = spec.owners[t.owner], cb = t.color === 'X' ? 0 : (o.colors[t.color] || 0), buff = o.gather + cb;
      const expr = buff ? num(o.weight) + ' × (1 ' + (buff >= 0 ? '+ ' : '− ') + num(Math.abs(buff)) + '%) = ' + num(t.w) : num(t.w);
      return '<li>' + (t.color === 'X' ? ownerName(t.owner) + ' 的 5 张牌' : typeName(t, true) + ' ×' + t.size) + '：' + expr + '</li>';
    });
    out.push('<p>每张卡的权重 = 集星权重 × (1 + 集中度 buff + 这种颜色的集中度 buff)：</p><ul>' + rows.join('') + '</ul>');
    out.push('<p>每回合再把随机加成 50、20、20、0、0 分给发到的 5 张卡（30 种分法，可能性相同）。暴击星一颗一颗分：' +
      '每颗落到某张卡的概率 = 这张卡的权重 / 还没满的卡的权重之和，一张卡最多 10 颗。暴击率 = 星数 × 10%' +
      (spec.chain ? ' + 20%（绿卡打头 / Mighty Chain）' : '') + '，最多 100%。</p>');
    // 2. 要打出的牌
    const roles = [];
    r.types.forEach((t, j) => {
      const x = r.roles[j];
      if (!x) return;
      const bits = [];
      if (x.must) bits.push('必须暴击 ' + x.must + ' 张');
      if (x.any) bits.push('任选 ' + x.any + ' 张');
      if (x.plain) bits.push('不需要暴击 ' + x.plain + ' 张');
      roles.push(typeName(t, many) + '：' + bits.join('、'));
    });
    const anys = spec.k ? '，任选的牌里至少 ' + spec.k + ' 张暴击' : '';
    out.push('<p>要打出的牌：' + roles.join('；') + '。成功 = 必须暴击的都暴击' + anys + '。同一种牌发到的比要的多时，星多的当「必须」、其次当「任选」。</p>');
    // 3. 手牌
    out.push('<p>从 ' + r.deck + ' 张里发 5 张：C(' + r.deck + ',5) = ' + fmt(r.all) + ' 种，每种可能性相同。发到选中的牌的有 ' + fmt(r.dealtWays) + ' 种 = ' + pct(r.dealt) + '。</p>');
    if (r.hands.length) {
      const list = r.hands.slice(0, MAX_TERMS).map((h) => '<li>' + handText(r, h.y) + '：' + fmt(h.ways) + ' 种，暴击成功 ' + pct(h.c) + '</li>');
      out.push('<p>发到的各种手牌（按「种数 × 暴击成功率」从大到小）：</p><ol>' + list.join('') + '</ol>');
      if (r.hands.length > MAX_TERMS) out.push('<p>……共 ' + r.hands.length + ' 种手牌，只列出前 ' + MAX_TERMS + ' 种</p>');
    }
    out.push('<p class="sum">发到后暴击成功 = Σ 种数 × 暴击成功率 / ' + fmt(r.dealtWays) + ' = ' + pct(r.crit) + '</p>');
    out.push('<p class="sum">合计 = ' + pct(r.dealt) + ' × ' + pct(r.crit) + ' = ' + pct(r.total) + '</p>');
    return out.join('');
  }

  // ---------- 画页面 ----------

  const opening = new Set();                             // 正在选配卡的从者

  function deckButtons(o, current) {
    return D.DECKS.map((deck) =>
      '<button type="button" data-act="deck" data-owner="' + o + '" data-deck="' + deck + '" class="' + (deck === current ? 'on' : '') + '" aria-pressed="' + (deck === current) + '">' +
      deck.split('').map(letter).join('') + '</button>').join('');
  }

  function field(path, name, value, placeholder, hint) {
    return '<label class="field" data-field="' + path + '"><span class="field-name">' + name + '</span>' +
      '<input type="text" inputmode="decimal" enterkeyhint="next" autocomplete="off" data-path="' + path + '" value="' + esc(value) + '" placeholder="' + esc(placeholder) + '">' +
      '<span class="field-hint" data-default="' + esc(hint || '') + '">' + esc(hint || '') + '</span></label>';
  }

  function classSelect(o) {
    return '<select class="cls-pick" data-act="class" data-owner="' + o + '" aria-label="' + ownerName(o) + '按职阶填集星权重">' +
      '<option value="">按职阶填</option>' + C.CLASSES.map((c) => '<option value="' + c.weight + '">' + c.name + ' ' + c.weight + '</option>').join('') + '</select>';
  }

  /** 同色有两张以上开了纹章时按顺序编号 ①②③ */
  const CIRCLED = ['①', '②', '③', '④', '⑤'];
  function markSuffix(own, i) {
    if (!own.marked[i]) return '';
    const same = CARDS.filter((j) => own.marked[j] && own.deck[j] === own.deck[i]);
    return same.length > 1 ? CIRCLED[same.indexOf(i)] : '';
  }

  function ownerGrid(own, o) {
    let h = '<div class="g-label"></div>';
    own.deck.split('').forEach((color, i) => {
      const badge = own.marked[i] ? ' marked" data-badge="纹' + markSuffix(own, i) : '';
      h += '<div class="chip ' + color + badge + '">' + color + '</div>';
    });
    h += '<div class="g-label">纹章</div>';
    own.marked.forEach((on, i) => {
      h += '<button type="button" class="mark' + (on ? ' on' : '') + '" data-act="mark" data-owner="' + o + '" data-card="' + i + '" aria-pressed="' + on + '">纹章</button>';
    });
    h += '<div class="g-label">打出</div>';
    own.picks.forEach((on, i) => {
      h += '<button type="button" class="pick' + (on ? ' on' : '') + '" data-act="pick" data-owner="' + o + '" data-card="' + i + '" aria-pressed="' + on +
        '" aria-label="这回合要发到并打出' + ownerName(o) + '的第 ' + (i + 1) + ' 张牌 ' + own.deck[i] + '">' + (on ? '✓' : '') + '</button>';
    });
    h += '<div class="g-label">暴击</div>';
    own.picks.forEach((on, i) => {
      const role = own.roles[i];
      h += on
        ? '<button type="button" class="role role-' + role + '" data-act="role" data-owner="' + o + '" data-card="' + i + '" aria-label="' + ownerName(o) + '的第 ' + (i + 1) +
          ' 张牌：' + ROLE_TEXT[role] + '暴击，点按切换">' + ROLE_TEXT[role] + '</button>'
        : '<span class="role-off"></span>';
    });
    return '<div class="deal-grid crit-grid">' + h + '</div>';
  }

  function renderOwners(d) {
    let html = '';
    for (let o = 0; o < d.servants; o++) {
      const own = d.owners[o], p = 'owners.' + o + '.';
      html += '<section class="panel owner"><div class="owner-head"><span class="panel-title">' + ownerName(o) + '</span>' +
        (own.deck ? '<button type="button" class="owner-remove" data-act="nodeck" data-owner="' + o + '">不指定配卡</button>' : '') + '</div>' +
        '<div class="cards">' + field(p + 'weight', '集星权重', own.weight, '例如 100', '') + field(p + 'gather', '集中度 buff %', own.gather, '0', '可以是负数') + '</div>' +
        '<div class="crit-cls">' + classSelect(o) + '<span class="option-hint">各从者的准确数值见 Mooncell 的从者页面</span></div>';
      if (own.deck || opening.has(o)) {
        html += '<div class="panel-title crit-sub">配卡</div><div class="decks">' + deckButtons(o, own.deck) + '</div>';
        if (own.deck) {
          html += '<div class="cards cards-3">' + ['B', 'A', 'Q'].map((c) => field(p + 'colors.' + c, letter(c) + ' 卡集中度 %', own.colors[c], '0', '')).join('') + '</div>' +
            '<div class="panel-title crit-sub">要打出的牌 <span class="panel-sub">点「打出」选牌，再点「暴击」切换 必须 / 任选 / 不需要</span></div>' + ownerGrid(own, o);
        }
      } else {
        html += '<button type="button" class="owner-add" data-act="open" data-owner="' + o + '">＋ 指定' + ownerName(o) + '的配卡（要打出他的牌，或者有按颜色的集中度时）</button>';
      }
      html += '</section>';
    }
    $('critOwners').innerHTML = html;
  }

  /** 「从发牌组复制」的选项：每个发牌组 × 条件 × 回合 */
  function copyOptions() {
    const opts = ['<option value="">从发牌组复制配卡和选牌…</option>'];
    window.DealApp.store.list().forEach((g) => {
      const dd = g.data, T = Math.min(dd.scope, dd.servants);
      dd.alts.forEach((a, k) => {
        for (let t = 0; t < T; t++) {
          const label = g.name + (dd.alts.length > 1 ? ' · 条件 ' + (k + 1) : '') + (T > 1 ? ' · 第 ' + (t + 1) + ' 回合' : '');
          opts.push('<option value="' + esc(g.id + '|' + k + '|' + t) + '">' + esc(label) + '</option>');
        }
      });
    });
    return opts.join('');
  }

  function renderControls(d) {
    document.querySelectorAll('#critServants button').forEach((b) => {
      const on = String(d.servants) === b.dataset.value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    });
    document.querySelectorAll('#critChain button').forEach((b) => {
      const on = String(d.chain) === b.dataset.value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
    });
    if (document.activeElement !== $('critStars')) $('critStars').value = d.stars;
    $('critCopy').innerHTML = copyOptions();
  }

  function setHint(el, text, bad) {
    if (!el) return;
    const hint = el.querySelector('.field-hint');
    if (hint) hint.textContent = text || hint.dataset.default || '';
    el.classList.toggle('invalid', !!bad);
  }

  function renderK(d, b) {
    const anys = d.owners.slice(0, d.servants).reduce((s, o) => s + (o.deck ? o.roles.filter((x, i) => o.picks[i] && x === 2).length : 0), 0);
    $('critKRow').hidden = !anys;
    if (!anys) return;
    const k = Math.min(d.k, anys);
    $('critK').innerHTML = '<button type="button" class="dims-step" data-act="k" data-delta="-1" aria-label="至少几张减 1"' + (k <= 1 ? ' disabled' : '') + '>−</button>' +
      '<span class="dims-count">' + k + '</span>' +
      '<button type="button" class="dims-step" data-act="k" data-delta="1" aria-label="至少几张加 1"' + (k >= anys ? ' disabled' : '') + '>＋</button>' +
      '<span class="crit-k-of">/ ' + anys + ' 张</span>';
    if (b && b.status === 'ok') b.spec.k = k;
  }

  function update() {
    const d = store.active().data, b = build(d);
    renderK(d, b);
    document.querySelectorAll('#viewCrit [data-field]').forEach((el) => setHint(el, b.errors[el.dataset.field], !!b.errors[el.dataset.field]));
    setHint($('critStarsField'), b.errors.stars, !!b.errors.stars);
    if (b.status !== 'ok') {
      $('critProb').textContent = '—';
      $('critProb').classList.add('idle');
      $('critMeterBox').hidden = true;
      $('critNote').innerHTML = '<div' + (b.status === 'error' ? ' class="warn"' : '') + '>' + esc(b.message) + '</div>';
      $('critStepsBody').innerHTML = '';
      return;
    }
    const r = evaluate(d).r;
    $('critProb').textContent = pct(r.total);
    $('critProb').classList.remove('idle');
    $('critMeterBox').hidden = false;
    $('critMeter').style.width = r.total * 100 + '%';
    const lines = ['发到选中的牌 ' + short(r.dealt) + ' × 发到后暴击成功 ' + short(r.crit)];
    const freq = KA.frequencyText(r.total, 1 - r.total, '成功', '失败');
    if (freq) lines.push(freq);
    lines.push('放在综合页时，暴击按每条世界线判定（换出牌时重新判定），发牌和分星只在洗牌时重来');
    $('critNote').innerHTML = lines.map((s) => '<div>' + s + '</div>').join('');
    $('critStepsBody').innerHTML = stepsHtml(d, b.spec, r);
  }

  function render() {
    const d = store.active().data;
    renderControls(d);
    renderOwners(d);
    update();
  }

  // ---------- 事件 ----------

  let pending = null;
  function schedule() {
    clearTimeout(pending);
    pending = setTimeout(() => { pending = null; update(); }, 80);
  }

  function walk(data, path) {
    const keys = path.split('.'), last = keys.pop();
    let o = data;
    keys.forEach((k) => { o = o[k]; });
    return { o, k: last };
  }

  function changed(selector, e) {
    store.changed();
    render();
    if (selector && e && e.detail === 0) {
      const el = document.querySelector(selector);
      if (el) el.focus();
    }
  }

  const view = $('viewCrit');

  view.addEventListener('input', (e) => {
    const el = e.target;
    if (el.id === 'critStars') store.active().data.stars = el.value;
    else if (el.dataset.path) { const w = walk(store.active().data, el.dataset.path); w.o[w.k] = el.value; }
    else return;
    store.changed();
    schedule();
  });

  view.addEventListener('keydown', (e) => {               // Enter：跳到下一格
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    const list = Array.from(view.querySelectorAll('input[type="text"]')), next = list[list.indexOf(e.target) + 1];
    if (next && !next.closest('.groupbar')) next.focus(); else e.target.blur();
  });

  view.addEventListener('change', (e) => {
    const el = e.target, d = store.active().data;
    if (el.dataset.act === 'class' && el.value) {
      d.owners[Number(el.dataset.owner)].weight = el.value;
      changed();
    } else if (el.id === 'critCopy' && el.value) {
      copyFromDeal(d, el.value);
      changed();
    }
  });

  /** 从发牌组复制：场上人数、各从者的配卡和纹章、那一回合要发到的牌（复制过来的牌先标成「必须」暴击） */
  function copyFromDeal(d, value) {
    const [id, k, t] = value.split('|'), g = window.DealApp.store.get(id);
    if (!g) return;
    const dd = g.data, alt = dd.alts[Number(k)];
    d.servants = dd.servants;
    dd.owners.forEach((src, o) => {
      const own = d.owners[o];
      own.deck = src.deck;
      own.marked = src.deck ? src.marked.slice() : [false, false, false, false, false];
      own.picks = CARDS.map((i) => !!(src.deck && alt.picks[o][i] === Number(t) + 1));
      own.roles = own.picks.map((on) => (on ? 1 : 0));
      if (!src.deck) own.colors = { B: '', A: '', Q: '' };
    });
  }

  view.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !view.contains(b) || b.closest('.groupbar')) return;
    const d = store.active().data;
    if (b.closest('#critServants')) { d.servants = Number(b.dataset.value); changed(); return; }
    if (b.closest('#critChain')) { d.chain = b.dataset.value === 'true'; changed('#critChain [data-value="' + b.dataset.value + '"]', e); return; }
    if (b.id === 'critClear') {
      d.owners.forEach((own) => { own.marked = [false, false, false, false, false]; own.picks = [false, false, false, false, false]; own.roles = [0, 0, 0, 0, 0]; });
      changed();
      return;
    }
    const act = b.dataset.act, o = Number(b.dataset.owner), own = d.owners[o], i = Number(b.dataset.card);
    const sel = (extra) => '#viewCrit [data-act="' + act + '"][data-owner="' + o + '"]' + (extra || '');
    if (act === 'k') {
      d.k = Math.max(1, Math.min(MAX_PLAY, d.k + Number(b.dataset.delta)));
      changed('#critK [data-delta="' + b.dataset.delta + '"]', e);
    } else if (act === 'open') {
      opening.add(o);
      render();
    } else if (act === 'nodeck') {
      d.owners[o] = Object.assign(blankOwner(''), { weight: own.weight, gather: own.gather });
      opening.delete(o);
      changed();
    } else if (act === 'deck') {
      if (b.dataset.deck === own.deck) return;
      d.owners[o] = Object.assign(blankOwner(b.dataset.deck), { weight: own.weight, gather: own.gather, colors: own.colors });   // 换配卡后牌的位置变了，清空纹章和选牌
      opening.delete(o);
      changed(sel('[data-deck="' + b.dataset.deck + '"]'), e);
    } else if (act === 'mark') {
      own.marked[i] = !own.marked[i];
      changed(sel('[data-card="' + i + '"]'), e);
    } else if (act === 'pick') {
      own.picks[i] = !own.picks[i];
      own.roles[i] = own.picks[i] ? 1 : 0;               // 新选的牌先标成「必须」暴击
      changed(sel('[data-card="' + i + '"]'), e);
    } else if (act === 'role') {
      own.roles[i] = own.roles[i] === 1 ? 2 : own.roles[i] === 2 ? 0 : 1;   // 必须 → 任选 → 不需要 → 必须
      changed(sel('[data-card="' + i + '"]'), e);
    }
  });

  store.onChange((reason) => {
    if (reason === 'data' || reason === 'rename') return;
    opening.clear();
    render();
  });
  if (window.DealApp) window.DealApp.store.onChange(() => { if (!view.hidden) $('critCopy').innerHTML = copyOptions(); });
  document.addEventListener('tabshow', (e) => { if (e.detail === 'crit') $('critCopy').innerHTML = copyOptions(); });
  new G.GroupBar($('critGroups'), store, { summary, onUsed: (id) => (window.ComboApp && window.ComboApp.usage ? window.ComboApp.usage('crit', id) : 0) });

  window.CritApp = { store, build, evaluate, summary, cleanData };

  render();
})();
