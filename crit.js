/*
 * 暴击概率计算核心（不依赖浏览器：网页、Node 测试都能直接使用）。
 * 结果由 tests/test_web_crit.py 与独立编写的 Python 版（逐张手牌、逐种随机加成、递归分星）对照验证。
 *
 * 分星机制（Mooncell「游戏数据基础」、kamigame「スター」）：
 *     每张卡的权重 = 从者集星权重 × (1 + 集中度 buff + 这张卡颜色的集中度 buff) + 随机加成；
 *     随机加成：每回合把 50、20、20、0、0 随机分给发到的 5 张卡（30 种分法，可能性相同）。
 *     暴击星一颗一颗分：每颗落到某张卡的概率 = 这张卡的权重 / 还没满的卡的权重之和；一张卡最多 10 颗，满了就排除。
 *     暴击率 = 星数 × 10%，绿卡打头或 Mighty Chain 时再 +20%，最多 100%。
 *
 * 要暴击的牌（每回合最多打 3 张）：每张选中的牌是「不需要暴击 / 必须暴击 / 任选」之一，
 *     成功 = 必须暴击的牌都暴击，并且任选的牌里至少 k 张暴击。
 *     同一从者同色（同一种）的牌发到的比要的多时，星多的当「必须」，其次当「任选」（这样分成功率最高）。
 *
 * 分星的动态规划：状态 = 5 张卡各有几颗星（每张 0 ~ 10，按 11 进制编号，最多 11⁵ 种），
 *     从 0 颗开始一颗一颗往下推，直到分完 N 颗。权重相同、加成相同的卡可以互换，随机加成的分法按这个合并。
 */
