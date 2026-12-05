/*
 * 综合击破概率的计算核心（不依赖浏览器，tests/test_web_combo.py 用 Node 对照验证）。规则见《世界线规则.md》。
 *
 * 方案：若干个回合。每个回合按结算顺序分 7 步：发牌 → 暴击（分星）→ 我方 buff → 击破 → 敌方 buff → 送人 → 反击（反击平时不用，手动加上才有）。
 * 发牌组按它的共享范围占连续的 1 ~ 3 个回合，放在第 k 回合表示第 k 回合重新洗牌、这几个回合共享一轮发牌。
 *
 * 世界线：一条世界线 = 从头到尾的一次完整经过（包括在哪里失败、在哪里 SL）。世界线互不重叠，
 * 所以综合概率 = 能走到成功的世界线的概率之和。遍历时有两种分叉：
 *   随机的分叉（判定成功 / 失败、发到哪种牌）：每种结果都走一遍，按概率相加；
 *   玩家自己选的分叉（用哪种方法救、先试哪种打法、用哪组 buff）：每种选法都完整走一遍，取结果最好的（不能相加）。
 * 走到相同状态的分支后面完全一样，所以合并起来只算一次（动态规划），不会漏掉任何一条。
 *
 * 一个回合里（同一手牌）：
 *   我方 buff：buff 一个一个判定，失败时用这个 buff 自己的 SL 次数重抽（只重抽它，前面的保留）；
 *              buff 组全部成功 → 用「击破」格的伤害组；有 buff 失败了 → 用「buff 失败时」格的伤害组（空着 = 失败）。
 *   击破 → 敌方 buff → 送人 → 反击：换出牌 = 一条新的世界线，从击破开始全部重抽（我方 buff 保留）；
 *              换出牌的次数 = 伤害组的 SL 次数（没放伤害组时 = 送人组的 SL 次数，也没放送人组时 = 反击伤害组的 SL 次数）
 *              + 击破阶段的额外 SL（这一回合几种出牌共用；击破、敌方 buff、送人、反击哪一步失败都能用）。
 *              反击（巴泽特这类在敌方行动阶段的攻击）：放一个伤害组，每条世界线判定一次（用它不含 SL 的击破率），
 *              没有阶段专用的额外 SL，失败时只能换出牌或用全局额外 SL（只重抽反击）。
 *              敌方 buff 一个一个判定（每条世界线判定一次，不能单独 SL）；全部成功 → 用「送人」格的送人组，
 *              有失败 → 用「buff 失败时」格的送人组（空着 = 这条世界线失败）。
 *   额外 SL：每个回合的每个阶段可以有专用的次数，整个方案还可以有全局的次数（每条世界线一共只能用这么多次）。
 *              用在哪一步就只重抽那一步和后面的（例如送人失败时用一次，击破的结果保留）。
 *              击破阶段的例外（v1.7）：它就是这一回合多几次换出牌，后面哪一步失败都能用，从击破重来。
 *   洗牌（发牌阶段专用的额外 SL）：只能用这里的次数（全局额外 SL 不能用来洗牌），只在这一轮发牌的第 1 个回合能用。
 *              看到手牌后可以洗；这一回合的我方 buff、击破、敌方 buff、送人、反击失败时也可以洗（这一轮从发牌重来）。
 *              洗牌后我方 buff 的结果保留，换出牌次数和击破阶段的额外 SL 重新算满，其他阶段专用、全局额外 SL 剩多少接着用；
 *              洗出不满足的牌还有次数就接着洗。
 *              洗不洗只看第 1 回合的手牌（deal.js 的 firstTurnHands），见 shuffleRound()：
 *                  S_x = Σ 各种手牌的比例 × max(这手牌接着打（失败时洗牌 = S_{x−1}）, 直接洗牌 S_{x−1})
 *   暴击（v1.8）：暴击组（crit.js）放在发牌之后。分星跟着手牌走：一手牌发下来就分好星，换出牌、各种 SL 都不变，只有洗牌才重新发牌、分星；
 *              暴击按每条世界线判定：一种出牌的单次击破率 × 这种出牌要的牌都暴击的概率（换出牌时一起重新判定）。
 *              有暴击的一轮把发牌按「各回合每种牌各几张」逐一列出（和发牌组的条件一起），每种再按分星的结果逐一计算，按可能性加权，见 critContext()。
 *              这一回合没有发牌组时，按新洗的牌库发 5 张算（近似：实际上同一轮洗牌里前面的回合已经发掉了一些牌）。
 *              洗不洗牌只看手牌，不看分星（分星再差也要先试，失败了才洗）。
 *   一手牌同时满足几种条件（按条件分配）时：同一个伤害组 = 同一种出牌，只试一次；不同伤害组 = 不同出牌，各自一组世界线。
 *              技能只能放一次，所以用不同 buff 组的打法只能选一种（选最好的），用同一组 buff 的打法共用一次 buff 判定。
 *
 * 不用全局额外 SL 时，各回合、各轮洗牌互相独立：
 *     综合 = Π 各回合的成功率 × Π 各发牌组的发牌概率（同一轮洗牌里分了条件时，按「恰好满足哪几种条件」加权，见 mix）
 * 有全局额外 SL 时，前面的回合用掉了，后面就少了，所以从最后一个回合往前一起算（结果不能拆成各回合相乘）。
 *
 * 洗牌：3 人每 3 回合洗一次（2 人每 2 回合）；周期内有从者退场时，下一回合立刻洗牌。
 * 发牌组放的位置如果不是正常的洗牌回合，就要求前一回合有从者退场（页面会标出来，但无法替用户确认）。
 * 发牌组占好几个回合、几种条件又在不同回合有差别时，按条件分配相当于「看到后面的牌再决定按哪种打」，结果略偏高
 * （洗牌时也一样：第 1 回合的打法不同的几种情况当作看得出来）。
 */
