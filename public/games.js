/* Lamma Games Engine — Solo/Bot + Live 2-Player Online Rooms (WebSocket) */
window.LammaGames = (function () {
  const GAME_META = {
    xo: { title: 'إكس أو (X-O)', icon: 'X/O' },
    trivia: { title: 'أسئلة وثقافة عامة', icon: '🧠' },
    ludo: { title: 'لودو سريعة', icon: '🎲' },
    cards: { title: 'كوتشينة (بصرة)', icon: '🃏' }
  };

  let activeGame = null;
  let onlineRoom = null; // { id, game, players: [...] }
  let myUserId = null;
  let sendWs = () => {};
  let onWin = () => {};
  let toast = () => {};
  let escapeHtml = s => String(s || '');

  function configure(opts) {
    myUserId = opts.userId;
    sendWs = opts.sendWs;
    onWin = opts.onWin;
    toast = opts.toast;
    escapeHtml = opts.escapeHtml;
  }

  function setUserId(id) { myUserId = id; }
  function getActiveGame() { return activeGame; }

  function open(key, room = null) {
    clearTriviaTimer();
    activeGame = key;
    onlineRoom = room;
    document.getElementById('games-hub-view').classList.add('hidden');
    document.getElementById('game-active-view').classList.remove('hidden');
    const meta = GAME_META[key] || { title: 'لعبة', icon: '🎮' };
    document.getElementById('active-game-title').textContent = `${meta.icon} ${meta.title}`;

    if (key === 'xo') initXO(Boolean(room));
    if (key === 'trivia') initTrivia(Boolean(room));
    if (key === 'ludo') initLudo(Boolean(room));
    if (key === 'cards') initBasra();
  }

  function close() {
    clearTriviaTimer();
    activeGame = null;
    onlineRoom = null;
    document.getElementById('game-active-view').classList.add('hidden');
    document.getElementById('games-hub-view').classList.remove('hidden');
  }

  function onRoomUpdate(room) {
    onlineRoom = room;
    if (activeGame !== room.game) {
      open(room.game, room);
      return;
    }
    if (room.game === 'xo') {
      xo.online = true;
      xo.myMark = room.players[0]?.id === myUserId ? 'X' : 'O';
      renderXO();
    } else if (room.game === 'ludo') {
      ludo.online = true;
      ludo.mySeat = room.players[0]?.id === myUserId ? 0 : 1;
      if (room.players.length === 2 && !ludo.startedOnline) {
        ludo.startedOnline = true;
        ludo.msg = ludo.mySeat === 0 ? 'انضم صديقك! دورك ارمي النرد 🎲' : 'تم الانضمام! انتظر دور صاحب الغرفة...';
      }
      renderLudo();
    } else if (room.game === 'trivia') {
      trivia.online = true;
      renderTrivia();
    }
  }

  function onGameEvent(roomId, fromId, ev) {
    if (!onlineRoom || onlineRoom.id !== roomId) return;
    if (onlineRoom.game === 'xo') {
      if (ev.kind === 'move' && !xo.over) {
        applyXOMove(ev.idx, ev.mark, true);
      } else if (ev.kind === 'reset') {
        initXO(true, true);
      }
    } else if (onlineRoom.game === 'ludo') {
      if (ev.kind === 'roll') {
        ludo.dice = ev.dice;
        ludo.rolled = true;
        ludo.movable = ludoMovable(ev.player, ev.dice);
        ludo.msg = `${ludoPeerName(ev.player)} رمى ${ev.dice}`;
        if (ludo.movable.length === 0) {
          ludo.turn = 1 - ev.player;
          ludo.rolled = false;
          ludo.msg = ludo.turn === ludo.mySeat ? 'مفيش حركة لخصمك — دورك! 🎲' : 'انتظر دور خصمك...';
        }
        renderLudo();
      } else if (ev.kind === 'move') {
        applyLudoMove(ev.player, ev.tIdx, ev.dice, true);
      } else if (ev.kind === 'reset') {
        initLudo(true, true);
      }
    } else if (onlineRoom.game === 'trivia') {
      if (ev.kind === 'score') {
        trivia.oppScore = ev.score;
        renderTrivia();
      }
    }
  }

  function ludoPeerName(seat) {
    if (!onlineRoom) return seat === 0 ? 'أنت' : 'البوت';
    return onlineRoom.players[seat]?.name || (seat === ludo.mySeat ? 'أنت' : 'الخصم');
  }

  // ==================== 1. X-O ====================
  const XO_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  let xo = { board: Array(9).fill(''), turn: 'X', mode: 'ai', online: false, myMark: 'X', over: false, winLine: [], scores: { X: 0, O: 0, D: 0 } };

  function initXO(isOnline = false, keepScores = false) {
    xo.board = Array(9).fill('');
    xo.turn = 'X';
    xo.over = false;
    xo.winLine = [];
    xo.online = isOnline && Boolean(onlineRoom);
    if (xo.online) {
      xo.myMark = onlineRoom.players[0]?.id === myUserId ? 'X' : 'O';
    } else {
      xo.myMark = 'X';
    }
    if (!keepScores) xo.scores = { X: 0, O: 0, D: 0 };
    renderXO();
  }

  function xoCheckWin(b) {
    for (const line of XO_LINES) {
      const [a, c, d] = line;
      if (b[a] && b[a] === b[c] && b[a] === b[d]) return { winner: b[a], line };
    }
    return b.every(Boolean) ? { winner: 'D', line: [] } : null;
  }

  function xoBestMove(b) {
    for (let i = 0; i < 9; i++) if (!b[i]) { b[i] = 'O'; if (xoCheckWin(b)?.winner === 'O') { b[i] = ''; return i; } b[i] = ''; }
    for (let i = 0; i < 9; i++) if (!b[i]) { b[i] = 'X'; if (xoCheckWin(b)?.winner === 'X') { b[i] = ''; return i; } b[i] = ''; }
    if (!b[4]) return 4;
    const corners = [0,2,6,8].filter(i => !b[i]);
    if (corners.length) return corners[Math.floor(Math.random() * corners.length)];
    const empty = b.map((v,i) => v ? -1 : i).filter(i => i >= 0);
    return empty[Math.floor(Math.random() * empty.length)];
  }

  function playXO(idx) {
    if (xo.over || xo.board[idx]) return;
    if (xo.online) {
      if (onlineRoom.players.length < 2) { toast('انتظر انضمام صديقك أولاً!'); return; }
      if (xo.turn !== xo.myMark) return;
      applyXOMove(idx, xo.myMark, false);
      sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'move', idx, mark: xo.myMark } });
      return;
    }
    if (xo.mode === 'ai' && xo.turn === 'O') return;
    applyXOMove(idx, xo.turn, false);
    if (!xo.over && xo.mode === 'ai' && xo.turn === 'O') {
      setTimeout(() => {
        if (xo.over || activeGame !== 'xo' || xo.online) return;
        const m = xoBestMove(xo.board.slice());
        if (m !== undefined) applyXOMove(m, 'O', true);
      }, 360);
    }
  }

  function applyXOMove(idx, mark, fromRemote) {
    if (xo.board[idx] || xo.over) return;
    xo.board[idx] = mark;
    const res = xoCheckWin(xo.board);
    if (res) {
      xo.over = true;
      xo.winLine = res.line;
      xo.scores[res.winner] += 1;
      if (res.winner === xo.myMark && (!fromRemote || !xo.online)) { onWin(); toast('🏆 مبروك! كسبت الجولة'); }
      else if (res.winner === 'D') toast('تعادل! 🤝');
      else toast(`فاز ${res.winner}!`);
      renderXO();
      return;
    }
    xo.turn = mark === 'X' ? 'O' : 'X';
    renderXO();
  }

  function resetXO() {
    initXO(xo.online, true);
    if (xo.online && onlineRoom) {
      sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'reset' } });
    }
  }

  function setXOMode(m) {
    onlineRoom = null;
    xo.online = false;
    xo.mode = m;
    initXO(false, true);
  }

  function renderXO() {
    const stage = document.getElementById('game-stage');
    const res = xo.over ? xoCheckWin(xo.board) : null;
    const waiting = xo.online && onlineRoom.players.length < 2;
    const status = waiting
      ? 'في انتظار انضمام صديقك إلى الغرفة...'
      : xo.over
        ? (res?.winner === 'D' ? 'تعادل! 🤝' : `الفائز: ${res?.winner} 🏆`)
        : xo.online
          ? (xo.turn === xo.myMark ? `دورك (${xo.myMark})` : `انتظر دور الخصم (${xo.turn})`)
          : `الدور على: ${xo.turn}`;

    stage.innerHTML = `
      <div class="card col" style="gap:12px;">
        ${xo.online ? `
          <div class="stat-box" style="text-align:center;font-weight:700;font-size:12px;">
            🌐 مباراة أونلاين — أنت: <strong style="color:#0f766e;">${xo.myMark}</strong> • الخصم: ${onlineRoom.players.find(p => p.id !== myUserId)?.name || 'لم ينضم بعد'}
          </div>
        ` : `
          <div class="row" style="gap:8px;">
            <button class="grow ${xo.mode === 'ai' ? 'btn-primary' : 'btn-soft'}" onclick="LammaGames._setXOMode('ai')">ضد البوت 🤖</button>
            <button class="grow ${xo.mode === 'pvp' ? 'btn-primary' : 'btn-soft'}" onclick="LammaGames._setXOMode('pvp')">نفس الجهاز 👥</button>
          </div>
        `}
        <div class="stats-grid-3">
          <div class="stat-box"><div class="muted" style="color:#0f766e;font-weight:700;">X</div><strong class="tabular" style="font-size:18px;">${xo.scores.X}</strong></div>
          <div class="stat-box"><div class="muted" style="font-weight:700;">تعادل</div><strong class="tabular" style="font-size:18px;">${xo.scores.D}</strong></div>
          <div class="stat-box"><div class="muted" style="color:#e11d48;font-weight:700;">O</div><strong class="tabular" style="font-size:18px;">${xo.scores.O}</strong></div>
        </div>
        <div class="stat-box" style="text-align:center;font-weight:700;">${escapeHtml(status)}</div>
        <div class="xo-grid">
          ${xo.board.map((c, i) => `
            <button class="xo-cell ${c === 'X' ? 'x' : c === 'O' ? 'o' : ''} ${xo.winLine.includes(i) ? 'win' : ''}" onclick="LammaGames._playXO(${i})">${c}</button>
          `).join('')}
        </div>
        <button class="btn-primary" onclick="LammaGames._resetXO()">جولة جديدة 🔄</button>
      </div>
    `;
  }

  // ==================== 2. TRIVIA ====================
  const TRIVIA_BANK = [
    { q: 'ما هي أكبر قارة في العالم مساحةً؟', opts: ['أفريقيا', 'آسيا', 'أوروبا', 'أمريكا الجنوبية'], a: 1, info: 'آسيا تمثل حوالي 30% من اليابسة.' },
    { q: 'ما هو أطول نهر في العالم؟', opts: ['الأمازون', 'النيل', 'المسيسيبي', 'دجلة'], a: 1, info: 'يمر النيل عبر 11 دولة أفريقية حتى مصبه في مصر.' },
    { q: 'كم عدد ألوان قوس قزح الأساسية؟', opts: ['5', '6', '7', '8'], a: 2, info: '7 ألوان متدرجة من الأحمر إلى البنفسجي.' },
    { q: 'ما هو الكوكب الأحمر؟', opts: ['الزهرة', 'المريخ', 'المشتري', 'عطارد'], a: 1, info: 'يعود لونه إلى أكسيد الحديد على سطحه.' },
    { q: 'من مؤلف كتاب "مقدمة ابن خلدون"؟', opts: ['ابن سينا', 'عبد الرحمن بن خلدون', 'الخوارزمي', 'ابن بطوطة'], a: 1, info: 'مؤسس علم الاجتماع الحديث.' },
    { q: 'ما هي عاصمة سلطنة عُمان؟', opts: ['صلالة', 'مسقط', 'صحار', 'نزوى'], a: 1, info: 'مسقط هي العاصمة الرسمية للسلطنة.' },
    { q: 'كم دقيقة في الساعة والنصف؟', opts: ['75', '80', '90', '100'], a: 2, info: '60 + 30 = 90 دقيقة.' },
    { q: 'ما العنصر الكيميائي الذي رمزه O؟', opts: ['الذهب', 'الأكسجين', 'الفضة', 'الحديد'], a: 1, info: 'الأكسجين ضروري للتنفس والاحتراق.' },
    { q: 'ما أسرع حيوان بري في العالم؟', opts: ['الأسد', 'الفهد الصياد', 'الغزال', 'الحصان'], a: 1, info: 'تتجاوز سرعته 100 كم/ساعة.' },
    { q: 'ما اللغة الرسمية في البرازيل؟', opts: ['الإسبانية', 'البرتغالية', 'الفرنسية', 'الإنجليزية'], a: 1, info: 'البرازيل تتحدث البرتغالية.' },
    { q: 'كم عدد لاعبي فريق كرة القدم في الملعب؟', opts: ['9', '10', '11', '12'], a: 2, info: '10 لاعبين وحارس مرمى.' },
    { q: 'في أي عام تأسست شركة جوجل؟', opts: ['1995', '1998', '2001', '2004'], a: 1, info: 'تأسست في عام 1998.' }
  ];

  let trivia = { deck: [], idx: 0, score: 0, oppScore: 0, timeLeft: 15, answered: false, chosen: -1, done: false, online: false, timer: null };

  function clearTriviaTimer() { if (trivia.timer) { clearInterval(trivia.timer); trivia.timer = null; } }

  function initTrivia(isOnline = false) {
    clearTriviaTimer();
    trivia = {
      deck: TRIVIA_BANK.slice().sort(() => Math.random() - 0.5).slice(0, 7),
      idx: 0, score: 0, oppScore: 0, timeLeft: 15, answered: false, chosen: -1, done: false,
      online: isOnline && Boolean(onlineRoom), timer: null
    };
    startTriviaTimer();
    renderTrivia();
  }

  function startTriviaTimer() {
    clearTriviaTimer();
    trivia.timeLeft = 15;
    trivia.timer = setInterval(() => {
      if (activeGame !== 'trivia' || trivia.answered || trivia.done) { clearTriviaTimer(); return; }
      trivia.timeLeft -= 1;
      const bar = document.getElementById('tr-bar');
      const txt = document.getElementById('tr-txt');
      if (bar) bar.style.width = `${(trivia.timeLeft / 15) * 100}%`;
      if (txt) txt.textContent = `${trivia.timeLeft} ث`;
      if (trivia.timeLeft <= 0) answerTrivia(-1);
    }, 1000);
  }

  function answerTrivia(i) {
    if (trivia.answered || trivia.done) return;
    clearTriviaTimer();
    trivia.answered = true;
    trivia.chosen = i;
    const q = trivia.deck[trivia.idx];
    if (i === q.a) trivia.score += 10 + trivia.timeLeft;
    if (trivia.online && onlineRoom) {
      sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'score', score: trivia.score } });
    } else if (Math.random() < 0.65) {
      trivia.oppScore += 10 + Math.floor(Math.random() * 10);
    }
    renderTrivia();
  }

  function nextTrivia() {
    if (trivia.idx + 1 >= trivia.deck.length) {
      trivia.done = true;
      if (trivia.score >= trivia.oppScore) { onWin(); toast('🏆 فزت بتحدي الأسئلة!'); }
      renderTrivia();
      return;
    }
    trivia.idx += 1;
    trivia.answered = false;
    trivia.chosen = -1;
    startTriviaTimer();
    renderTrivia();
  }

  function renderTrivia() {
    const stage = document.getElementById('game-stage');
    if (trivia.done) {
      stage.innerHTML = `
        <div class="card col" style="text-align:center;gap:12px;">
          <div style="font-size:44px;">${trivia.score >= trivia.oppScore ? '🏆' : '👏'}</div>
          <strong>${trivia.score >= trivia.oppScore ? 'مبروك! فزت بالتحدي' : 'أداء رائع!'}</strong>
          <div class="stats-grid-2">
            <div class="stat-box"><div class="muted">نقاطك</div><strong class="tabular" style="font-size:22px;color:#0f766e;">${trivia.score}</strong></div>
            <div class="stat-box"><div class="muted">${trivia.online ? 'الخصم' : 'منافس'}</div><strong class="tabular" style="font-size:22px;color:#d97706;">${trivia.oppScore}</strong></div>
          </div>
          <button class="btn-primary" onclick="LammaGames._initTrivia()">جولة جديدة 🔄</button>
        </div>
      `;
      return;
    }
    const q = trivia.deck[trivia.idx];
    stage.innerHTML = `
      <div class="card col" style="gap:12px;">
        <div class="row-between" style="font-size:12px;font-weight:700;">
          <span class="post-tag tabular">سؤال ${trivia.idx + 1} / ${trivia.deck.length}</span>
          <span class="tabular"><span style="color:#0f766e;">أنت: ${trivia.score}</span> | <span style="color:#d97706;">الخصم: ${trivia.oppScore}</span></span>
        </div>
        <div class="col" style="gap:4px;">
          <div class="row-between muted"><span>الوقت المتبقي</span><strong id="tr-txt" class="tabular">${trivia.timeLeft} ث</strong></div>
          <div class="progress-track"><div id="tr-bar" class="progress-fill" style="width:${(trivia.timeLeft/15)*100}%;"></div></div>
        </div>
        <div class="stat-box" style="text-align:center;font-weight:800;font-size:15px;padding:14px;">${escapeHtml(q.q)}</div>
        <div class="col" style="gap:8px;">
          ${q.opts.map((opt, idx) => {
            let style = '';
            if (trivia.answered) {
              if (idx === q.a) style = 'background:#059669;color:#fff;border-color:#059669;';
              else if (idx === trivia.chosen) style = 'background:#dc2626;color:#fff;border-color:#dc2626;';
              else style = 'opacity:0.6;';
            }
            return `<button class="list-item" style="${style}" ${trivia.answered ? 'disabled' : ''} onclick="LammaGames._answerTrivia(${idx})"><span>${escapeHtml(opt)}</span></button>`;
          }).join('')}
        </div>
        ${trivia.answered ? `
          <div class="stat-box" style="font-size:12px;"><strong>معلومة:</strong> ${escapeHtml(q.info)}</div>
          <button class="btn-primary" onclick="LammaGames._nextTrivia()">${trivia.idx + 1 >= trivia.deck.length ? 'عرض النتيجة 🏆' : 'السؤال التالي ←'}</button>
        ` : ''}
      </div>
    `;
  }

  // ==================== 3. MINI-LUDO (9x9) ====================
  const LUDO_LOOP = [
    [8,3],[7,3],[6,3],[5,3],[5,2],[5,1],[5,0],[4,0],
    [3,0],[3,1],[3,2],[3,3],[2,3],[1,3],[0,3],[0,4],
    [0,5],[1,5],[2,5],[3,5],[3,6],[3,7],[3,8],[4,8],
    [5,8],[5,7],[5,6],[5,5],[6,5],[7,5],[8,5],[8,4]
  ];
  const LUDO_SAFE = new Set([0, 8, 16, 24]);
  const LUDO_HOME = { 0: [[7,4],[6,4],[5,4],[4,4]], 1: [[1,4],[2,4],[3,4],[4,4]] };
  const LUDO_BASE = { 0: [[7,1],[7,2]], 1: [[1,6],[1,7]] };
  const LUDO_START = { 0: 0, 1: 16 };
  const LUDO_COLOR = { 0: '#0f766e', 1: '#be123c' };

  let ludo = { tokens: [[0,-1],[0,-1]], turn: 0, dice: null, rolled: false, winner: null, msg: '', movable: [], online: false, mySeat: 0, startedOnline: false };

  function initLudo(isOnline = false) {
    ludo = {
      tokens: [[0, -1], [0, -1]],
      turn: 0, dice: null, rolled: false, winner: null, movable: [],
      online: isOnline && Boolean(onlineRoom),
      mySeat: isOnline && onlineRoom ? (onlineRoom.players[0]?.id === myUserId ? 0 : 1) : 0,
      startedOnline: isOnline && onlineRoom && onlineRoom.players.length === 2,
      msg: isOnline ? (onlineRoom.players.length < 2 ? 'انتظر انضمام صديقك...' : (onlineRoom.players[0]?.id === myUserId ? 'دورك! ارمي النرد 🎲' : 'انتظر دور صاحب الغرفة...')) : 'دورك! ارمي النرد للبدء 🎲'
    };
    renderLudo();
  }

  function ludoLoopIdx(p, step) { return (LUDO_START[p] + step) % 32; }
  function ludoCoord(p, idx, step) {
    if (step === -1) return LUDO_BASE[p][idx];
    if (step <= 31) return LUDO_LOOP[ludoLoopIdx(p, step)];
    return LUDO_HOME[p][Math.min(3, step - 32)];
  }
  function ludoMovable(p, roll) {
    const out = [];
    ludo.tokens[p].forEach((s, i) => {
      if (s === 35) return;
      if (s === -1) { if (roll === 6) out.push(i); }
      else if (s + roll <= 35) out.push(i);
    });
    return out;
  }

  function rollLudo() {
    if (ludo.winner !== null || ludo.rolled || ludo.turn !== ludo.mySeat) return;
    if (ludo.online && onlineRoom.players.length < 2) { toast('انتظر انضمام صديقك!'); return; }
    const d = Math.floor(Math.random() * 6) + 1;
    ludo.dice = d;
    ludo.rolled = true;
    const mov = ludoMovable(ludo.mySeat, d);
    ludo.movable = mov;
    if (ludo.online && onlineRoom) {
      sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'roll', player: ludo.mySeat, dice: d } });
    }
    if (mov.length === 0) {
      ludo.msg = `رميت ${d} — مفيش حركة متاحة`;
      renderLudo();
      setTimeout(() => {
        if (activeGame !== 'ludo') return;
        ludo.turn = 1 - ludo.mySeat;
        ludo.rolled = false;
        ludo.msg = ludo.online ? 'انتظر دور خصمك...' : 'دور البوت...';
        renderLudo();
        if (!ludo.online && ludo.turn === 1) setTimeout(botLudoTurn, 600);
      }, 700);
      return;
    }
    ludo.msg = `رميت ${d}! اضغط على القطعة المضيئة`;
    renderLudo();
  }

  function botLudoTurn() {
    if (activeGame !== 'ludo' || ludo.winner !== null || ludo.online || ludo.turn !== 1) return;
    const d = Math.floor(Math.random() * 6) + 1;
    ludo.dice = d;
    const mov = ludoMovable(1, d);
    if (mov.length === 0) {
      ludo.turn = 0;
      ludo.msg = `رمى البوت ${d} (لا حركة) — دورك!`;
      renderLudo();
      return;
    }
    let pick = mov[0];
    for (const t of mov) {
      const cur = ludo.tokens[1][t];
      const nxt = cur === -1 ? 0 : cur + d;
      if (nxt <= 31) {
        const sq = ludoLoopIdx(1, nxt);
        if (!LUDO_SAFE.has(sq) && ludo.tokens[0].some(s => s >= 0 && s <= 31 && ludoLoopIdx(0, s) === sq)) { pick = t; break; }
      }
      if (cur === -1 && d === 6) pick = t;
    }
    applyLudoMove(1, pick, d, true);
  }

  function moveLudo(idx) {
    if (ludo.winner !== null || !ludo.rolled || ludo.turn !== ludo.mySeat) return;
    if (!ludo.movable.includes(idx)) return;
    if (ludo.online && onlineRoom) {
      sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'move', player: ludo.mySeat, tIdx: idx, dice: ludo.dice } });
    }
    applyLudoMove(ludo.mySeat, idx, ludo.dice, false);
  }

  function applyLudoMove(p, idx, dice, fromRemote) {
    const cur = ludo.tokens[p][idx];
    const nxt = cur === -1 ? 0 : cur + dice;
    ludo.tokens[p][idx] = nxt;
    let captured = false;
    if (nxt <= 31) {
      const sq = ludoLoopIdx(p, nxt);
      if (!LUDO_SAFE.has(sq)) {
        const opp = 1 - p;
        ludo.tokens[opp].forEach((os, oi) => {
          if (os >= 0 && os <= 31 && ludoLoopIdx(opp, os) === sq) { ludo.tokens[opp][oi] = -1; captured = true; }
        });
      }
    }
    ludo.rolled = false;
    ludo.movable = [];
    if (ludo.tokens[p].every(s => s === 35)) {
      ludo.winner = p;
      ludo.msg = p === ludo.mySeat ? '🏆 مبروك! كسبت الجولة!' : 'فاز الخصم هذه المرة!';
      if (p === ludo.mySeat) onWin();
      renderLudo();
      return;
    }
    const extra = dice === 6 || captured || nxt === 35;
    if (extra) {
      ludo.msg = `${captured ? 'أكلت قطعة! 🔥' : 'دور إضافي! 🎉'} لـ ${p === ludo.mySeat ? 'ك' : ludoPeerName(p)}`;
      renderLudo();
      if (!ludo.online && p === 1) setTimeout(botLudoTurn, 650);
    } else {
      ludo.turn = 1 - p;
      ludo.msg = ludo.turn === ludo.mySeat ? 'دورك! ارمي النرد 🎲' : `دور ${ludoPeerName(ludo.turn)}...`;
      renderLudo();
      if (!ludo.online && ludo.turn === 1) setTimeout(botLudoTurn, 650);
    }
  }

  function resetLudo() {
    initLudo(ludo.online);
    if (ludo.online && onlineRoom) sendWs({ type: 'game:event', roomId: onlineRoom.id, event: { kind: 'reset' } });
  }

  function renderLudo() {
    const stage = document.getElementById('game-stage');
    const occ = {};
    [0, 1].forEach(p => ludo.tokens[p].forEach((s, i) => {
      if (s === 35) return;
      const k = ludoCoord(p, i, s).join(',');
      if (!occ[k]) occ[k] = [];
      occ[k].push({ p, i });
    }));
    const loopMap = new Map(LUDO_LOOP.map((c, i) => [c.join(','), i]));
    const h0 = new Set(LUDO_HOME[0].slice(0, 3).map(c => c.join(',')));
    const h1 = new Set(LUDO_HOME[1].slice(0, 3).map(c => c.join(',')));
    const dots = { 1: '⚀', 2: '⚁', 3: '⚂', 4: '⚃', 5: '⚄', 6: '⚅' };

    let cells = '';
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        const k = `${r},${c}`;
        let bg = 'var(--card-soft)', extra = '', mark = '';
        if (r === 4 && c === 4) { bg = 'linear-gradient(135deg,#0f766e 50%,#be123c 50%)'; mark = '🏁'; }
        else if (r >= 6 && c <= 2) bg = 'rgba(15,118,110,0.16)';
        else if (r <= 2 && c >= 6) bg = 'rgba(190,18,60,0.16)';
        else if ((r <= 2 && c <= 2) || (r >= 6 && c >= 6)) bg = 'transparent';
        else if (h0.has(k)) bg = 'rgba(15,118,110,0.3)';
        else if (h1.has(k)) bg = 'rgba(190,18,60,0.3)';
        else if (loopMap.has(k)) {
          const li = loopMap.get(k);
          if (li === 0) { bg = 'rgba(15,118,110,0.45)'; mark = '★'; }
          else if (li === 16) { bg = 'rgba(190,18,60,0.45)'; mark = '★'; }
          else if (LUDO_SAFE.has(li)) { bg = 'var(--card)'; extra = 'border:1px solid #f59e0b;'; mark = '★'; }
          else { bg = 'var(--card)'; extra = 'border:1px solid var(--border);'; }
        }
        const toks = occ[k] || [];
        let inner = mark;
        if (toks.length === 1) {
          const t = toks[0];
          const mov = ludo.turn === ludo.mySeat && t.p === ludo.mySeat && ludo.rolled && ludo.movable.includes(t.i);
          inner = `<div onclick="${mov ? `LammaGames._moveLudo(${t.i})` : ''}" class="ludo-token ${mov ? 'movable' : ''}" style="background:${LUDO_COLOR[t.p]}">${t.p === 0 ? 'أ' : 'ب'}</div>`;
        } else if (toks.length > 1) {
          inner = `<div style="display:flex;gap:2px;">${toks.map(t => {
            const mov = ludo.turn === ludo.mySeat && t.p === ludo.mySeat && ludo.rolled && ludo.movable.includes(t.i);
            return `<div onclick="${mov ? `LammaGames._moveLudo(${t.i})` : ''}" style="width:12px;height:12px;border-radius:999px;background:${LUDO_COLOR[t.p]};border:1px solid #fff;${mov ? 'outline:2px solid #facc15;cursor:pointer;' : ''}"></div>`;
          }).join('')}</div>`;
        }
        cells += `<div class="ludo-cell" style="background:${bg};${extra}">${inner}</div>`;
      }
    }

    stage.innerHTML = `
      <div class="card col" style="gap:10px;">
        <div class="row-between" style="font-size:12px;font-weight:700;">
          <span style="color:#0f766e;">● ${ludo.mySeat === 0 ? 'أنت' : ludoPeerName(0)} (${ludo.tokens[0].filter(s=>s===35).length}/2)</span>
          <span style="color:#be123c;">● ${ludo.mySeat === 1 ? 'أنت' : ludoPeerName(1)} (${ludo.tokens[1].filter(s=>s===35).length}/2)</span>
        </div>
        <div class="stat-box" style="text-align:center;font-weight:700;font-size:12px;">${escapeHtml(ludo.msg)}</div>
        <div class="ludo-grid">${cells}</div>
        <div class="row-between">
          <div class="row">
            <div class="stat-box" style="width:46px;height:46px;display:flex;align-items:center;justify-content:center;font-size:28px;">${dots[ludo.dice] || '🎲'}</div>
            <div class="col" style="gap:0;">
              <strong class="tabular">النرد: ${ludo.dice || '-'}</strong>
              <span class="muted">6 = خروج + دور إضافي</span>
            </div>
          </div>
          ${ludo.winner !== null
            ? `<button class="btn-primary" onclick="LammaGames._resetLudo()">جولة جديدة 🔄</button>`
            : `<button class="btn-primary" ${(ludo.turn !== ludo.mySeat || ludo.rolled) ? 'disabled' : ''} onclick="LammaGames._rollLudo()">ارمي النرد 🎲</button>`}
        </div>
      </div>
    `;
  }

  // ==================== 4. BASRA (52 CARDS) ====================
  const SUITS = [
    { sym: '♥', cls: 'suit-red', id: 'H' }, { sym: '♦', cls: 'suit-red', id: 'D' },
    { sym: '♣', cls: 'suit-black', id: 'C' }, { sym: '♠', cls: 'suit-black', id: 'S' }
  ];
  const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'].map((label, i) => ({ label, val: i + 1 }));
  let basra = null;

  function initBasra() {
    const deck = [];
    for (const s of SUITS) for (const r of RANKS) deck.push({ label: r.label, val: r.val, suit: s.sym, suitId: s.id, cls: s.cls });
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    const table = [];
    while (table.length < 4) {
      const c = deck.pop();
      if (c.label === 'J' || (c.label === '7' && c.suitId === 'D')) deck.unshift(c);
      else table.push(c);
    }
    basra = {
      deck, table,
      hand: [deck.pop(), deck.pop(), deck.pop(), deck.pop()],
      oppHand: [deck.pop(), deck.pop(), deck.pop(), deck.pop()],
      captured: [0, 0], basras: [0, 0], lastCap: -1, turn: 0, over: false,
      msg: 'اختر ورقة من يدك للعب!'
    };
    renderBasra();
  }

  function findBasraCaps(card, table) {
    if (!table.length) return [];
    if (card.label === 'J' || (card.label === '7' && card.suitId === 'D')) return table.map((_, i) => i);
    if (card.val >= 12) return table.map((c, i) => c.val === card.val ? i : -1).filter(i => i >= 0);
    const nums = table.map((c, i) => c.val <= card.val ? { i, val: c.val } : null).filter(Boolean);
    if (!nums.length) return [];
    if (nums.length <= 12) {
      const subs = [];
      for (let m = 1; m < (1 << nums.length); m++) {
        let sum = 0;
        for (let b = 0; b < nums.length; b++) if (m & (1 << b)) sum += nums[b].val;
        if (sum === card.val) subs.push(m);
      }
      let best = 0, bestCnt = 0;
      const bits = n => { let c = 0; while (n) { c += n & 1; n >>= 1; } return c; };
      const dfs = (pos, used) => {
        const cnt = bits(used);
        if (cnt > bestCnt) { bestCnt = cnt; best = used; }
        for (let s = pos; s < subs.length; s++) if ((subs[s] & used) === 0) dfs(s + 1, used | subs[s]);
      };
      if (subs.length <= 26) dfs(0, 0);
      else for (const m of subs) if ((m & best) === 0) best |= m;
      const out = [];
      for (let b = 0; b < nums.length; b++) if (best & (1 << b)) out.push(nums[b].i);
      return out;
    }
    return nums.filter(x => x.val === card.val).map(x => x.i);
  }

  function playBasra(player, idx) {
    if (basra.over || basra.turn !== player) return;
    const arr = player === 0 ? basra.hand : basra.oppHand;
    const card = arr.splice(idx, 1)[0];
    const caps = findBasraCaps(card, basra.table);
    const spec = card.label === 'J' || (card.label === '7' && card.suitId === 'D');
    if (caps.length > 0) {
      const set = new Set(caps);
      basra.table = basra.table.filter((_, i) => !set.has(i));
      basra.captured[player] += caps.length + 1;
      basra.lastCap = player;
      if (basra.table.length === 0 && !spec) {
        basra.basras[player] += 1;
        basra.msg = `${player === 0 ? 'أنت' : 'الخصم'} عمل بصرة! (+10) 🔥`;
        if (player === 0) toast('بصرة!! 🔥');
      } else basra.msg = `${player === 0 ? 'أنت' : 'الخصم'} أخذ ${caps.length} ورقات بـ ${card.label}${card.suit}`;
    } else {
      basra.table.push(card);
      basra.msg = `${player === 0 ? 'أنت' : 'الخصم'} رمى ${card.label}${card.suit}`;
    }

    if (basra.hand.length === 0 && basra.oppHand.length === 0) {
      if (basra.deck.length >= 8) {
        for (let i = 0; i < 4; i++) { basra.hand.push(basra.deck.pop()); basra.oppHand.push(basra.deck.pop()); }
      } else {
        if (basra.table.length && basra.lastCap >= 0) { basra.captured[basra.lastCap] += basra.table.length; basra.table = []; }
        basra.over = true;
        const s0 = basra.basras[0] * 10 + (basra.captured[0] > basra.captured[1] ? 30 : 0);
        const s1 = basra.basras[1] * 10 + (basra.captured[1] > basra.captured[0] ? 30 : 0);
        if (s0 > s1) { onWin(); toast('🏆 فزت بالبصرة!'); }
        renderBasra();
        return;
      }
    }
    basra.turn = 1 - player;
    renderBasra();
    if (basra.turn === 1 && !basra.over) {
      setTimeout(() => {
        if (activeGame !== 'cards' || basra.over || basra.turn !== 1) return;
        let pick = 0, bestSc = -1;
        basra.oppHand.forEach((c, i) => {
          const cs = findBasraCaps(c, basra.table);
          const sp = c.label === 'J' || (c.label === '7' && c.suitId === 'D');
          const sc = cs.length * 10 + (cs.length > 0 && cs.length === basra.table.length && !sp ? 40 : 0) - (sp && basra.table.length <= 1 ? 15 : 0);
          if (sc > bestSc) { bestSc = sc; pick = i; }
        });
        playBasra(1, pick);
      }, 650);
    }
  }

  function cardHtml(c, fn, playable) {
    return `<button class="playing-card ${c.cls} ${playable ? 'playable' : ''}" ${fn ? `onclick="${fn}"` : 'disabled'}>
      <span style="width:100%;text-align:right;font-size:12px;line-height:1;">${c.label}${c.suit}</span>
      <span style="font-size:22px;line-height:1;">${c.suit}</span>
      <span style="width:100%;text-align:left;font-size:12px;line-height:1;transform:rotate(180deg);">${c.label}${c.suit}</span>
    </button>`;
  }

  function renderBasra() {
    const stage = document.getElementById('game-stage');
    const s0 = basra.basras[0] * 10 + (basra.captured[0] > basra.captured[1] ? 30 : 0);
    const s1 = basra.basras[1] * 10 + (basra.captured[1] > basra.captured[0] ? 30 : 0);
    stage.innerHTML = `
      <div class="card col" style="gap:10px;">
        <div class="row-between tabular" style="font-size:12px;font-weight:700;">
          <span class="post-tag">أنت: ${basra.captured[0]} • ${basra.basras[0]} بصرة</span>
          <span class="post-tag">الخصم: ${basra.captured[1]} • ${basra.basras[1]} بصرة</span>
        </div>
        <div style="text-align:center;" class="muted">المتبقي في الورق: <strong class="tabular">${basra.deck.length}</strong></div>
        <div class="row" style="justify-content:center;gap:6px;">
          ${basra.oppHand.map(() => `<div class="playing-card card-back">ل</div>`).join('')}
        </div>
        <div class="basra-table">
          <div style="color:#fff;font-size:12px;font-weight:700;text-align:center;">${escapeHtml(basra.msg)}</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;">
            ${basra.table.map(c => cardHtml(c, '', false)).join('')}
            ${basra.table.length === 0 ? `<span style="color:#d1fae5;font-size:12px;padding:18px 0;">الأرض فاضية!</span>` : ''}
          </div>
        </div>
        ${basra.over ? `
          <div class="stat-box col" style="text-align:center;gap:8px;">
            <strong>${s0 > s1 ? '🏆 فزت!' : s0 === s1 ? '🤝 تعادل!' : 'فاز الخصم'}</strong>
            <span class="tabular">نقاطك: ${s0} — نقاط الخصم: ${s1}</span>
            <button class="btn-primary" onclick="LammaGames._initBasra()">جولة جديدة 🔄</button>
          </div>
        ` : `
          <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center;">
            ${basra.hand.map((c, i) => cardHtml(c, basra.turn === 0 ? `LammaGames._playBasra(0,${i})` : '', basra.turn === 0)).join('')}
          </div>
        `}
      </div>
    `;
  }

  return {
    configure, setUserId, getActiveGame, open, close, onRoomUpdate, onGameEvent,
    _setXOMode: setXOMode, _playXO: playXO, _resetXO: resetXO,
    _initTrivia: initTrivia, _answerTrivia: answerTrivia, _nextTrivia: nextTrivia,
    _rollLudo: rollLudo, _moveLudo: moveLudo, _resetLudo: resetLudo,
    _initBasra: initBasra, _playBasra: playBasra
  };
})();