(function (root) {
  'use strict';

  var CAP = 10;                                          // 一张卡最多 10 颗星
  var MAX_STARS = 5 * CAP;                               // 5 张卡都满 = 50 颗
  var BONUS = [50, 20, 20, 0, 0];                        // 随机加成
  var CHAIN_STARS = 2;                                   // 绿卡打头 / Mighty Chain：+20% = 相当于多 2 颗星
  var HAND = 5;
  var POW = [1, 11, 121, 1331, 14641], NCODE = 161051;   // 11 进制编号

  /** 职阶的集星权重（Mooncell「游戏数据基础」；具体从者按幸运会差一点，以从者页面为准） */
  var CLASSES = [
    ['Saber', 100], ['Archer', 150], ['Lancer', 90], ['Rider', 200], ['Caster', 50], ['Assassin', 100], ['Berserker', 10],
    ['Ruler', 100], ['Avenger', 30], ['Alterego', 100], ['MoonCancer', 50], ['Foreigner', 150], ['Pretender', 100],
    ['Shielder', 100], ['Beast', 150],
  ].map(function (x) { return { name: x[0], weight: x[1] }; });

  // ---------- 分星 ----------

  var tables = null;
  /** 每个编号的 5 位数字、按星数之和分组的编号（只算一次） */
  function getTables() {
    if (tables) return tables;
    var dig = new Int8Array(NCODE * HAND), lists = [];
    for (var s = 0; s <= MAX_STARS; s++) lists.push([]);
    for (var code = 0; code < NCODE; code++) {
      var x = code, tot = 0;
      for (var i = 0; i < HAND; i++) { var d = x % 11; x = (x - d) / 11; dig[code * HAND + i] = d; tot += d; }
      lists[tot].push(code);
    }
    tables = { dig: dig, bySum: lists.map(function (a) { return Int32Array.from(a); }) };
    return tables;
  }

  /**
   * 5 张卡的权重 W（已加上随机加成）、N 颗星：分完后每种结果的概率。
   * 返回 { codes: Int32Array, probs: Float64Array }（只含概率不为 0 的结果；编号见上）
   */
  function allocate(W, N) {
    var T = getTables(), dig = T.dig, mass = new Float64Array(NCODE);
    mass[0] = 1;
    for (var n = 0; n < N; n++) {
      var list = T.bySum[n];
      for (var j = 0; j < list.length; j++) {
        var code = list[j], m = mass[code];
        if (!m) continue;
        var base = code * HAND, tot = 0, free = 0;
        for (var i = 0; i < HAND; i++) if (dig[base + i] < CAP) { tot += W[i]; free++; }
        for (i = 0; i < HAND; i++) {
          if (dig[base + i] >= CAP) continue;
          var share = tot > 0 ? W[i] / tot : 1 / free;   // 还没满的卡权重都是 0 时平均分（实际不会出现：随机加成至少有 50）
          if (share > 0) mass[code + POW[i]] += m * share;
        }
      }
    }
    var last = T.bySum[N], codes = [], probs = [];
    for (j = 0; j < last.length; j++) if (mass[last[j]] > 0) { codes.push(last[j]); probs.push(mass[last[j]]); }
    return { codes: Int32Array.from(codes), probs: Float64Array.from(probs) };
  }

  /** 随机加成的 30 种分法（第 i 张卡加多少）：先定 50 给谁，再从剩下 4 张里选 2 张加 20 */
  var ARRANGE = (function () {
    var out = [];
    for (var a = 0; a < HAND; a++) {
      var rest = [0, 1, 2, 3, 4].filter(function (i) { return i !== a; });
      for (var x = 0; x < 4; x++) {
        for (var y = x + 1; y < 4; y++) {
          var b = [0, 0, 0, 0, 0];
          b[a] = 50; b[rest[x]] = 20; b[rest[y]] = 20;
          out.push(b);
        }
      }
    }
    return out;
  })();

  /** 至少 k 个成功的概率（各自成功率 ps，独立） */
  function atLeast(ps, k) {
    if (k <= 0) return 1;
    if (k > ps.length) return 0;
    var f = [1];
    ps.forEach(function (p) {
      var g = new Array(f.length + 1).fill(0);
      for (var j = 0; j < f.length; j++) { g[j] += f[j] * (1 - p); g[j + 1] += f[j] * p; }
      f = g;
    });
    var s = 0;
    for (var j = k; j < f.length; j++) s += f[j];
    return s;
  }

  /** 星数 s 的暴击率 */
  var rateOf = function (s, chain) { return Math.min(CAP, s + (chain ? CHAIN_STARS : 0)) / CAP; };

  /**
   * 一手牌的暴击分布。
   *   cards:  5 张 [{ w: 权重（不含随机加成）, type: 种类编号, cls: 可以互换的卡的标识（权重、种类都相同）}]
   *   N:      暴击星数（超过 50 按 50）
   *   chain:  绿卡打头 / Mighty Chain（+20%）
   *   plays:  几种打法 [{ roles: { 种类编号: { must, any, plain } }, k, chain }]：每种打法要打出的牌（plain = 打出、不需要暴击）；
   *           chain 可以省略（= 上面的 chain），几种打法共用一次分星、绿卡打头不同时分别给
   * 返回 [{ c: [每种打法这条世界线的暴击成功率], p: 概率 }]（c 相同的合并），按 c[0] 从高到低
   * 发到的牌不够某种打法要的张数时，这种打法的 c = 0。
   */
  var allocCache = new Map(), distCache = new Map(), CACHE_MAX = 3000;
  var remember = function (map, key, value) {
    if (map.size >= CACHE_MAX) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  };

  function critDist(cards, N, chain, plays) {
    N = Math.max(0, Math.min(MAX_STARS, Math.floor(N) || 0));
    var dkey = cards.map(function (c) { return c.cls; }).sort().join('|') + '#' + N + (chain ? 'c' : '') + '#' + JSON.stringify(plays);
    var hit = distCache.get(dkey);
    if (hit) return hit;
    var groups = {}, keys = [];
    ARRANGE.forEach(function (b) {                       // 可以互换的卡、加成相同 → 同一种分法
      var key = cards.map(function (c, i) { return c.cls + '@' + b[i]; }).sort().join('|');
      if (!groups[key]) { groups[key] = { b: b, n: 0 }; keys.push(key); }
      groups[key].n++;
    });
    // 只有要打出的那几种牌的星数影响结果：分完星后先只留下它们的星数（R = 这些卡的序号），再算暴击率
    var used = {};
    plays.forEach(function (pl) { for (var t in pl.roles) used[t] = true; });
    var R = [];
    cards.forEach(function (c, i) { if (used[c.type]) R.push(i); });
    var marg = new Float64Array(Math.pow(CAP + 1, R.length)), dig = getTables().dig;
    keys.forEach(function (key) {
      var g = groups[key], W = cards.map(function (c, i) { return c.w + g.b[i]; });
      var order = [0, 1, 2, 3, 4].sort(function (a, b) { return W[b] - W[a] || a - b; });   // 权重从大到小排好再查表，排列不同的手牌共用
      var Ws = order.map(function (i) { return W[i]; }), ak = Ws.join(',') + ':' + N;
      var res = allocCache.get(ak) || remember(allocCache, ak, allocate(Ws, N));
      var pos = R.map(function (i) { return order.indexOf(i); }), share = g.n / ARRANGE.length;
      for (var j = 0; j < res.codes.length; j++) {
        var base = res.codes[j] * HAND, sub = 0;
        for (var r = R.length - 1; r >= 0; r--) sub = sub * (CAP + 1) + dig[base + pos[r]];
        marg[sub] += share * res.probs[j];
      }
    });
    var out = new Map(), list = [], stars = [0, 0, 0, 0, 0];
    for (var sub = 0; sub < marg.length; sub++) {
      if (!marg[sub]) continue;
      for (var r = 0, x = sub; r < R.length; r++) { stars[R[r]] = x % (CAP + 1); x = Math.floor(x / (CAP + 1)); }
      var c = plays.map(function (pl) { return playRate(cards, stars, chain, pl); });
      var ckey = c.map(function (v) { return Math.round(v * 1e12); }).join(',');
      var e = out.get(ckey);
      if (!e) { e = { c: c, p: 0 }; out.set(ckey, e); list.push(e); }
      e.p += marg[sub];
    }
    list.sort(function (a, b) { return b.c[0] - a.c[0]; });
    return remember(distCache, dkey, list);
  }

  /** 分好星后，一种打法这条世界线的暴击成功率（星多的牌当「必须」，其次当「任选」） */
  function playRate(cards, stars, chain, pl) {
    var mustRate = 1, anyRates = [];
    if (pl.chain !== undefined) chain = pl.chain;
    for (var t in pl.roles) {
      var r = pl.roles[t], mine = [];
      for (var i = 0; i < HAND; i++) if (cards[i].type === Number(t)) mine.push(stars[i]);
      if (mine.length < r.must + r.any + r.plain) return 0;
      mine.sort(function (a, b) { return b - a; });
      for (i = 0; i < r.must; i++) mustRate *= rateOf(mine[i], chain);
      for (i = r.must; i < r.must + r.any; i++) anyRates.push(rateOf(mine[i], chain));
    }
    return mustRate * atLeast(anyRates, pl.k);
  }

  /** critDist 的期望（每种打法） */
  function expected(dist) {
    var n = dist.length ? dist[0].c.length : 0, e = new Array(n).fill(0);
    dist.forEach(function (x) { for (var i = 0; i < n; i++) e[i] += x.p * x.c[i]; });
    return e;
  }

  // ---------- 暴击页：一个暴击组 ----------

  var COLORS = ['B', 'A', 'Q'];
  var comb = function (n, k) {
    if (k < 0 || k > n) return 0;
    var r = 1;
    for (var i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return Math.round(r);
  };

  /**
   * 牌的种类：有配卡的从者按颜色分（开了纹章的牌各自一类，和 deal.js 的 cardTypes 相同）；没指定配卡的从者 5 张算一类（颜色 'X'）。
   * owners[o] = null（不在场）或 { cards: [{ color, marked }] | null, weight, gather, colors: { B, A, Q } }
   * 返回 [{ owner, color, marked, size, members, w }]，w = 这种牌的权重（不含随机加成）
   */
  function typesOf(owners, cardTypes) {
    var out = [];
    owners.forEach(function (o, idx) {
      if (!o) return;
      var list = o.cards ? cardTypes(o.cards) : [{ color: 'X', marked: false, size: HAND, members: [0, 1, 2, 3, 4] }];
      list.forEach(function (t) {
        var buff = (o.gather || 0) + (t.color === 'X' ? 0 : (o.colors && o.colors[t.color]) || 0);
        out.push({ owner: idx, color: t.color, marked: t.marked, size: t.size, members: t.members,
          w: Math.max(0, (o.weight || 0) * (1 + buff / 100)) });
      });
    });
    return out;
  }

  /** 每种牌要打出几张、其中必须暴击 / 任选几张（picks[o][i] = 选中，roles[o][i] = 0 不需要 / 1 必须 / 2 任选） */
  function rolesOf(owners, types) {
    var roles = {};
    types.forEach(function (t, j) {
      var o = owners[t.owner], r = { must: 0, any: 0, plain: 0 };
      t.members.forEach(function (i) {
        if (!o.cards || !o.picks || !o.picks[i]) return;
        var role = o.roles ? o.roles[i] : 0;
        if (role === 1) r.must++; else if (role === 2) r.any++; else r.plain++;
      });
      if (r.must + r.any + r.plain) roles[j] = r;
    });
    return roles;
  }

  /**
   * 一手牌（每种牌各几张 y）对应的 5 张卡：权重、种类、可以互换的标识（没选中的牌只看权重）
   */
  function handCards(types, y, roles) {
    var cards = [];
    types.forEach(function (t, j) {
      for (var c = 0; c < y[j]; c++) cards.push({ w: t.w, type: j, cls: (roles[j] ? 't' + j : 'w') + ':' + t.w });
    });
    return cards;
  }

  /** 发 5 张的全部组合（每种牌各几张），合计 5 张 */
  function hands(sizes) {
    var out = [];
    (function walk(j, y, used) {
      if (j === sizes.length) { if (used === HAND) out.push(y.slice()); return; }
      for (var v = 0; v <= sizes[j] && used + v <= HAND; v++) { y.push(v); walk(j + 1, y, used + v); y.pop(); }
    })(0, [], 0);
    return out;
  }

  /**
   * 暴击页：一回合（新洗的牌库发 5 张）发到选中的牌、并且暴击成功的概率。
   *   opts: { servants: 3 | 2, stars, chain, k, owners: [见 typesOf，另加 picks、roles] × servants, cardTypes: deal.js 的 cardTypes }
   * 返回 { dealt: 发到选中的牌的概率, crit: 发到后暴击成功的概率, total: 两者相乘, types, roles, hands: [{ y, ways, c }], deck: 牌库张数 }
   */
  function compute(opts) {
    var owners = opts.owners.slice(0, opts.servants), types = typesOf(owners, opts.cardTypes), roles = rolesOf(owners, types);
    var anys = 0;
    for (var t in roles) anys += roles[t].any;
    var deck = HAND * opts.servants, all = comb(deck, HAND), play = { roles: roles, k: Math.min(opts.k || 0, anys) };   // 任选的牌比 k 少时按全部
    var dealtWays = 0, sum = 0, list = [];
    hands(types.map(function (t) { return t.size; })).forEach(function (y) {
      var ways = 1;
      y.forEach(function (v, j) { ways *= comb(types[j].size, v); });
      for (var j in roles) { var r = roles[j]; if (y[j] < r.must + r.any + r.plain) return; }
      var c = expected(critDist(handCards(types, y, roles), opts.stars, opts.chain, [play]))[0];
      dealtWays += ways;
      sum += ways * c;
      list.push({ y: y, ways: ways, c: c });
    });
    list.sort(function (a, b) { return b.ways * b.c - a.ways * a.c; });
    return { dealt: dealtWays / all, crit: dealtWays ? sum / dealtWays : 0, total: sum / all, dealtWays: dealtWays, all: all,
      types: types, roles: roles, hands: list, deck: deck };
  }

  var api = {
    CAP: CAP, MAX_STARS: MAX_STARS, BONUS: BONUS, CLASSES: CLASSES, COLORS: COLORS,
    allocate: allocate, critDist: critDist, expected: expected, atLeast: atLeast, rateOf: rateOf,
    typesOf: typesOf, rolesOf: rolesOf, handCards: handCards, hands: hands, compute: compute,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Crit = api;
})(typeof self !== 'undefined' ? self : this);