(function (root) {
  'use strict';

  var node = typeof module === 'object' && module.exports;
  var Deal = node ? require('./deal.js') : root.Deal;
  var Crit = node ? require('./crit.js') : root.Crit;

  var MAX_TURNS = 20;
  var MAX_EXTRA = 9;                                     // 每个阶段的额外 SL 最多几次
  var MAX_GLOBAL = 9;                                    // 全局额外 SL 最多几次
  var WORK_LIMIT = 6e7;                                  // 世界线计算的工作量上限（动态规划的格子数）
  var TOO_BIG = '额外 SL 和 SL 次数太多，计算量太大：请减少一些额外 SL 或伤害组的 SL 次数';
  var STAGES = ['d', 'b', 'k', 'e', 's'];                // 额外 SL 的阶段：发牌、我方 buff、击破、敌方 buff、送人
  var ENUM_LIMIT = 2e6;                                  // 有暴击的一轮最多逐一列出多少种发牌
  var TOO_MANY = '暴击和发牌组一起算的发牌情况太多：请减少发牌组共享的回合数，或者少开几个纹章';

  /** SL n 次后 = 1 − (1 − p)^(n+1)（与 killprob.js 的 withSL 相同） */
  function withSL(p, sl) {
    if (p <= 0 || p >= 1 || !sl) return p;
    return -Math.expm1((sl + 1) * Math.log1p(-p));
  }

  var clampInt = function (v, hi) { return Number.isInteger(v) && v > 0 ? Math.min(v, hi) : 0; };

  /** 一个回合各阶段的额外 SL 次数 { d, b, k, e, s }（d = 发牌阶段：只用在这一回合开始的发牌组上） */
  function extraOf(x) {
    x = x && typeof x === 'object' ? x : {};
    return { d: clampInt(x.d, MAX_EXTRA), b: clampInt(x.b, MAX_EXTRA), k: clampInt(x.k, MAX_EXTRA), e: clampInt(x.e, MAX_EXTRA), s: clampInt(x.s, MAX_EXTRA) };
  }
  var noExtra = function (x) { return !x.b && !x.k && !x.e && !x.s; };

  // ==================== 一个回合：遍历世界线（动态规划） ====================

  /** 伤害组一次的击破率（不含 SL；没有 single 时 rate 就是一次的） */
  var singleOf = function (kill) { return kill.single === undefined || kill.single === null ? kill.rate : kill.single; };

  /**
   * 一种出牌（从击破到反击）的参数：k 单次击破率，c 换出牌次数，qs 敌方 buff 的单次成功率，
   * s 送人成功率（不含 SL），sf 敌方 buff 失败时的送人成功率（null = 失败），r 反击的单次击破率（ct = 有没有反击），
   * crit 这种出牌的暴击组（null = 没有；critIx 由 specOf 编号，按分星的结果把 k 乘上暴击成功率，见 withCrit）
   */
  function lineOf(play, kill) {
    var k = 1, c = 0;
    if (kill) {
      var plain = kill.single === undefined || kill.single === null;
      k = plain ? kill.rate : kill.single;
      c = plain ? 0 : kill.sl || 0;
    } else if (play.send) c = play.send.sl || 0;
    else if (play.counter) c = play.counter.single === undefined || play.counter.single === null ? 0 : play.counter.sl || 0;
    return {
      k: k, c: c, kill: kill, play: play, r: play.counter ? singleOf(play.counter) : 1, ct: !!play.counter, crit: play.crit || null, critIx: -1,
      qs: play.ebuff && play.ebuff.items ? play.ebuff.items.map(function (x) { return x.single; }) : [],
      s: play.send ? play.send.rate : 1,
      sf: play.ebuff && play.sfail ? play.sfail.rate : null,
    };
  }

  /** 资源（击破、敌方 buff、送人阶段的额外 SL，全局额外 SL）的编号：r = ((xk·E + xe)·S + xs)·Gd + g */
  function makeDims(ex, Gd) {
    var K = ex.k + 1, E = ex.e + 1, S = ex.s + 1, NR = K * E * S * Gd;
    var d = { NR: NR, Gd: Gd, dK: E * S * Gd, dE: S * Gd, dS: Gd, xk: new Int16Array(NR), xe: new Int16Array(NR), xs: new Int16Array(NR), g: new Int16Array(NR) };
    for (var r = 0; r < NR; r++) {
      d.g[r] = r % Gd;
      d.xs[r] = Math.floor(r / Gd) % S;
      d.xe[r] = Math.floor(r / (S * Gd)) % E;
      d.xk[r] = Math.floor(r / (E * S * Gd));
    }
    d.start = ((ex.k * E + ex.e) * S + ex.s) * Gd;        // 这一回合开始时的资源（g = 0）
    return d;
  }

  /**
   * 一种出牌的世界线：从击破开始，还能换 L.c 次出牌、资源 r 时的最好结果。
   * 成功 → W[g]（后面回合的值）；放弃这种出牌 → fail[r]（换下一种出牌）。返回各资源下的值 Float64Array(NR)
   * 位置：0 击破，1 ~ m 第几个敌方 buff，m+1 送人，m+2 敌方 buff 失败时的送人，m+3 反击（没有反击时 = 直接成功）
   */
  function lineDP(L, dims, W, fail, budget) {
    var m = L.qs.length, P = m + 4, SO = m + 1, SF = m + 2, CT = m + 3, NR = dims.NR;
    var cur = new Float64Array(NR * P), prev = null;
    for (var c = 0; c <= L.c; c++) {
      budget.work += NR * P;
      if (budget.work > WORK_LIMIT) throw new Error(TOO_BIG);
      for (var r = 0; r < NR; r++) {
        var g = dims.g[r], base = r * P;
        var low = c > 0 ? Math.max(fail[r], prev[r]) : fail[r];   // 放弃，或者换出牌（从击破重来）
        if (dims.xk[r] > 0) low = Math.max(low, cur[(r - dims.dK) * P]);   // 击破阶段的额外 SL = 多一次换出牌，哪一步失败都能用
        var best = low;                                  // 反击：没有阶段专用的额外 SL，只能换出牌或用全局额外 SL
        if (g > 0) best = Math.max(best, cur[(r - 1) * P + CT]);
        var after = cur[base + CT] = L.r * W[g] + (1 - L.r) * best;
        if (L.sf !== null) {                             // 敌方 buff 失败后的送人
          best = low;
          if (dims.xs[r] > 0) best = Math.max(best, cur[(r - dims.dS) * P + SF]);
          if (g > 0) best = Math.max(best, cur[(r - 1) * P + SF]);
          cur[base + SF] = L.sf * after + (1 - L.sf) * best;
        }
        best = low;                                      // 送人
        if (dims.xs[r] > 0) best = Math.max(best, cur[(r - dims.dS) * P + SO]);
        if (g > 0) best = Math.max(best, cur[(r - 1) * P + SO]);
        cur[base + SO] = L.s * after + (1 - L.s) * best;
        for (var i = m - 1; i >= 0; i--) {               // 敌方 buff
          var pos = 1 + i, next = i === m - 1 ? SO : pos + 1;
          best = low;
          if (dims.xe[r] > 0) best = Math.max(best, cur[(r - dims.dE) * P + pos]);
          if (g > 0) best = Math.max(best, cur[(r - 1) * P + pos]);
          if (L.sf !== null) best = Math.max(best, cur[base + SF]);
          cur[base + pos] = L.qs[i] * cur[base + next] + (1 - L.qs[i]) * best;
        }
        best = low;                                      // 击破
        if (g > 0) best = Math.max(best, cur[(r - 1) * P]);
        cur[base] = L.k * cur[base + (m ? 1 : SO)] + (1 - L.k) * best;
      }
      var now = new Float64Array(NR), same = !!prev;
      for (r = 0; r < NR; r++) {
        now[r] = cur[r * P];
        if (same && now[r] !== prev[r]) same = false;
      }
      prev = now;
      if (same) break;                                   // 再多换几次出牌结果也不变了
    }
    return prev;
  }

  /**
   * 几种出牌依次试（先试哪种由玩家选，取最好的）：返回各资源下的值。
   * base = 这手牌放弃时的值（各资源；洗牌重来），null = 0（一种都没成功 = 失败）；任何时候都可以放弃这手牌
   */
  function linesDP(lines, dims, W, budget, base) {
    var n = lines.length, F = [base || new Float64Array(dims.NR)];
    for (var mask = 1; mask < (1 << n); mask++) {
      var best = null;
      for (var j = 0; j < n; j++) {
        if (!(mask & (1 << j))) continue;
        var v = lineDP(lines[j], dims, W, F[mask ^ (1 << j)], budget);
        if (!best) best = v;
        else for (var r = 0; r < dims.NR; r++) if (v[r] > best[r]) best[r] = v[r];
      }
      if (base) for (r = 0; r < dims.NR; r++) if (base[r] > best[r]) best[r] = base[r];
      F[mask] = best;
    }
    return F[(1 << n) - 1];
  }

  /**
   * 我方 buff 阶段：buff 一个一个判定，失败时先用自己的 SL，再用这个阶段的额外 SL（xb）、全局额外 SL（g），
   * 也可以不救、走「buff 失败时」。succ[i] / fail[i] = buff 组成功 / 失败后接着打的值。返回开始时的值。
   * 下标 i：没有 gOf 时就是 g；有 gOf 时是资源编号 r（gOf[r] = 它的 g，用一次全局额外 SL = r − 1，见 makeDims）
   */
  function buffStage(items, xb0, succ, fail, gOf) {
    var Gd = succ.length, XB = xb0 + 1, top = new Float64Array(XB * Gd);
    for (var x = 0; x < XB; x++) top.set(succ, x * Gd);
    for (var i = items.length - 1; i >= 0; i--) {
      var p = items[i].p, own = items[i].sl || 0, b0 = new Float64Array(XB * Gd), cur = new Float64Array(XB * Gd);
      for (x = 0; x < XB; x++) {
        for (var g = 0; g < Gd; g++) {
          var idx = x * Gd + g, ok = top[idx], best = fail[g];
          if (x > 0) best = Math.max(best, b0[idx - Gd]);
          if (gOf ? gOf[g] > 0 : g > 0) best = Math.max(best, b0[idx - 1]);
          var v = b0[idx] = p * ok + (1 - p) * best;
          for (var s = 0; s < own; s++) {                 // 自己的 SL：只重抽这个 buff
            var nv = p * ok + (1 - p) * Math.max(fail[g], v);
            if (nv === v) break;
            v = nv;
          }
          cur[idx] = v;
        }
      }
      top = cur;
    }
    return top.slice(xb0 * Gd, xb0 * Gd + Gd);
  }

  /** 一个回合：W = 这一回合成功后（各 g）的值，返回这一回合开始时各 g 的值 */
  function runTurn(spec, W, budget) {
    var Gd = W.length, out = new Float64Array(Gd);
    if (!spec.clusters.length) return out;               // 其他格没放伤害组 = 失败
    var dims = makeDims(spec.extra, Gd);
    spec.clusters.forEach(function (cl) {
      var succ = linesDP(cl.lines, dims, W, budget), v = succ.slice(dims.start, dims.start + Gd);
      if (cl.buff) {
        var fail = cl.failLines.length ? linesDP(cl.failLines, dims, W, budget).slice(dims.start, dims.start + Gd) : new Float64Array(Gd);
        v = buffStage(cl.buffItems, spec.extra.b, v, fail);
      }
      for (var g = 0; g < Gd; g++) if (v[g] > out[g]) out[g] = v[g];
    });
    return out;
  }

  /** 分好星后的一个回合：每种出牌的单次击破率乘上它要的牌都暴击的概率 c[critIx]（暴击和击破一起判定，换出牌时一起重抽） */
  function withCrit(spec, c) {
    var mul = function (L) { return L.critIx >= 0 ? Object.assign({}, L, { k: L.k * c[L.critIx] }) : L; };
    return { turn: spec.turn, which: spec.which, extra: spec.extra, crits: spec.crits, clusters: spec.clusters.map(function (cl) {
      return { buff: cl.buff, buffItems: cl.buffItems, lines: cl.lines.map(mul), failLines: cl.failLines.map(mul) };
    }) };
  }

  /**
   * 没有额外 SL 时的算式（计算过程用；和上面的动态规划结果相同）：
   *   一条世界线 A = 击破 × (敌方 buff × 送人 + (1 − 敌方 buff) × 失败时的送人) × 反击，换出牌 c 次 → 1 − (1 − A)^(c+1)
   *   几种出牌 → 1 − Π(1 − 各出牌)；有我方 buff：buff × 成功时 + (1 − buff) × 失败时；几组 buff 选最好的
   */
  function closedForm(spec) {
    var lineRate = function (L) {
      var q = L.qs.reduce(function (a, x) { return a * x; }, 1);
      var A = L.k * (q * L.s + (1 - q) * (L.sf === null ? 0 : L.sf)) * L.r;
      var onlyKill = L.kill && !L.qs.length && L.s === 1 && !L.ct;   // 只有伤害组：直接用击破页算好的 SL 后的击破率
      return { line: L, q: q, A: A, rate: onlyKill ? L.kill.rate : withSL(A, L.c) };
    };
    var any = function (list) { return 1 - list.reduce(function (a, x) { return a * (1 - x.rate); }, 1); };
    var clusters = spec.clusters.map(function (cl) {
      var plays = cl.lines.map(lineRate), x = { buff: cl.buff, plays: plays, succ: any(plays) };
      if (!cl.buff) x.rate = x.succ;
      else {
        x.items = cl.buffItems;
        x.pb = cl.buffItems.reduce(function (a, it) { return a * withSL(it.p, it.sl); }, 1);
        x.failPlays = cl.failLines.map(lineRate);
        x.fail = any(x.failPlays);
        x.rate = x.pb * x.succ + (1 - x.pb) * x.fail;
      }
      return x;
    });
    var best = -1;
    clusters.forEach(function (x, i) { if (best < 0 || x.rate > clusters[best].rate) best = i; });
    return { clusters: clusters, best: best, rate: best < 0 ? 0 : clusters[best].rate };
  }

  /**
   * 有额外 SL（或者有的步骤不救更好）时的定量过程：把这一回合从头一步一步重新推一遍（只用来显示），
   * 每个状态写成「成功率 × 下一步 + (1 − 成功率) × max{各种救法}」。和上面的动态规划结果一致时才显示。
   * 返回 { rows: [{ id, kind: 'line' | 'buff', … }], start: 起点的编号, rate } 或 null（状态太多、不一致）
   */
  var TRACE_STATES = 3000, TRACE_ROWS = 80;
  function traceTurn(spec) {
    var ex = spec.extra, count = 0;
    var tooMany = function () { if (++count > TRACE_STATES) throw new Error('trace'); };

    /** 一组出牌依次试：F(mask, 资源) = 先试哪种由玩家选；V(第 j 种, 位置, 资源) = 这种出牌走到这一步时的成功率 */
    function solver(lines, tag) {
      var memoF = {}, memoV = {};
      function F(mask, xk, xe, xs) {
        var key = mask + ',' + xk + ',' + xe + ',' + xs;
        if (memoF[key]) return memoF[key];
        var best = null;
        for (var j = 0; j < lines.length; j++) {
          if (!(mask & (1 << j))) continue;
          var row = V(j, mask, 0, lines[j].c, xk, xe, xs);
          if (!best || row.v > best.v + 1e-15) best = row;
        }
        return (memoF[key] = best);
      }
      /** 走到某一步（null = 成功）；必定成功的步骤（例如没放送人组时的送人）不单独列出，直接走到下一步 */
      function V(j, mask, pos, c, xk, xe, xs) {
        var L = lines[j], m = L.qs.length, SO = m + 1, SF = m + 2, CT = m + 3;
        var p = pos === 0 ? L.k : pos <= m ? L.qs[pos - 1] : pos === SO ? L.s : pos === SF ? L.sf : L.r;
        var next = pos === 0 ? (m ? 1 : SO) : pos < m ? pos + 1 : pos === m ? SO : pos === CT || !L.ct ? null : CT;
        if (pos > 0 && p >= 1) return next === null ? null : V(j, mask, next, c, xk, xe, xs);
        var key = [j, mask, pos, c, xk, xe, xs].join(',');
        if (memoV[key]) return memoV[key];
        tooMany();
        var row = { kind: 'line', tag: tag, line: L, many: lines.length > 1, pos: pos, m: m, c: c, xk: xk, xe: xe, xs: xs, p: p };
        memoV[key] = row;
        row.next = next === null ? null : V(j, mask, next, c, xk, xe, xs);
        var pass = row.next ? row.next.v : 1;
        row.opts = [];
        if (p < 1) {
          var rest = mask & ~(1 << j);
          row.opts.push(rest ? { label: '不救，换下一种出牌', row: F(rest, xk, xe, xs) } : { label: '不救', v: 0 });
          if (c > 0) row.opts.push({ label: '换出牌', row: V(j, mask, 0, c - 1, xk, xe, xs) });
          if (xk > 0) row.opts.push({ label: '用击破阶段的额外 SL 换出牌', row: V(j, mask, 0, c, xk - 1, xe, xs) });
          if (pos >= 1 && pos <= m && xe > 0) row.opts.push({ label: '用敌方 buff 阶段的额外 SL', row: V(j, mask, pos, c, xk, xe - 1, xs) });
          if (pos >= 1 && pos <= m && L.sf !== null) row.opts.push({ label: '改用「没成功时用」的送人', row: V(j, mask, SF, c, xk, xe, xs), done: true });
          if ((pos === SO || pos === SF) && xs > 0) row.opts.push({ label: '用送人阶段的额外 SL', row: V(j, mask, pos, c, xk, xe, xs - 1) });
          row.opts.forEach(function (o) { if (o.row) o.v = o.row.v; else if (o.done) o.v = 1; });   // done：后面的步骤都必定成功
          row.pick = 0;
          row.opts.forEach(function (o, i) { if (o.v > row.opts[row.pick].v + 1e-15) row.pick = i; });
        }
        row.v = p >= 1 ? pass : p * pass + (1 - p) * row.opts[row.pick].v;
        return row;
      }
      return function () { return lines.length ? F((1 << lines.length) - 1, ex.k, ex.e, ex.s) : null; };
    }

    try {
      var best = null;
      spec.clusters.forEach(function (cl) {
        var succ = solver(cl.lines, 'ok')(), top = succ;
        if (cl.buff) {
          var fail = solver(cl.failLines, 'fail')();
          var items = cl.buffItems, memo = {};
          var B = function (i, own, xb) {
            var key = i + ',' + own + ',' + xb;
            if (memo[key]) return memo[key];
            tooMany();
            var row = { kind: 'buff', buff: cl.buff, i: i, n: items.length, own: own, ownMax: items[i].sl || 0, xb: xb, p: items[i].p };
            memo[key] = row;
            row.next = i + 1 < items.length ? B(i + 1, items[i + 1].sl || 0, xb) : succ;
            row.opts = [fail ? { label: '不救，改用「没成功时用」的伤害组', row: fail } : { label: '不救（没放「没成功时用」的伤害组 = 失败）', v: 0 }];
            if (own > 0) row.opts.push({ label: '用这个 buff 自己的 SL', row: B(i, own - 1, xb) });
            if (xb > 0) row.opts.push({ label: '用我方 buff 阶段的额外 SL', row: B(i, own, xb - 1) });
            row.opts.forEach(function (o) { if (o.row) o.v = o.row.v; });
            row.pick = 0;
            row.opts.forEach(function (o, k) { if (o.v > row.opts[row.pick].v + 1e-15) row.pick = k; });
            var pass = row.next ? row.next.v : 1;
            row.v = row.p >= 1 ? pass : row.p * pass + (1 - row.p) * row.opts[row.pick].v;
            return row;
          };
          top = items.length ? B(0, items[0].sl || 0, ex.b) : succ;
        }
        if (top && (!best || top.v > best.v)) best = top;
      });
      if (!best) return null;
      // 从起点开始，按出现的顺序编号；每个状态只列一次
      var rows = [], queue = [best];
      best.id = 1;
      rows.push(best);
      while (queue.length) {
        var r = queue.shift();
        [r.next].concat((r.opts || []).map(function (o) { return o.row; })).forEach(function (x) {
          if (x && !x.id) { x.id = rows.length + 1; rows.push(x); queue.push(x); }
        });
      }
      return { start: best, rows: rows.slice(0, TRACE_ROWS), more: Math.max(0, rows.length - TRACE_ROWS), rate: best.v };
    } catch (e) {
      if (e.message === 'trace') return null;
      throw e;
    }
  }

  // ==================== 整个方案 ====================

  /**
   * plan:  { turns, kill: [伤害组 id | null] × turns, deal: [{ at: 从第几回合开始（0 起）, id }],
   *          以下都可以省略：
   *          send: [送人组 id] × turns, buff: [我方 buff 组 id] × turns, ebuff: [敌方 buff 组 id] × turns,
   *          kfail: [我方 buff 失败时的伤害组 id] × turns, sfail: [敌方 buff 失败时的送人组 id] × turns,
   *          counter: [反击的伤害组 id | ''（加了反击、还没放组）| null（没加反击）] × turns,
   *          extra: [{ b, k, e, s }（各阶段的额外 SL）| null] × turns, global: 全局额外 SL, crit: [暴击组 id] × turns,
   *          split: [null | { alts: [伤害组 id | null] × 条件数, other: 伤害组 id | null,
   *                           sends / buffs / ebuffs / kfails / sfails / counters / crits: [组 id | null] × 条件数,
   *                           sendOther / buffOther / ebuffOther / kfailOther / sfailOther / counterOther / critOther: 组 id | null }] × turns }
   *          分条件时，送人、我方 buff、敌方 buff、失败时的送人、反击、暴击空着 = 跟随回合；伤害组、失败时的伤害组不跟随。
   * kill(id) → { name, rate: SL 后的击破率 | null（没输入完整）, single: 不含 SL 的击破率, sl: SL 次数 }（single、sl 可省略）
   * send(id) → { name, rate: 不含 SL 的送人成功率 | null, sl: SL 次数, pending: 还在计算 }
   * buff(id) → { name, rate: 我方阶段的成功率 | null（没输入完整）, items: [{ single, sl }] }
   * deal(id) → { name, rate: 发牌概率 | null（条件有误）, span: 占几个回合, servants: 场上人数,
   *              alts: 条件数, exact: 恰好满足各条件集合的组合数（deal.js 的 exactCounts）, list: 各条件的 deal.js compute() 参数（有暴击时用） }
   * crit(id) → { name, rate: 暴击页的结果 | null（没输入完整）, spec: 暴击页的输入（crit-app.js 的 build）| null }
   * 返回 {
   *   turns, value: 综合击破率 | null, problems: [说明], notes: [不影响计算的提示], global: 全局额外 SL,
   *   base: 不用全局额外 SL 时的综合击破率（global = 0 时就是 value）,
   *   placements: [{ at, end, id, name, rate, span, servants, shown: 实际显示占几格, reshuffle: 'first' | 'natural' | 'forced', conflict: null | 文字 }],
   *   cover: 每回合被哪个发牌组占用（placements 的序号，-1 = 没有）,
   *   kills / sends / buffs / ebuffs / kfails / sfails / counters / crits: 每回合的组 { id, name, rate, … } | null, extras: 每回合 { b, k, e, s },
   *   splits: 每回合实际生效的分条件（各格的组，同上）| null（不在发牌组里的回合不生效）,
   *   blocks: 公式按洗牌分组 [{ from, to, placement: 序号 | -1, factors }],
   *   factors: 全部不是 100% 的因子（按回合顺序，不含全局额外 SL）：
   *     { kind: 'turn', turn, name, rate, detail } 一个回合（detail 见 turnDetail）/ { kind: 'deal', turn, to, name, rate } 发牌 /
   *     { kind: 'mix', turn, to, name, rate, total, regions: [{ set, count, value, turns: [{ turn, split, rate, detail }] } | { other: true, … }] } 分了条件的一轮,
   *     { kind: 'crit', turn, to, name, rate, crits: 暴击组名称, deal: 发牌概率 | null, classes: 分成几种发牌情况, mixed } 有暴击的一轮（含发牌）,
   *   weakest: 最小的因子
   * }
   */
  function evaluate(plan, kill, deal, send, buff, crit) {
    var n = plan.turns, problems = [], notes = [];
    var G = clampInt(plan.global, MAX_GLOBAL);
    var field = function (name, t) { var a = plan[name]; return Array.isArray(a) && typeof a[t] === 'string' ? a[t] : null; };

    var killInfo = function (id, where) {
      if (!id) return null;
      var k = kill(id);
      if (k.rate === null) problems.push(where + '的「' + k.name + '」还没输入完整');
      return { id: id, name: k.name, rate: k.rate, single: k.single, sl: k.sl };
    };
    var sendInfo = function (id, where) {
      if (!id || !send) return null;
      var x = send(id);
      if (x.rate === null) problems.push(where + '的送人组「' + x.name + '」' + (x.pending ? '还在计算' : '还没输入完整'));
      return { id: id, name: x.name, rate: x.rate, sl: x.sl || 0, pending: !!x.pending };
    };
    var buffInfo = function (id, where) {
      if (!id || !buff) return null;
      var x = buff(id);
      if (x.rate === null) problems.push(where + '的 buff 组「' + x.name + '」还没输入完整');
      return { id: id, name: x.name, rate: x.rate, enemy: x.enemy, items: x.items || null };
    };
    var critInfo = function (id, where) {
      if (!id || !crit) return null;
      var x = crit(id);
      if (x.rate === null) problems.push(where + '的暴击组「' + x.name + '」还没输入完整');
      return { id: id, name: x.name, rate: x.rate, spec: x.rate === null ? null : x.spec };
    };

    var T = function (t) { return 'T' + (t + 1) + ' '; };
    var kills = [], sends = [], buffs = [], ebuffs = [], kfails = [], sfails = [], extras = [], counters = [], crits = [];
    for (var t = 0; t < n; t++) {
      crits.push(critInfo(field('crit', t), T(t)));
      kills.push(killInfo(field('kill', t), 'T' + (t + 1) + ' '));
      counters.push(killInfo(field('counter', t), T(t) + '反击'));
      sends.push(sendInfo(field('send', t), T(t)));
      buffs.push(buffInfo(field('buff', t), T(t) + '我方 buff '));
      ebuffs.push(buffInfo(field('ebuff', t), T(t) + '敌方 buff '));
      extras.push(extraOf(Array.isArray(plan.extra) ? plan.extra[t] : null));
    }

    var placements = plan.deal.map(function (p) {
      var d = deal(p.id);
      return { at: p.at, id: p.id, name: d.name, rate: d.rate, span: d.span, servants: d.servants, end: p.at + d.span - 1, conflict: null,
        alts: d.alts || 1, exact: d.exact || null, hands: d.hands || null, list: d.list || null, sl: p.at < n ? extras[p.at].d : 0 };
    }).sort(function (a, b) { return a.at - b.at; });

    var cycleStart = 0, cycleLen = placements.length ? placements[0].servants : 3;
    var cover = [];
    for (t = 0; t < n; t++) cover.push(-1);
    placements.forEach(function (p, i) {
      if (p.at === 0) p.reshuffle = 'first';
      else p.reshuffle = (p.at - cycleStart) % cycleLen === 0 ? 'natural' : 'forced';
      cycleStart = p.at;
      cycleLen = p.servants;
      var next = placements[i + 1];
      p.shown = Math.min(p.span, n - p.at, next ? next.at - p.at : Infinity);
      if (p.rate === null) p.conflict = '「' + p.name + '」的条件有误';
      else if (p.end >= n) p.conflict = '「' + p.name + '」占 ' + p.span + ' 个回合，超出了最后一回合';
      else if (next && p.end >= next.at) p.conflict = '「' + p.name + '」占 ' + p.span + ' 个回合，和 T' + (next.at + 1) + ' 的发牌组重叠';
      if (p.conflict) problems.push(p.conflict);
      for (var u = p.at; u < p.at + p.shown; u++) cover[u] = i;
    });

    // 失败时的格子：只有放了（或跟随到）buff 组时才用到
    for (t = 0; t < n; t++) {
      kfails.push(buffs[t] ? killInfo(field('kfail', t), T(t) + 'buff 失败时') : null);
      sfails.push(ebuffs[t] ? sendInfo(field('sfail', t), T(t) + 'buff 失败时') : null);
    }

    // 分条件的回合：只有被发牌组占用时才生效；条件格按发牌组现在的条件数对齐（多出来的不算）
    var splits = [];
    for (t = 0; t < n; t++) {
      var sp = plan.split && plan.split[t], owner = cover[t] >= 0 ? placements[cover[t]] : null;
      if (!sp || !owner) { splits.push(null); continue; }
      var pick = function (arr, a) { return Array.isArray(arr) && typeof arr[a] === 'string' ? arr[a] : null; };
      var cellOf = function (a, label) {                 // 一个条件格（a = 序号 / 'other'）
        var o = a === 'other';
        var get = function (many, one) { return o ? (typeof sp[one] === 'string' ? sp[one] : null) : pick(sp[many], a); };
        var where = T(t) + label;
        var c = {
          kill: killInfo(get('alts', 'other'), where),
          buff: buffInfo(get('buffs', 'buffOther'), where + '我方 buff '),
          ebuff: buffInfo(get('ebuffs', 'ebuffOther'), where + '敌方 buff '),
          send: sendInfo(get('sends', 'sendOther'), where),
          counter: killInfo(get('counters', 'counterOther'), where + '反击'),
          crit: critInfo(get('crits', 'critOther'), where),
        };
        c.kfail = c.buff || buffs[t] ? killInfo(get('kfails', 'kfailOther'), where + ' buff 失败时') : null;
        c.sfail = c.ebuff || ebuffs[t] ? sendInfo(get('sfails', 'sfailOther'), where + ' buff 失败时') : null;
        return c;
      };
      var cells = [];
      for (var a = 0; a < (owner.alts || 1); a++) cells.push(cellOf(a, '条件 ' + (a + 1)));
      splits.push({ cells: cells, other: cellOf('other', '其他情况'),
        alts: cells.map(function (c) { return c.kill; }) });
    }

    var budget = { work: 0 };
    var globalTable = [];                                // [{ from, to, W }]：从这一回合（这一轮洗牌）往后，还剩 g 次全局额外 SL 时的成功率
    var noteOnce = function (s) { if (notes.indexOf(s) < 0) notes.push(s); };

    /** 一种打法：条件格（空着的跟随回合）+ 回合的格子 */
    function playOf(t, cell) {
      var pl = cell
        ? { buff: cell.buff || buffs[t], kill: cell.kill, ebuff: cell.ebuff || ebuffs[t], send: cell.send || sends[t], kfail: cell.kfail,
            sfail: cell.sfail || sfails[t], counter: cell.counter || counters[t], crit: cell.crit || crits[t] }
        : { buff: buffs[t], kill: kills[t], ebuff: ebuffs[t], send: sends[t], kfail: kfails[t], sfail: sfails[t], counter: counters[t], crit: crits[t] };
      if (!pl.buff) pl.kfail = null;
      if (!pl.ebuff) pl.sfail = null;
      return pl;
    }

    /**
     * 一个回合的计算输入：which = undefined（不分条件）/ 满足的条件序号数组 / 'other'。
     * 按 buff 组分成几组（技能只能放一次，只能选一组）；同一组里伤害组相同的打法是同一种出牌，只算第一个
     */
    function specOf(t, which) {
      var plays = [];
      if (which === undefined || !splits[t]) plays.push({ play: playOf(t, null), alts: [] });
      else if (which === 'other') {
        if (splits[t].other.kill) plays.push({ play: playOf(t, splits[t].other), alts: ['other'] });
      } else which.forEach(function (a) { plays.push({ play: playOf(t, splits[t].cells[a]), alts: [a] }); });
      var clusters = [], byBuff = {};
      var sig = function (pl) { return [pl.kfail, pl.ebuff, pl.send, pl.sfail, pl.counter, pl.crit].map(function (x) { return x ? x.id : ''; }).join('|'); };
      plays.forEach(function (x) {
        var pl = x.play, bk = pl.buff ? pl.buff.id : '';
        var cl = byBuff[bk];
        if (!cl) {
          cl = byBuff[bk] = { buff: pl.buff, buffItems: pl.buff && pl.buff.items ? pl.buff.items.map(function (it) { return { p: it.single, sl: it.sl }; }) : [],
            lines: [], failLines: [], seen: {}, seenFail: {} };
          clusters.push(cl);
        }
        var key = pl.kill ? pl.kill.id : '';
        var same = cl.seen[key];
        if (same) {                                      // 同一种出牌：只算第一个
          same.alts = same.alts.concat(x.alts);
          if (sig(same.play) !== sig(pl)) {
            noteOnce(T(t) + '条件 ' + same.alts.map(function (a) { return a === 'other' ? '其他' : a + 1; }).join('、') +
              ' 用同一个伤害组（同一种出牌），但其他格子不同：按条件 ' + (same.alts[0] + 1) + ' 的格子算');
          }
          return;
        }
        var L = lineOf(pl, pl.kill);
        L.alts = x.alts.slice();
        cl.seen[key] = L;
        cl.lines.push(L);
        if (pl.kfail && !cl.seenFail[pl.kfail.id]) {
          var F = lineOf(pl, pl.kfail);
          F.alts = L.alts;
          cl.seenFail[pl.kfail.id] = F;
          cl.failLines.push(F);
        }
      });
      // 用到的暴击组编号（一种出牌按它自己的暴击组乘上暴击成功率）
      var critList = [], critIx = {};
      clusters.forEach(function (cl) {
        cl.lines.concat(cl.failLines).forEach(function (L) {
          if (!L.crit) return;
          if (critIx[L.crit.id] === undefined) { critIx[L.crit.id] = critList.length; critList.push(L.crit); }
          L.critIx = critIx[L.crit.id];
        });
      });
      return { turn: t, which: which, clusters: clusters, extra: extras[t], crits: critList };
    }

    /** 这个回合用到的组有没有还不能计算的 */
    function incomplete(spec) {
      return spec.clusters.some(function (cl) {
        if (cl.buff && cl.buff.rate === null) return true;
        return cl.lines.concat(cl.failLines).some(function (L) {
          var pl = L.play;
          return (L.kill && L.kill.rate === null) || [pl.ebuff, pl.send, pl.sfail, pl.counter, pl.crit].some(function (x) { return x && x.rate === null; });
        });
      });
    }

    /** 一个回合不用全局额外 SL 时的成功率和计算过程（按回合、条件缓存） */
    var cacheTurn = {};
    function turnDetail(t, which) {
      var key = t + ':' + JSON.stringify(which === undefined ? null : which);
      if (cacheTurn[key]) return cacheTurn[key];
      var spec = specOf(t, which), d;
      if (incomplete(spec)) d = { rate: null, spec: spec };
      else {
        var dp = runTurn(spec, new Float64Array([1]), budget)[0];
        var cf = closedForm(spec);
        var exact = noExtra(spec.extra) && Math.abs(cf.rate - dp) <= 1e-12;   // 没有额外 SL 时算式和遍历的结果相同
        d = { rate: exact ? cf.rate : dp, spec: spec, form: cf, extra: !noExtra(spec.extra), optimal: !exact };
        if (!exact) {                                      // 没有一行的公式：列出一步一步的递推
          var tr = traceTurn(spec);
          if (tr && Math.abs(tr.rate - dp) <= 1e-12) d.trace = tr;
        }
      }
      cacheTurn[key] = d;
      return d;
    }

    // ---------- 暴击 ----------

    /** 满足的条件集合 m（二进制）→ specOf 用的 which：0 = 'other' */
    function whichSet(m) {
      if (!m) return 'other';
      var set = [];
      for (var k = 0; (1 << k) <= m; k++) if ((m >> k) & 1) set.push(k);
      return set;
    }

    /** 一个回合用到的暴击组（回合的格子 + 各条件格；条件格空着的跟随回合） */
    function critsAt(u) {
      var out = [], seen = {};
      var add = function (x) { if (x && !seen[x.id]) { seen[x.id] = 1; out.push(x); } };
      add(crits[u]);
      if (splits[u]) {
        splits[u].cells.forEach(function (c) { add(c.crit); });
        add(splits[u].other.crit);
      }
      return out;
    }

    var COMB = [];
    for (var cn = 0; cn <= 15; cn++) { COMB.push([]); for (var ck = 0; ck <= cn; ck++) COMB[cn].push(Deal.comb(cn, ck)); }
    var sameCards = function (a, b) { return JSON.stringify(a || null) === JSON.stringify(b || null); };
    var critName = function (ci) { return '暴击组「' + ci.name + '」'; };

    /**
     * 有暴击的一轮（发牌组 p 占的第 from ~ to 回合；p = null 时只有这一回合，按新洗的牌库发 5 张）：
     * 把这一轮的发牌按「看得出区别的情况」逐一列出：牌按种类分（同一从者同色的牌一类，开了纹章的单独一类；
     * 和发牌条件、要打出的牌都无关、权重又相同的牌合成一类），各回合每种牌各发几张。
     *   一种发法的组合数 = Π_回合 Π_种类 C(还剩几张, 发几张)，全部 = Π_回合 C(牌库还剩几张, 5)
     * 按（满足的条件集合 m、有暴击的回合的手牌、要洗牌时第 1 回合的手牌）合并成几类。
     * 返回 { classes: [{ w: 组合数, m, rows: 各回合每种牌各几张, key0: 第 1 回合的手牌 }], total, … } 或 null（problems 里写明原因）
     */
    function critContext(p, from, to, mixed, shuffle) {
      var S, decks, list = null;
      if (p) {
        if (p.rate === null || p.conflict || !p.list) return null;
        list = p.list;
        S = p.servants;
        decks = list[0].owners.map(function (o) { return o ? o.cards : null; });
      } else {
        S = crits[from].spec.servants;
        decks = crits[from].spec.owners.map(function (o) { return o ? o.cards : null; });
        noteOnce('T' + (from + 1) + ' 没有发牌组：暴击按新洗的牌库发 5 张算（同一轮洗牌里前面的回合发掉的牌没有考虑，是近似）');
      }
      while (decks.length < S) decks.push(null);
      var turnCrits = [], all = [];
      for (var u = from; u <= to; u++) {
        turnCrits.push(critsAt(u));
        critsAt(u).forEach(function (ci) { if (all.indexOf(ci) < 0) all.push(ci); });
      }
      if (all.some(function (ci) { return !ci.spec; })) return null;
      for (var i = 0; i < all.length; i++) {
        var sp = all[i].spec, ok = sp.servants === S;
        for (var o = 0; ok && o < S; o++) if (!sameCards(sp.owners[o] && sp.owners[o].cards, decks[o])) ok = false;
        if (!ok) {
          problems.push(rangeName(from, to) + critName(all[i]) + '的场上人数、配卡和纹章要和发牌组「' + p.name + '」一样（暴击页可以「从发牌组复制」）');
          return null;
        }
      }
      // 牌的种类（细分）：有配卡的从者按颜色（纹章单独），没有配卡的 5 张一类
      var fine = [];
      for (o = 0; o < S; o++) {
        if (decks[o]) Deal.cardTypes(decks[o]).forEach(function (t) { fine.push({ owner: o, color: t.color, members: t.members, size: t.size }); });
        else fine.push({ owner: o, color: 'X', members: [0, 1, 2, 3, 4], size: 5 });
      }
      var weightOf = function (ci, ty) {
        var so = ci.spec.owners[ty.owner] || {}, buff = (so.gather || 0) + (ty.color === 'X' ? 0 : (so.colors && so.colors[ty.color]) || 0);
        return Math.max(0, (so.weight || 0) * (1 + buff / 100));
      };
      var picked = function (ci, ty) {
        var so = ci.spec.owners[ty.owner];
        return !!(so && so.cards && ty.members.some(function (k) { return so.picks[k]; }));
      };
      var dealNeed = function (q, ty) {                  // 这个条件在各回合要这种牌几张；exact = 这名从者这回合「仅含」
        var own = q.owners[ty.owner], need = [], exact = [];
        for (var t = 0; t < q.turns; t++) {
          need.push(own ? ty.members.filter(function (k) { return own.picks[k] === t + 1; }).length : 0);
          exact.push(!!(own && own.exact && own.exact[t]));
        }
        return { need: need, exact: exact };
      };
      // 合并：和条件、要打出的牌都无关、各暴击组里权重都相同的牌合成一类
      var types = [], byW = {};
      fine.forEach(function (ty) {
        ty.w = all.map(function (ci) { return weightOf(ci, ty); });
        var rel = all.some(function (ci) { return picked(ci, ty); }) || (list && list.some(function (q) {
          var d = dealNeed(q, ty);
          return d.need.some(Boolean) || d.exact.some(Boolean);
        }));
        if (rel) { types.push({ fine: ty, size: ty.size, w: ty.w }); return; }
        var key = ty.w.join(',');
        if (byW[key]) byW[key].size += ty.size;
        else types.push(byW[key] = { fine: null, size: ty.size, w: ty.w });
      });
      var J = types.length;
      // 同一回合的暴击组要一样地分星
      for (u = from; u <= to; u++) {
        var cs = turnCrits[u - from];
        var sig = function (ci) { var k = all.indexOf(ci); return ci.spec.stars + '|' + types.map(function (ty) { return ty.w[k]; }).join(','); };
        if (cs.some(function (ci) { return sig(ci) !== sig(cs[0]); })) {
          problems.push('T' + (u + 1) + ' 用到的几个暴击组的暴击星数、集星权重、集中度要一样（同一回合只分一次星；要打出的牌、绿卡打头可以不同）');
          return null;
        }
      }
      // 每个暴击组：要打出的牌（按合并后的种类编号）、权重
      var plays = {}, weights = {};
      all.forEach(function (ci, k) {
        var roles = {}, anys = 0;
        types.forEach(function (ty, j) {
          if (!ty.fine) return;
          var so = ci.spec.owners[ty.fine.owner];
          if (!so || !so.cards) return;
          var r = { must: 0, any: 0, plain: 0 };
          ty.fine.members.forEach(function (x) {
            if (!so.picks[x]) return;
            if (so.roles[x] === 1) r.must++; else if (so.roles[x] === 2) r.any++; else r.plain++;
          });
          if (r.must + r.any + r.plain) { roles[j] = r; anys += r.any; }
        });
        plays[ci.id] = { roles: roles, k: Math.min(ci.spec.k || 0, anys), chain: !!ci.spec.chain };
        weights[ci.id] = types.map(function (ty) { return ty.w[k]; });
      });
      // 发牌组的条件：每个条件 [回合, 种类, 张数, 仅含]
      var checks = list ? list.map(function (q) {
        var inc = [], ex = [];
        types.forEach(function (ty, j) {
          if (!ty.fine) return;
          var d = dealNeed(q, ty.fine);
          for (var t = 0; t < q.turns; t++) {
            if (d.exact[t]) ex.push([t, j, d.need[t]]);
            else if (d.need[t]) inc.push([t, j, d.need[t]]);
          }
        });
        return { inc: inc, ex: ex };
      }) : [];
      // 逐一列出各回合的发法
      var Tn = to - from + 1, N = 5 * S, total = 1, critTurns = [];
      for (var t = 0; t < Tn; t++) {
        total *= Deal.comb(N - 5 * t, 5);
        if (turnCrits[t].length) critTurns.push(t);
      }
      var left = types.map(function (ty) { return ty.size; }), y = [], classes = [], byKey = new Map(), count = 0;
      var code = function (row) { var c = 0; for (var j = 0; j < J; j++) c = c * 6 + row[j]; return c; };
      var visit = function (w) {
        if (++count > ENUM_LIMIT) throw new Error(TOO_MANY);
        var m = 1;
        if (list) {
          m = 0;
          checks.forEach(function (ck, a) {
            for (var i = 0; i < ck.inc.length; i++) { var c = ck.inc[i]; if (y[c[0]][c[1]] < c[2]) return; }
            for (i = 0; i < ck.ex.length; i++) { c = ck.ex[i]; if (y[c[0]][c[1]] !== c[2]) return; }
            m |= 1 << a;
          });
          if (!mixed) m = m ? 1 : 0;
        }
        var key0 = shuffle ? code(y[0]) : 0, key = m + ':' + key0;
        for (var i = 0; i < critTurns.length; i++) key += ',' + code(y[critTurns[i]]);
        var cl = byKey.get(key);
        if (!cl) {
          cl = { w: 0, m: m, rows: y.map(function (r) { return r.slice(); }), key0: key0 };
          byKey.set(key, cl);
          classes.push(cl);
        }
        cl.w += w;
      };
      (function turn(t, w) {
        if (t === Tn) { visit(w); return; }
        var row = y[t] = new Array(J).fill(0);
        (function walk(j, need, wt) {
          if (!need) { turn(t + 1, wt); return; }
          if (j === J) return;
          var cap = 0;
          for (var x = j; x < J; x++) cap += left[x];
          if (cap < need) return;
          for (var v = Math.min(need, left[j]); v >= 0; v--) {
            row[j] = v;
            var c = COMB[left[j]][v];
            left[j] -= v;
            walk(j + 1, need - v, wt * c);
            left[j] += v;
          }
          row[j] = 0;
        })(0, 5, w);
      })(0, 1);
      return { from: from, to: to, mixed: mixed, types: types, classes: classes, total: total, plays: plays, weights: weights,
        hands: count, memo: new Map(), turnMemo: new Map(), specMemo: {} };
    }

    var rangeName = function (from, to) { return 'T' + (from + 1) + (to > from ? '–T' + (to + 1) : '') + ' '; };

    /** 第 u 回合的打法（按条件分配时 which = 满足的条件集合），记住 */
    function specAt(ctx, u, which) {
      var key = u + ':' + JSON.stringify(which === undefined ? null : which);
      return ctx.specMemo[key] || (ctx.specMemo[key] = specOf(u, which));
    }

    /** 第 u 回合发到 row（每种牌各几张）、按 spec 打时的分星结果：[{ c: [每个暴击组的暴击成功率], p }] */
    function critDistFor(ctx, u, spec, row) {
      var cs = spec.crits, key = u + '#' + cs.map(function (ci) { return ci.id; }).join(',') + '#' + row.join('');
      var hit = ctx.memo.get(key);
      if (hit) return hit;
      var w0 = ctx.weights[cs[0].id], plays = cs.map(function (ci) { return ctx.plays[ci.id]; }), used = {}, cards = [];
      plays.forEach(function (pl) { for (var j in pl.roles) used[j] = true; });
      row.forEach(function (n, j) {
        for (var c = 0; c < n; c++) cards.push({ w: w0[j], type: j, cls: (used[j] ? 't' + j : 'w') + ':' + w0[j] });
      });
      var dist = Crit.critDist(cards, cs[0].spec.stars, false, plays);
      ctx.memo.set(key, dist);
      return dist;
    }

    /**
     * 第 u 回合（手牌 row）的值：W = 这一回合成功后的值。有暴击时 = Σ 分星的可能性 × 这样分星时的值（runTurn）。
     * 没有全局额外 SL 时（W 只有一项）结果和 W 成正比，按回合、手牌记住比例
     */
    function turnValue(ctx, u, which, row, W) {
      var spec = specAt(ctx, u, which), crit = spec.crits.length > 0;
      var key = u + '|' + JSON.stringify(which === undefined ? null : which) + '|' + (crit ? row.join('') : '') + '|' + (W.length === 1 ? '' : Array.prototype.join.call(W, ','));
      var hit = ctx.turnMemo.get(key);
      if (!hit) {
        var base = W.length === 1 ? new Float64Array([1]) : W;
        if (!crit) hit = runTurn(spec, base, budget);
        else {
          hit = new Float64Array(base.length);
          critDistFor(ctx, u, spec, row).forEach(function (d) {
            var v = runTurn(withCrit(spec, d.c), base, budget);
            for (var g = 0; g < base.length; g++) hit[g] += d.p * v[g];
          });
        }
        ctx.turnMemo.set(key, hit);
      }
      return W.length === 1 ? new Float64Array([W[0] * hit[0]]) : hit;
    }

    /** 一类发牌从第 to 回合往前算到第 stop + 1 回合（stop = from − 1 时整轮）；不按条件分配、不满足发牌条件 = 失败 */
    function classValue(ctx, cl, W, stop) {
      if (!ctx.mixed && !cl.m) return new Float64Array(W.length);
      var which = ctx.mixed ? whichSet(cl.m) : undefined;
      for (var u = ctx.to; u > stop; u--) W = turnValue(ctx, u, which, cl.rows[u - ctx.from], W);
      return W;
    }

    /** 有暴击、不能洗牌的一轮：Σ 各类的组合数 × 这类的值 ÷ 全部 */
    function critBlockValue(ctx, W) {
      var out = new Float64Array(W.length);
      ctx.classes.forEach(function (cl) {
        var v = classValue(ctx, cl, W, ctx.from - 1);
        for (var g = 0; g < W.length; g++) out[g] += cl.w * v[g];
      });
      for (var g = 0; g < W.length; g++) out[g] /= ctx.total;
      return out;
    }

    /** 有暴击、能洗牌的一轮：按第 1 回合的手牌（+ 第 1 回合的打法）分组，见 shuffleRound */
    function critUnits(ctx, W) {
      var units = [], byKey = {}, firsts = {}, from = ctx.from;
      ctx.classes.forEach(function (cl) {
        var which = ctx.mixed ? whichSet(cl.m) : undefined;
        var spec = specAt(ctx, from, which), key = cl.key0 + '|' + sigOf(spec), Wc = classValue(ctx, cl, W, from);
        firsts[cl.key0] = true;
        var un = byKey[key];
        if (!un) units.push(un = byKey[key] = { spec: spec, row: cl.rows[0], W: new Float64Array(W.length), w: 0, n: 0 });
        un.w += cl.w / ctx.total;
        un.n += cl.w;
        for (var g = 0; g < W.length; g++) un.W[g] += cl.w * Wc[g];
      });
      units.forEach(function (un) {
        for (var g = 0; g < un.W.length; g++) un.W[g] /= un.n;
        un.dist = un.spec.crits.length ? critDistFor(ctx, from, un.spec, un.row) : null;
      });
      return { units: units, hands: Object.keys(firsts).length };
    }

    /** 有暴击的一轮的因子（不洗牌时的值；能洗牌时外面再包一层 shuffleFactor） */
    function critFactor(p, from, to, mixed, shuffle) {
      var names = [];
      for (var u = from; u <= to; u++) critsAt(u).forEach(function (ci) { if (names.indexOf(ci.name) < 0) names.push(ci.name); });
      var f = { kind: 'crit', turn: from, to: to, name: p ? p.name : names.join('、'), crits: names, deal: p ? p.rate : null, mixed: mixed, rate: null };
      if (problems.length) return f;                     // 有组没输入完整：整个方案都不能算
      var ctx = critContext(p, from, to, mixed, shuffle);
      if (!ctx) return f;
      f.ctx = ctx;
      f.classes = ctx.classes.length;
      f.hands = ctx.hands;
      f.rate = critBlockValue(ctx, new Float64Array([1]))[0];
      return f;
    }

    var describe = function (t) {                        // 一个回合放了哪些组（因子的名称）
      return [buffs[t], kills[t], ebuffs[t], sends[t], counters[t]].filter(Boolean).map(function (x) { return x.name; }).join(' + ');
    };

    var blocks = [], factors = [], blockSpecs = [];
    try {
      for (t = 0; t < n;) {
        var pi = cover[t], p = pi >= 0 ? placements[pi] : null;
        var to = p ? p.at + p.shown - 1 : t, f = [];
        var mixed = false, mf = null, cf = null;
        for (var v = t; v <= to; v++) if (splits[v]) mixed = true;
        var hasCrit = false;
        for (v = t; v <= to; v++) if (critsAt(v).length) hasCrit = true;
        if (hasCrit) {                                     // 有暴击：这一轮（含发牌）合成一项，按发牌情况和分星逐一算
          cf = critFactor(p, t, to, mixed, !!(p && p.sl > 0));
          f.push(cf);
        } else if (mixed) {
          mf = mixFactor(p, t, to);
          f.push(mf);
        } else {
          for (v = t; v <= to; v++) {
            var d = turnDetail(v);
            if (d.rate !== 1) f.push({ kind: 'turn', turn: v, name: describe(v), rate: d.rate, detail: d });
          }
          if (p && p.rate !== 1) f.push({ kind: 'deal', turn: p.at, to: p.end, name: p.name, rate: p.rate });
        }
        var bs = { mixed: mixed, shuffle: !!(p && p.sl > 0), from: t, to: to, factor: mf, placement: p, crit: cf ? cf.ctx || null : null, hasCrit: hasCrit };
        if (bs.shuffle) {                                  // 能洗牌：这一轮的几项合成一项（第 1 回合失败时可以洗牌重来）
          var sf = shuffleFactor(bs, f);
          f = sf.rate === 1 ? [] : [sf];
        }
        blockSpecs.push(bs);
        blocks.push({ from: t, to: to, placement: pi, factors: f });
        factors = factors.concat(f);
        t = to + 1;
      }
    } catch (e) {
      if (e.message !== TOO_BIG && e.message !== TOO_MANY) throw e;
      problems.push(e.message);
    }

    /**
     * 能洗牌的一轮（发牌阶段专用的额外 SL = 洗牌次数）：洗牌 = 这一轮从发牌重来。只在这一轮的第 1 个回合（from）能用：
     *   看到手牌后（放技能之前）可以洗；我方 buff、击破、敌方 buff、送人、反击失败时也可以洗（SL 之后用洗牌技能）。
     *   洗牌后我方 buff 的结果保留（用的是同一组 buff 的打法；新的手牌没有这组 buff 的打法时只能再洗），
     *   换出牌的次数和击破阶段的额外 SL 重新算满，其他阶段专用、全局额外 SL 剩多少接着用。洗出不满足条件的牌，还有次数就接着洗。
     * 洗不洗只能看第 1 回合看得到的手牌：按 hands（deal.js 的 firstTurnHands）分组。
     * 按条件分配时，第 1 回合的打法不同的几种情况当作看得出来（和第 7 节的近似一样）；打法相同的就看不出来，合在一起算。
     * W = 这一轮之后（各 g）的值。S_x[β][r] = 新发一手牌、之后还能洗 x 次、buff 状态 β、资源 r 时的成功率：
     *   S_x = Σ 各种手牌的比例 × max(这手牌接着打（失败时洗牌 = S_{x−1}）, 直接洗牌 S_{x−1})
     * 返回 { value: 这一轮开始时各 g 的值, steps: [S_0 … S_D 的开始值（各 g）], hands: 手牌分几组, buffs: 有没有我方 buff }
     */
    function shuffleRound(b, W) {
      var p = b.placement, from = b.from, Gd = W.length, D = p.sl, ex = extras[from];
      var built = b.crit ? critUnits(b.crit, W) : dealUnits(b, W), units = built.units;
      // buff 状态 β：0 = 还没放技能；每组 buff 两种：放了、成功 / 放了、失败（没放 buff 的打法洗牌后还是 0）
      var betaIx = {}, nb = 1;
      units.forEach(function (un) {
        un.spec.clusters.forEach(function (cl) {
          if (cl.buff && !betaIx[cl.buff.id]) { betaIx[cl.buff.id] = { ok: nb, fail: nb + 1 }; nb += 2; }
        });
      });
      var dims = makeDims(ex, Gd), NR = dims.NR;
      /** 洗牌后击破阶段的额外 SL 重新算满：资源 r 时洗牌的值 = S_{x−1} 在「xk 满、其他不变」那一格的值 */
      var refill = function (arr) {
        var out = new Float64Array(NR);
        for (var r = 0; r < NR; r++) out[r] = arr[r + (ex.k - dims.xk[r]) * dims.dK];
        return out;
      };
      /** 一手牌接着打：各 β、各资源的值；prev = S_{x−1}（失败时洗牌，已经按 refill 换好），null = 不能再洗 */
      function handValue(spec, Wg, prev) {
        var out = new Array(nb), fresh = new Float64Array(NR);
        spec.clusters.forEach(function (cl) {
          var ix = cl.buff ? betaIx[cl.buff.id] : null;
          var okV = linesDP(cl.lines, dims, Wg, budget, prev ? prev[ix ? ix.ok : 0] : null), fv = okV;
          if (ix) {
            var failV = linesDP(cl.failLines, dims, Wg, budget, prev ? prev[ix.fail] : null);
            out[ix.ok] = okV;
            out[ix.fail] = failV;
            fv = buffStage(cl.buffItems, ex.b, okV, failV, dims.g);
          }
          for (var r = 0; r < NR; r++) if (fv[r] > fresh[r]) fresh[r] = fv[r];
        });
        out[0] = fresh;
        for (var bi = 1; bi < nb; bi++) if (!out[bi]) out[bi] = prev ? prev[bi] : new Float64Array(NR);   // 没有这组 buff 的打法：只能再洗
        return out;
      }
      /** 有暴击时：看到手牌后分星，按分星的结果加权（洗不洗只看手牌，不看分星） */
      function unitValue(un, prev) {
        if (!un.dist) return handValue(un.spec, un.W, prev);
        var acc = null;
        un.dist.forEach(function (d) {
          var v = handValue(withCrit(un.spec, d.c), un.W, prev);
          if (!acc) acc = v.map(function () { return new Float64Array(NR); });
          for (var bi = 0; bi < nb; bi++) for (var r = 0; r < NR; r++) acc[bi][r] += d.p * v[bi][r];
        });
        return acc;
      }
      var prev = null, steps = [];
      for (var x = 0; x <= D; x++) {
        var cur = [];
        for (var bi = 0; bi < nb; bi++) cur.push(new Float64Array(NR));
        var back = prev && prev.map(refill);
        units.forEach(function (un) {
          var vals = unitValue(un, back);
          for (var bi = 0; bi < nb; bi++) {
            var v = vals[bi], pv = back && back[bi], acc = cur[bi];   // 直接洗牌
            for (var r = 0; r < NR; r++) acc[r] += un.w * (pv && pv[r] > v[r] ? pv[r] : v[r]);
          }
        });
        prev = cur;
        steps.push(cur[0].slice(dims.start, dims.start + Gd));
      }
      return { value: steps[D], steps: steps, hands: built.hands, buffs: nb > 1 };
    }

    /** 没有暴击的一轮：按第 1 回合的手牌（deal.js 的 firstTurnHands）分成几组，每组 = { spec: 第 1 回合的打法, W: 第 1 回合成功后的值, w: 比例 } */
    function dealUnits(b, W) {
      var p = b.placement, from = b.from, to = b.to, Gd = W.length;
      var hands = handsOf(p, b.mixed), M = hands.length ? hands[0].exact.length : 0, used = [];
      hands.forEach(function (h) { h.exact.forEach(function (c, m) { if (c) used[m] = true; }); });
      var whichOf = function (m) { return whichSet(m); };
      // 每种「恰好满足的条件集合」m：第 2 回合起的值 chain[m]；第 1 回合的打法相同的 m 合成一组
      var chain = [], groups = [], bySig = {};
      for (var m = 0; m < M; m++) {
        if (!used[m]) continue;
        var Wm = W;
        if (!b.mixed && !m) Wm = new Float64Array(Gd);   // 不满足发牌组的条件 = 失败
        else for (var u = to; u > from; u--) Wm = runTurn(b.mixed && splits[u] ? specOf(u, whichOf(m)) : specOf(u), Wm, budget);
        chain[m] = Wm;
        var spec = b.mixed && splits[from] ? specOf(from, whichOf(m)) : specOf(from), sig = sigOf(spec);
        if (!bySig[sig]) groups.push(bySig[sig] = { spec: spec, masks: [] });
        bySig[sig].masks.push(m);
      }
      // 一手牌（+ 看得出来的那组打法）：比例 w，第 1 回合成功后的值 W（后面回合的牌还看不到，按比例平均）
      var total = 0, units = [], byKey = {};
      hands.forEach(function (h) { h.exact.forEach(function (c) { total += c; }); });
      hands.forEach(function (h) {
        groups.forEach(function (G, gi) {
          var cnt = 0, Wg = new Float64Array(Gd);
          G.masks.forEach(function (m) { cnt += h.exact[m]; });
          if (!cnt) return;
          G.masks.forEach(function (m) { if (h.exact[m]) for (var g = 0; g < Gd; g++) Wg[g] += h.exact[m] * chain[m][g] / cnt; });
          var key = gi + ':' + Array.from(Wg).join(',');
          if (byKey[key]) byKey[key].w += cnt / total;
          else units.push(byKey[key] = { spec: G.spec, W: Wg, w: cnt / total });
        });
      });
      return { units: units, hands: hands.length };
    }

    /** 发牌组的手牌分组；不按条件分配时只分「满足 / 不满足」。没有分组数据时当作第 1 回合的牌决定一切 */
    function handsOf(p, mixed) {
      var src = typeof p.hands === 'function' ? p.hands() : p.hands;
      if (!src) {
        src = p.exact ? p.exact.map(function (c, m) { var e = p.exact.map(function () { return 0; }); e[m] = c; return { exact: e }; })
          : [{ exact: [0, p.rate] }, { exact: [1 - p.rate, 0] }];
      }
      return src.map(function (h) {
        if (mixed) return h;
        var sat = 0;
        for (var m = 1; m < h.exact.length; m++) sat += h.exact[m];
        return { exact: [h.exact[0], sat] };
      }).filter(function (h) { return h.exact.some(function (c) { return c > 0; }); });
    }

    /** 一个回合的打法的标识：打法完全相同的两种情况看不出区别 */
    function sigOf(spec) {
      var id = function (x) { return x ? x.id : ''; };
      var lineSig = function (L) { var pl = L.play; return [id(L.kill), id(pl.ebuff), id(pl.send), id(pl.sfail), id(pl.counter), id(L.crit)].join(','); };
      return spec.clusters.map(function (cl) {
        return id(cl.buff) + ':' + cl.lines.map(lineSig).sort().join(';') + '/' + cl.failLines.map(lineSig).sort().join(';');
      }).sort().join('|');
    }

    /** 能洗牌的一轮的因子：inner = 不洗牌时的各项（相乘 = steps[0]） */
    function shuffleFactor(b, inner) {
      var p = b.placement;
      var f = { kind: 'shuffle', turn: b.from, to: b.to, name: p.name, rate: null, sl: p.sl, inner: inner, mixed: b.mixed, deal: p.rate };
      if (p.rate === null || inner.some(function (x) { return x.rate === null; })) return f;
      var res = shuffleRound(b, new Float64Array([1]));
      f.steps = res.steps.map(function (x) { return x[0]; });
      f.single = f.steps[0];
      f.rate = f.steps[p.sl];
      f.hands = res.hands;
      f.buffs = res.buffs;
      f.simple = f.steps.every(function (v, x) { return Math.abs(v - (1 - Math.pow(1 - f.single, x + 1))) <= 1e-12; });
      return f;
    }

    /** 分了条件的一轮洗牌（第 from ~ to 回合，发牌组 p）：按「恰好满足哪几种条件」分组后加权求和 */
    function mixFactor(p, from, to) {
      var f = { kind: 'mix', turn: from, to: to, name: p.name, rate: null, regions: [], total: null };
      if (p.rate === null || !p.exact) return f;
      var regionOf = function (which, count) {
        var turns = [], value = 1, ok = true;
        for (var u = from; u <= to; u++) {
          var d = splits[u] ? turnDetail(u, which) : turnDetail(u);
          if (d.rate === null) ok = false;
          else value *= d.rate;
          turns.push({ turn: u, split: !!splits[u], rate: d.rate, detail: d });
        }
        return { which: which, count: count, value: ok ? value : null, turns: turns };
      };
      var total = p.exact[0], sum = 0, ok = true;
      for (var m = 1; m < p.exact.length; m++) {
        var c = p.exact[m], set = [];
        total += c;
        if (!c) continue;
        for (var k = 0; (1 << k) <= m; k++) if ((m >> k) & 1) set.push(k);
        var reg = regionOf(set, c);
        reg.set = set;
        f.regions.push(reg);
        if (reg.value === null) ok = false; else sum += c * reg.value;
      }
      var other = regionOf('other', p.exact[0]);
      other.other = true;
      f.regions.push(other);
      if (other.value === null) ok = false; else sum += p.exact[0] * other.value;
      f.total = total;
      if (!ok) { f.regions = []; return f; }
      f.rate = sum / total;
      return f;
    }

    if (!problems.length && factors.some(function (x) { return x.rate === null; })) problems.push('有一轮分了条件的发牌组无法计算');
    var base = null, value = null;
    if (!problems.length) {
      base = factors.reduce(function (acc, x) { return acc * x.rate; }, 1);
      value = base;
      if (G > 0) {
        try { value = globalValue(); } catch (e) {
          if (e.message !== TOO_BIG) throw e;
          problems.push(TOO_BIG);
          value = base = null;
        }
      }
    }

    /** 有全局额外 SL：从最后一个回合往前算，W[g] = 还剩 g 次全局额外 SL 时后面的成功率 */
    function globalValue() {
      var W = new Float64Array(G + 1).fill(1);
      for (var i = blockSpecs.length - 1; i >= 0; i--) {
        var b = blockSpecs[i];
        var p = b.placement;
        if (b.crit) {                                      // 有暴击的一轮（含发牌；能洗牌时也在里面）
          W = b.shuffle ? shuffleRound(b, W).value : critBlockValue(b.crit, W);
          globalTable.unshift({ from: b.from, to: b.to, W: Array.from(W), crit: true, shuffle: b.shuffle });
          continue;
        }
        if (b.shuffle) {                                   // 能洗牌的一轮（全局额外 SL 不能用来洗牌）
          W = shuffleRound(b, W).value;
          globalTable.unshift({ from: b.from, to: b.to, W: Array.from(W), shuffle: true });
          continue;
        }
        if (!b.mixed) {
          for (var u = b.to; u >= b.from; u--) {
            W = runTurn(specOf(u), W, budget);
            if (u > b.from || !p || p.rate === 1) globalTable.unshift({ from: u, to: u, W: Array.from(W) });
          }
          if (p && p.rate !== 1) {
            var D = p.rate;
            W = W.map(function (x) { return D * x; });
            globalTable.unshift({ from: b.from, to: b.from, W: Array.from(W), deal: true });
          }
          continue;
        }
        var chains = b.factor.regions.map(function (reg) {
          var Wr = W;
          for (var u2 = b.to; u2 >= b.from; u2--) Wr = runTurn(splits[u2] ? specOf(u2, reg.which) : specOf(u2), Wr, budget);
          return Wr;
        });
        var sum = new Float64Array(G + 1);
        b.factor.regions.forEach(function (reg, j) {
          for (var g = 0; g <= G; g++) sum[g] += reg.count * chains[j][g];
        });
        W = sum.map(function (x) { return x / b.factor.total; });
        globalTable.unshift({ from: b.from, to: b.to, W: Array.from(W), mixed: true });
      }
      return W[G];
    }

    var weakest = null;
    factors.forEach(function (x) { if (x.rate !== null && (!weakest || x.rate < weakest.rate)) weakest = x; });
    return { turns: n, value: value, base: base, global: G, problems: problems, notes: notes, placements: placements, cover: cover,
      kills: kills, sends: sends, buffs: buffs, ebuffs: ebuffs, kfails: kfails, sfails: sfails, counters: counters, crits: crits, extras: extras, splits: splits,
      blocks: blocks, factors: factors, weakest: weakest, globalTable: globalTable };
  }

  /**
   * 在第 at 回合放一个发牌组：去掉与它占用的回合重叠的其他发牌组；回合不够时自动增加。
   * spanOf(id) → 发牌组占几个回合；moveFrom = 从方案里拖过来的那一项的序号（移动时先去掉原来的）
   */
  function placeDeal(plan, id, at, spanOf, moveFrom) {
    var span = spanOf(id), end = at + span - 1;
    plan.deal = plan.deal.filter(function (p, i) {
      return i !== moveFrom && (p.at + spanOf(p.id) - 1 < at || p.at > end);
    });
    plan.deal.push({ at: at, id: id });
    plan.deal.sort(function (a, b) { return a.at - b.at; });
    ensureTurns(plan, Math.min(MAX_TURNS, end + 1));
  }

  var PER_TURN = ['kill', 'split', 'send', 'buff', 'ebuff', 'kfail', 'sfail', 'extra', 'counter', 'crit'];

  function ensureTurns(plan, n) {
    while (plan.turns < n) {
      plan.turns++;
      PER_TURN.forEach(function (k) { if (Array.isArray(plan[k])) plan[k].push(null); });
    }
  }

  var api = { MAX_TURNS: MAX_TURNS, MAX_EXTRA: MAX_EXTRA, MAX_GLOBAL: MAX_GLOBAL, STAGES: STAGES, PER_TURN: PER_TURN,
    evaluate: evaluate, placeDeal: placeDeal, ensureTurns: ensureTurns, withSL: withSL, extraOf: extraOf, ENUM_LIMIT: ENUM_LIMIT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Combo = api;
})(typeof self !== 'undefined' ? self : this);
