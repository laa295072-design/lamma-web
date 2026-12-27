/* Lamma Web App — Real-Time Chat, WebRTC Voice/Video Calls, Social Feed & Stories */
(function () {
  'use strict';

  const PROFILE_KEY = 'lamma_web_profile_v1';
  const THEME_KEY = 'lamma_web_theme_v1';
  const WINS_KEY = 'lamma_web_wins_v1';
  const AVATAR_COLORS = ['#0f766e', '#be123c', '#b45309', '#1d4ed8', '#047857', '#6d28d9'];
  const POST_TAGS = ['', '🎲 تحدي لودو', '🃏 بصرة', '🧠 ثقافة عامة', '☕ يوميات', '📸 صورة'];
  const GAME_TITLES = { xo: 'إكس أو (X-O)', ludo: 'لودو سريعة', trivia: 'أسئلة عامة', cards: 'كوتشينة (بصرة)' };

  let profile = loadProfile();
  let ws = null;
  let wsReconnectTimer = null;
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

  let onlineUsers = [];
  let messagesByRoom = { group: [] };
  let unreadByRoom = {};
  let posts = [];
  let stories = [];
  let calls = [];
  let wins = Number(localStorage.getItem(WINS_KEY) || 0);

  let currentTab = 'chats';
  let activeChatTarget = null; // 'group' or userId
  let pendingPostImage = null;
  let tagIndex = 0;
  let activeCommentPostId = null;
  let selectedStoryEmoji = '✨';
  let typingTimeout = null;
  let peerTypingTimers = {};

  // Voice recording state
  let mediaRecorder = null;
  let audioChunks = [];
  let recStartedAt = 0;

  // WebRTC call state
  let pc = null;
  let localStream = null;
  let activeCall = null; // { peerId, peerName, peerShort, peerColor, callType, dir, timer, seconds, muted, camOff, facingMode }
  let pendingIncomingOffer = null;
  let ringInterval = null;
  let audioCtx = null;

  // ==================== HELPERS ====================
  function $(id) { return document.getElementById(id); }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function showToast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function formatTime(ts) {
    const d = new Date(ts || Date.now());
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function dmRoomId(a, b) {
    return 'dm:' + [String(a), String(b)].sort().join('__');
  }

  function roomIdForTarget(targetId) {
    if (targetId === 'group') return 'group';
    return dmRoomId(profile.id, targetId);
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && p.id && p.name) return p;
      }
    } catch (_) {}
    return null;
  }

  function saveProfile(p) {
    profile = p;
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (_) {}
    const ch = Array.from(p.name)[0] || 'ض';
    $('btn-profile').textContent = ch;
    $('btn-profile').style.background = p.color;
    $('composer-avatar').textContent = ch;
    $('composer-avatar').style.background = p.color;
    LammaGames.setUserId(p.id);
  }

  function compressImage(file, maxSide = 960, quality = 0.78) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => resolve(reader.result);
        img.onload = () => {
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  window.closeModal = function (id) { $(id).classList.add('hidden'); };
  function openModal(id) { $(id).classList.remove('hidden'); }

  // ==================== WEBSOCKET ====================
  function setConnStatus(state) {
    const dot = $('conn-dot');
    const txt = $('conn-text');
    dot.className = 'conn-dot ' + state;
    txt.textContent = state === 'online' ? 'متصل مباشر' : state === 'offline' ? 'غير متصل — إعادة محاولة' : 'جاري الاتصال...';
  }

  function sendWs(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function connectWs() {
    if (!profile) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}`);

    ws.onopen = () => {
      sendWs({ type: 'auth', userId: profile.id, name: profile.name, color: profile.color });
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      handleServerEvent(msg);
    };

    ws.onclose = () => {
      setConnStatus('offline');
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = setTimeout(connectWs, 2500);
    };
  }

  async function syncInitialState() {
    if (!profile) return;
    try {
      const res = await fetch(`/api/state?userId=${encodeURIComponent(profile.id)}`);
      const data = await res.json();
      onlineUsers = data.onlineUsers || [];
      messagesByRoom = Object.assign({ group: [] }, data.messages || {});
      posts = data.posts || [];
      stories = data.stories || [];
      calls = data.calls || [];
      renderAll();
    } catch (_) {}
  }

  function handleServerEvent(msg) {
    switch (msg.type) {
      case 'auth:ok':
        if (Array.isArray(msg.iceServers)) iceServers = msg.iceServers;
        setConnStatus('online');
        syncInitialState();
        break;
      case 'presence':
        onlineUsers = msg.users || [];
        renderChatList();
        renderCalls();
        if (activeChatTarget && activeChatTarget !== 'group') {
          const peer = onlineUsers.find(u => u.id === activeChatTarget);
          $('room-status').textContent = peer ? (peer.inCall ? 'في مكالمة حالياً' : 'متصل الآن') : 'غير متصل حالياً';
        }
        break;
      case 'chat:message': {
        const m = msg.message;
        if (!messagesByRoom[m.roomId]) messagesByRoom[m.roomId] = [];
        if (!messagesByRoom[m.roomId].some(x => x.id === m.id)) {
          messagesByRoom[m.roomId].push(m);
        }
        const activeRoom = activeChatTarget ? roomIdForTarget(activeChatTarget) : null;
        if (currentTab === 'chats' && activeRoom === m.roomId) {
          renderRoomMessages();
        } else if (m.fromId !== profile.id) {
          unreadByRoom[m.roomId] = (unreadByRoom[m.roomId] || 0) + 1;
          updateUnreadBadge();
          showToast(`💬 ${m.fromName}: ${m.type === 'text' ? m.text.slice(0, 35) : m.type === 'game' ? 'دعوة لعبة 🎮' : m.type === 'image' ? 'صورة' : 'رسالة صوتية'}`);
        }
        renderChatList();
        break;
      }
      case 'chat:typing': {
        const activeRoom = activeChatTarget ? roomIdForTarget(activeChatTarget) : null;
        if (activeRoom !== msg.roomId) break;
        const bar = $('typing-bar');
        if (msg.active) {
          bar.textContent = `${msg.fromName} يكتب الآن...`;
          bar.classList.remove('hidden');
          clearTimeout(peerTypingTimers[msg.roomId]);
          peerTypingTimers[msg.roomId] = setTimeout(() => bar.classList.add('hidden'), 2800);
        } else {
          bar.classList.add('hidden');
        }
        break;
      }
      case 'post:new':
        if (!posts.some(p => p.id === msg.post.id)) posts.unshift(msg.post);
        renderFeed();
        break;
      case 'post:updated': {
        const i = posts.findIndex(p => p.id === msg.post.id);
        if (i >= 0) posts[i] = msg.post;
        renderFeed();
        if (activeCommentPostId === msg.post.id) renderComments();
        break;
      }
      case 'story:new':
        if (!stories.some(s => s.id === msg.story.id)) stories.unshift(msg.story);
        renderStories();
        break;
      case 'call:logged':
        if (!calls.some(c => c.id === msg.record.id)) calls.unshift(msg.record);
        renderCalls();
        break;
      case 'call:offer':
        handleIncomingOffer(msg);
        break;
      case 'call:answer':
        handleIncomingAnswer(msg);
        break;
      case 'call:ice':
        handleRemoteIce(msg);
        break;
      case 'call:reject':
        showToast('تم رفض المكالمة');
        cleanupCall();
        break;
      case 'call:hangup':
        showToast('انتهت المكالمة');
        cleanupCall();
        break;
      case 'call:busy':
        showToast(`${msg.name} في مكالمة أخرى حالياً`);
        cleanupCall();
        break;
      case 'call:unavailable':
        showToast(msg.reason || 'المستخدم غير متصل');
        cleanupCall();
        break;
      case 'game:room':
        LammaGames.onRoomUpdate(msg.room);
        break;
      case 'game:event':
        LammaGames.onGameEvent(msg.roomId, msg.fromId, msg.event);
        break;
      case 'error':
        showToast(msg.message || 'حدث خطأ');
        break;
    }
  }

  // ==================== AUTH MODAL ====================
  function openAuthModal(prefill = false) {
    let chosenColor = profile?.color || AVATAR_COLORS[0];
    $('auth-name-input').value = prefill && profile ? profile.name : '';
    const wrap = $('auth-colors');
    wrap.innerHTML = AVATAR_COLORS.map(c => `<button type="button" class="color-swatch ${c === chosenColor ? 'selected' : ''}" style="background:${c};" data-c="${c}"></button>`).join('');
    wrap.querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        chosenColor = btn.dataset.c;
        wrap.querySelectorAll('button').forEach(b => b.classList.toggle('selected', b === btn));
      };
    });
    $('btn-auth-submit').onclick = () => {
      const name = $('auth-name-input').value.trim();
      if (!name) { showToast('من فضلك اكتب اسمك أولاً'); return; }
      const p = {
        id: profile?.id || ('u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)),
        name,
        color: chosenColor
      };
      saveProfile(p);
      closeModal('auth-modal');
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendWs({ type: 'auth', userId: p.id, name: p.name, color: p.color });
      } else {
        connectWs();
      }
      showToast(`أهلاً بك يا ${p.name}! 🎉`);
    };
    openModal('auth-modal');
  }

  // ==================== TABS & NAVIGATION ====================
  function switchTab(tab) {
    currentTab = tab;
    ['chats', 'games', 'feed', 'calls'].forEach(t => {
      $('tab-' + t).classList.toggle('hidden', t !== tab);
    });
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    if (tab === 'chats') renderChatList();
    if (tab === 'feed') renderFeed();
    if (tab === 'calls') renderCalls();
    if (tab === 'games') $('games-wins-count').textContent = wins;
  }

  function updateUnreadBadge() {
    const total = Object.values(unreadByRoom).reduce((a, b) => a + (b || 0), 0);
    const b = $('nav-unread-badge');
    if (total > 0) { b.textContent = total; b.classList.remove('hidden'); }
    else b.classList.add('hidden');
  }

  function renderAll() {
    renderChatList();
    renderFeed();
    renderCalls();
    $('games-wins-count').textContent = wins;
  }

  // ==================== CHATS ====================
  function otherOnlineUsers() {
    return onlineUsers.filter(u => !profile || u.id !== profile.id);
  }

  function renderChatList() {
    const q = ($('chat-search').value || '').trim().toLowerCase();
    const others = otherOnlineUsers();
    $('online-count').textContent = others.length;

    $('online-strip').innerHTML = others.length === 0
      ? `<span class="muted" style="padding:6px;">لا يوجد أصدقاء آخرون متصلون بعد — اضغط "مشاركة" وافتح الرابط على جهاز تاني!</span>`
      : others.map(u => `
        <button class="story-chip" onclick="window.__openChat('${u.id}')">
          <div class="avatar" style="background:${u.color};">
            ${escapeHtml(u.short)}
            <span class="online-dot ${u.inCall ? 'busy' : ''}"></span>
          </div>
          <span>${escapeHtml(u.name.split(' ')[0])}</span>
        </button>
      `).join('');

    const items = [
      { id: 'group', name: 'الشلة العامة 🎉', short: 'ش', color: '#0f766e', online: true, roomId: 'group' },
      ...others.map(u => ({ ...u, roomId: dmRoomId(profile?.id || '', u.id) }))
    ].filter(x => !q || x.name.toLowerCase().includes(q));

    $('conversations-list').innerHTML = items.map(item => {
      const list = messagesByRoom[item.roomId] || [];
      const last = list[list.length - 1];
      const preview = !last ? 'ابدأ المحادثة الآن'
        : last.type === 'game' ? `🎮 دعوة لعبة: ${GAME_TITLES[last.game] || ''}`
        : last.type === 'image' ? '🖼️ صورة'
        : last.type === 'voice' ? '🎤 رسالة صوتية'
        : `${last.fromName ? last.fromName + ': ' : ''}${last.text}`;
      const unread = unreadByRoom[item.roomId] || 0;
      return `
        <button class="list-item" onclick="window.__openChat('${item.id}')">
          <div class="row grow">
            <div class="avatar" style="background:${item.color};">
              ${escapeHtml(item.short)}
              ${item.online ? `<span class="online-dot ${item.inCall ? 'busy' : ''}"></span>` : ''}
            </div>
            <div class="col grow">
              <strong class="truncate">${escapeHtml(item.name)}</strong>
              <span class="muted truncate">${escapeHtml(preview)}</span>
            </div>
          </div>
          <div class="col" style="align-items:flex-end;flex-shrink:0;">
            <span class="muted tabular">${last ? formatTime(last.ts) : ''}</span>
            ${unread > 0 ? `<span class="badge">${unread}</span>` : ''}
          </div>
        </button>
      `;
    }).join('');
  }

  window.__openChat = function (targetId) {
    activeChatTarget = targetId;
    const roomId = roomIdForTarget(targetId);
    unreadByRoom[roomId] = 0;
    updateUnreadBadge();
    $('chat-list-view').classList.add('hidden');
    $('chat-room-view').classList.remove('hidden');

    if (targetId === 'group') {
      $('room-name').textContent = 'الشلة العامة 🎉';
      $('room-avatar').textContent = 'ش';
      $('room-avatar').style.background = '#0f766e';
      $('room-status').textContent = `${onlineUsers.length} متصلين الآن`;
      $('btn-room-audio').classList.add('hidden');
      $('btn-room-video').classList.add('hidden');
    } else {
      const peer = onlineUsers.find(u => u.id === targetId);
      $('room-name').textContent = peer ? peer.name : 'صديق';
      $('room-avatar').textContent = peer ? peer.short : 'ص';
      $('room-avatar').style.background = peer ? peer.color : '#64748b';
      $('room-status').textContent = peer ? (peer.inCall ? 'في مكالمة حالياً' : 'متصل الآن') : 'غير متصل حالياً';
      $('btn-room-audio').classList.remove('hidden');
      $('btn-room-video').classList.remove('hidden');
    }
    renderRoomMessages();
  };

  function closeChatRoom() {
    activeChatTarget = null;
    $('chat-room-view').classList.add('hidden');
    $('chat-list-view').classList.remove('hidden');
    $('typing-bar').classList.add('hidden');
    renderChatList();
  }

  function renderRoomMessages() {
    if (!activeChatTarget) return;
    const roomId = roomIdForTarget(activeChatTarget);
    const list = messagesByRoom[roomId] || [];
    const area = $('room-messages');
    area.innerHTML = list.map(m => {
      const isMe = profile && m.fromId === profile.id;
      const cls = isMe ? 'me' : 'other';
      const senderTag = (activeChatTarget === 'group' && !isMe)
        ? `<div class="bubble-sender" style="color:${escapeHtml(m.fromColor || '#0f766e')};">${escapeHtml(m.fromName)}</div>`
        : '';

      if (m.type === 'game') {
        return `
          <div class="msg-row ${cls}">
            <div class="game-invite-card">
              ${senderTag}
              <strong style="font-size:13px;">🎮 تحدي: ${escapeHtml(GAME_TITLES[m.game] || m.game)}</strong>
              <span class="muted">${escapeHtml(m.text || 'اضغط للانضمام للعب')}</span>
              <button class="btn-primary" onclick="window.__joinGame('${escapeHtml(m.game)}','${escapeHtml(m.gameRoomId || '')}')">انضم للعب الآن</button>
              <div class="bubble-time">${formatTime(m.ts)}</div>
            </div>
          </div>
        `;
      }
      if (m.type === 'image') {
        return `<div class="msg-row ${cls}"><div class="bubble">${senderTag}<img class="bubble-img" src="${m.src}" alt="صورة" /><div class="bubble-time">${formatTime(m.ts)}</div></div></div>`;
      }
      if (m.type === 'voice') {
        return `<div class="msg-row ${cls}"><div class="bubble">${senderTag}<audio class="bubble-audio" controls src="${m.src}"></audio><div class="bubble-time">${formatTime(m.ts)}</div></div></div>`;
      }
      return `<div class="msg-row ${cls}"><div class="bubble">${senderTag}<div>${escapeHtml(m.text)}</div><div class="bubble-time">${formatTime(m.ts)}</div></div></div>`;
    }).join('');
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  }

  function sendChatText() {
    if (!activeChatTarget) return;
    const inp = $('chat-message-input');
    const text = inp.value.trim();
    if (!text) return;
    inp.value = '';
    sendWs({ type: 'chat:send', targetId: activeChatTarget, kind: 'text', text });
    sendWs({ type: 'chat:typing', targetId: activeChatTarget, active: false });
  }

  async function toggleVoiceRecord() {
    const btn = $('btn-record-voice');
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.stop();
      btn.classList.remove('recording');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast('المتصفح لا يدعم تسجيل الصوت على هذا الاتصال (يحتاج HTTPS)');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      mediaRecorder = new MediaRecorder(stream);
      recStartedAt = Date.now();
      mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          sendWs({
            type: 'chat:send',
            targetId: activeChatTarget,
            kind: 'voice',
            src: reader.result,
            duration: Math.max(1, Math.round((Date.now() - recStartedAt) / 1000))
          });
        };
        reader.readAsDataURL(blob);
      };
      mediaRecorder.start();
      btn.classList.add('recording');
      showToast('جاري التسجيل... اضغط الميكروفون مرة أخرى للإرسال');
    } catch (_) {
      showToast('تعذّر الوصول للميكروفون — تأكد من إذن المتصفح و HTTPS');
    }
  }

  window.inviteFriendToGame = function (game) {
    closeModal('game-invite-modal');
    if (game === 'cards') {
      switchTab('games');
      LammaGames.open('cards');
      return;
    }
    const targetId = activeChatTarget && activeChatTarget !== 'group' ? activeChatTarget : otherOnlineUsers()[0]?.id;
    if (!targetId) {
      switchTab('games');
      LammaGames.open(game);
      showToast('لا يوجد صديق متصل الآن — تم فتح اللعب الفردي');
      return;
    }
    sendWs({ type: 'game:create', game, targetId });
    switchTab('games');
    showToast('تم إنشاء الغرفة وإرسال الدعوة! 🎮');
  };

  window.__joinGame = function (game, roomId) {
    switchTab('games');
    if (roomId && game !== 'cards') {
      sendWs({ type: 'game:join', roomId });
    } else {
      LammaGames.open(game);
    }
  };

  // ==================== FEED & STORIES ====================
  function renderStories() {
    const strip = $('stories-strip');
    const addBtn = `
      <button class="story-chip" onclick="window.__openStoryAdd()">
        <div class="story-ring add"><div class="story-ring-inner" style="background:var(--card-soft);color:var(--fg);">+</div></div>
        <span>قصتك</span>
      </button>
    `;
    strip.innerHTML = addBtn + stories.map(s => `
      <button class="story-chip" onclick="window.__viewStory('${s.id}')">
        <div class="story-ring"><div class="story-ring-inner" style="background:${escapeHtml(s.authorColor || '#0f766e')};">${escapeHtml(s.authorShort || 'ل')}</div></div>
        <span>${escapeHtml((s.authorName || '').split(' ')[0])}</span>
      </button>
    `).join('');
  }

  window.__openStoryAdd = () => openModal('story-add-modal');
  window.__viewStory = (id) => {
    const s = stories.find(x => x.id === id);
    if (!s) return;
    $('story-view-card').style.background = s.bg || 'linear-gradient(135deg,#0f766e,#111827)';
    $('story-view-avatar').textContent = s.authorShort || 'ل';
    $('story-view-avatar').style.background = s.authorColor || '#0f766e';
    $('story-view-name').textContent = s.authorName || 'لَمّة';
    $('story-view-time').textContent = formatTime(s.ts);
    $('story-view-body').innerHTML = `<div style="font-size:52px;margin-bottom:12px;">${escapeHtml(s.emoji || '✨')}</div><p style="font-size:19px;font-weight:800;margin:0;line-height:1.5;">${escapeHtml(s.text)}</p>`;
    openModal('story-view-modal');
  };

  function renderFeed() {
    renderStories();
    const list = $('feed-posts-list');
    list.innerHTML = posts.map(p => {
      const liked = profile && Array.isArray(p.likes) && p.likes.includes(profile.id);
      const poster = p.posterType === 'welcome'
        ? `<div style="border-radius:14px;padding:24px 16px;text-align:center;color:#fff;background:linear-gradient(135deg,#0f766e,#115e59);">
            <div style="font-size:32px;margin-bottom:6px;">💬 📞 🎲 🃏</div>
            <div style="font-size:18px;font-weight:800;">لَمّة — كل اللي بتحبه في مكان واحد</div>
          </div>` : '';
      return `
        <article class="post-card">
          <div class="row-between">
            <div class="row grow">
              <div class="avatar sm" style="background:${escapeHtml(p.authorColor || '#0f766e')};">${escapeHtml(p.authorShort || 'ل')}</div>
              <div class="col" style="gap:0;">
                <strong class="truncate">${escapeHtml(p.authorName)}</strong>
                <span class="muted">${formatTime(p.ts)}</span>
              </div>
            </div>
            ${p.tag ? `<span class="post-tag">${escapeHtml(p.tag)}</span>` : ''}
          </div>
          ${p.text ? `<p style="margin:0;white-space:pre-wrap;line-height:1.6;">${escapeHtml(p.text)}</p>` : ''}
          ${p.image ? `<img class="post-img" src="${p.image}" alt="صورة منشور" />` : ''}
          ${poster}
          <div class="post-actions">
            <div class="row" style="gap:8px;">
              <button class="action-btn ${liked ? 'liked' : ''}" onclick="window.__likePost('${p.id}')">${liked ? '❤️' : '🤍'} <span class="tabular">${(p.likes || []).length}</span></button>
              <button class="action-btn" onclick="window.__openComments('${p.id}')">💬 <span class="tabular">${(p.comments || []).length}</span></button>
            </div>
            <button class="action-btn" onclick="window.__sharePost('${p.id}')">↗️ مشاركة</button>
          </div>
        </article>
      `;
    }).join('');
  }

  window.__likePost = id => sendWs({ type: 'post:like', postId: id });
  window.__sharePost = id => {
    const p = posts.find(x => x.id === id);
    if (!p) return;
    sendWs({ type: 'chat:send', targetId: 'group', kind: 'text', text: `شوف منشور ${p.authorName}: ${(p.text || 'صورة').slice(0, 60)}` });
    showToast('تمت المشاركة في الشلة العامة ↗️');
  };
  window.__openComments = id => { activeCommentPostId = id; renderComments(); openModal('comments-modal'); };

  function renderComments() {
    const p = posts.find(x => x.id === activeCommentPostId);
    if (!p) return;
    $('comments-list').innerHTML = (p.comments || []).length === 0
      ? `<p class="muted" style="text-align:center;padding:18px 0;">لا توجد تعليقات بعد</p>`
      : p.comments.map(c => `<div class="stat-box" style="text-align:right;"><strong style="font-size:12px;">${escapeHtml(c.authorName)}</strong><div>${escapeHtml(c.text)}</div></div>`).join('');
  }

  // ==================== CALLS & REAL WEBRTC ====================
  function renderCalls() {
    const others = otherOnlineUsers();
    $('quick-call-strip').innerHTML = others.length === 0
      ? `<span class="muted" style="padding:6px;">لا يوجد مستخدم آخر متصل الآن لإجراء مكالمة</span>`
      : others.map(u => `
        <div class="stat-box col" style="align-items:center;min-width:96px;gap:6px;flex-shrink:0;">
          <div class="avatar sm" style="background:${u.color};">${escapeHtml(u.short)}</div>
          <span class="truncate" style="font-size:12px;font-weight:700;max-width:86px;">${escapeHtml(u.name.split(' ')[0])}</span>
          <div class="row" style="gap:6px;">
            <button class="icon-btn" onclick="window.__startCall('${u.id}','audio')" title="صوت">📞</button>
            <button class="icon-btn" onclick="window.__startCall('${u.id}','video')" title="فيديو">🎥</button>
          </div>
        </div>
      `).join('');

    $('calls-log-list').innerHTML = calls.length === 0
      ? `<div class="card muted" style="text-align:center;">لا توجد مكالمات مسجلة بعد</div>`
      : calls.map(c => {
        const isOut = profile && c.fromId === profile.id;
        const peerName = isOut ? c.toName : c.fromName;
        const peerId = isOut ? c.toId : c.fromId;
        const statusTxt = c.status === 'completed'
          ? `${Math.floor(c.durationSec / 60)}:${String(c.durationSec % 60).padStart(2, '0')}`
          : c.status === 'rejected' ? 'مرفوضة' : 'فائتة';
        return `
          <div class="list-item">
            <div class="col grow">
              <strong>${escapeHtml(peerName)}</strong>
              <span class="muted">${isOut ? '↗️ صادرة' : '↙️ واردة'} • ${c.callType === 'video' ? 'فيديو' : 'صوت'} • ${statusTxt} • ${formatTime(c.ts)}</span>
            </div>
            <button class="icon-btn" onclick="window.__startCall('${peerId}','${c.callType}')">${c.callType === 'video' ? '🎥' : '📞'}</button>
          </div>
        `;
      }).join('');
  }

  function startRingtone() {
    stopRingtone();
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const beep = () => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 440;
        gain.gain.value = 0.06;
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        setTimeout(() => { try { osc.stop(); } catch (_) {} }, 380);
      };
      beep();
      ringInterval = setInterval(beep, 1800);
    } catch (_) {}
  }

  function stopRingtone() {
    if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
  }

  function openCallOverlay(peerName, peerShort, peerColor, callType, incoming) {
    $('call-type-label').textContent = callType === 'video' ? 'مكالمة فيديو مباشرة (WebRTC)' : 'مكالمة صوتية مباشرة (WebRTC)';
    $('call-peer-name').textContent = peerName;
    $('call-peer-avatar').textContent = peerShort;
    $('call-peer-avatar').style.background = peerColor;
    $('call-status-label').textContent = incoming ? 'مكالمة واردة...' : 'جاري الرنين...';
    $('call-incoming-controls').classList.toggle('hidden', !incoming);
    $('call-active-controls').classList.toggle('hidden', incoming);
    $('call-video-stage').classList.toggle('hidden', callType !== 'video');
    $('call-audio-stage').classList.toggle('hidden', callType === 'video');
    $('btn-call-cam').classList.toggle('hidden', callType !== 'video');
    $('btn-call-switch-cam').classList.toggle('hidden', callType !== 'video');
    $('btn-call-mute').classList.remove('off');
    $('btn-call-cam').classList.remove('off');
    $('call-overlay').classList.remove('hidden');
  }

  function startCallTimer() {
    if (!activeCall) return;
    clearInterval(activeCall.timer);
    activeCall.seconds = 0;
    $('call-status-label').textContent = '00:00';
    activeCall.timer = setInterval(() => {
      if (!activeCall) return;
      activeCall.seconds += 1;
      const m = String(Math.floor(activeCall.seconds / 60)).padStart(2, '0');
      const s = String(activeCall.seconds % 60).padStart(2, '0');
      $('call-status-label').textContent = `${m}:${s}`;
    }, 1000);
  }

  async function acquireMedia(callType, facingMode = 'user') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('المتصفح يتطلب رابط HTTPS أو localhost لتشغيل الميكروفون والكاميرا.');
    }
    const constraints = callType === 'video'
      ? { audio: true, video: { facingMode } }
      : { audio: true, video: false };
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  function createPeerConnection(peerId) {
    const conn = new RTCPeerConnection({ iceServers });
    conn.onicecandidate = e => {
      if (e.candidate) sendWs({ type: 'call:ice', toId: peerId, candidate: e.candidate });
    };
    conn.ontrack = e => {
      const stream = e.streams[0];
      if (!stream) return;
      if (activeCall?.callType === 'video') $('remote-video').srcObject = stream;
      else $('remote-audio').srcObject = stream;
    };
    conn.onconnectionstatechange = () => {
      if (conn.connectionState === 'connected') {
        stopRingtone();
        startCallTimer();
      } else if (conn.connectionState === 'failed') {
        showToast('تعذّر ربط الاتصال المباشر — قد تحتاج شبكة أخرى أو سيرفر TURN');
      }
    };
    return conn;
  }

  window.__startCall = async function (peerId, callType) {
    if (activeCall) return;
    const peer = onlineUsers.find(u => u.id === peerId);
    if (!peer) { showToast('هذا المستخدم غير متصل حالياً'); return; }
    try {
      localStream = await acquireMedia(callType, 'user');
      activeCall = { peerId, peerName: peer.name, peerShort: peer.short, peerColor: peer.color, callType, dir: 'out', timer: null, seconds: 0, muted: false, camOff: false, facingMode: 'user' };
      openCallOverlay(peer.name, peer.short, peer.color, callType, false);
      if (callType === 'video') $('local-video').srcObject = localStream;

      pc = createPeerConnection(peerId);
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendWs({ type: 'call:offer', toId: peerId, callType, sdp: offer });
      startRingtone();
    } catch (err) {
      showToast(err.message || 'تعذّر تشغيل الميكروفون/الكاميرا');
      cleanupCall();
    }
  };

  function handleIncomingOffer(msg) {
    if (activeCall) {
      sendWs({ type: 'call:reject', toId: msg.fromId });
      return;
    }
    pendingIncomingOffer = msg;
    activeCall = {
      peerId: msg.fromId, peerName: msg.fromName, peerShort: msg.fromShort, peerColor: msg.fromColor,
      callType: msg.callType, dir: 'in', timer: null, seconds: 0, muted: false, camOff: false, facingMode: 'user'
    };
    openCallOverlay(msg.fromName, msg.fromShort, msg.fromColor, msg.callType, true);
    startRingtone();
  }

  async function acceptIncomingCall() {
    if (!pendingIncomingOffer || !activeCall) return;
    stopRingtone();
    const offer = pendingIncomingOffer;
    pendingIncomingOffer = null;
    try {
      localStream = await acquireMedia(offer.callType, 'user');
      $('call-incoming-controls').classList.add('hidden');
      $('call-active-controls').classList.remove('hidden');
      $('call-status-label').textContent = 'جاري توصيل الصوت...';
      if (offer.callType === 'video') $('local-video').srcObject = localStream;

      pc = createPeerConnection(offer.fromId);
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
      await pc.setRemoteDescription(new RTCSessionDescription(offer.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendWs({ type: 'call:answer', toId: offer.fromId, sdp: answer });
    } catch (err) {
      showToast(err.message || 'تعذّر الرد على المكالمة');
      sendWs({ type: 'call:reject', toId: offer.fromId });
      cleanupCall();
    }
  }

  function rejectIncomingCall() {
    if (activeCall) sendWs({ type: 'call:reject', toId: activeCall.peerId });
    cleanupCall();
  }

  async function handleIncomingAnswer(msg) {
    stopRingtone();
    if (!pc) return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      $('call-status-label').textContent = 'جاري توصيل الصوت...';
    } catch (_) {}
  }

  async function handleRemoteIce(msg) {
    if (!pc || !msg.candidate) return;
    try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (_) {}
  }

  function hangupCall() {
    if (activeCall) sendWs({ type: 'call:hangup', toId: activeCall.peerId });
    cleanupCall();
  }

  function cleanupCall() {
    stopRingtone();
    pendingIncomingOffer = null;
    if (activeCall?.timer) clearInterval(activeCall.timer);
    if (pc) { try { pc.close(); } catch (_) {} pc = null; }
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    $('remote-video').srcObject = null;
    $('local-video').srcObject = null;
    $('remote-audio').srcObject = null;
    $('call-overlay').classList.add('hidden');
    activeCall = null;
  }

  function toggleMute() {
    if (!localStream || !activeCall) return;
    activeCall.muted = !activeCall.muted;
    localStream.getAudioTracks().forEach(t => { t.enabled = !activeCall.muted; });
    $('btn-call-mute').classList.toggle('off', activeCall.muted);
    $('btn-call-mute').textContent = activeCall.muted ? '🔇' : '🎤';
  }

  function toggleCam() {
    if (!localStream || !activeCall) return;
    activeCall.camOff = !activeCall.camOff;
    localStream.getVideoTracks().forEach(t => { t.enabled = !activeCall.camOff; });
    $('btn-call-cam').classList.toggle('off', activeCall.camOff);
  }

  async function switchCam() {
    if (!pc || !activeCall || activeCall.callType !== 'video') return;
    activeCall.facingMode = activeCall.facingMode === 'user' ? 'environment' : 'user';
    try {
      const newStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: activeCall.facingMode } });
      const newTrack = newStream.getVideoTracks()[0];
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);
      localStream.getVideoTracks().forEach(t => t.stop());
      localStream.removeTrack(localStream.getVideoTracks()[0]);
      localStream.addTrack(newTrack);
      $('local-video').srcObject = localStream;
    } catch (_) {
      showToast('تعذّر تبديل الكاميرا على هذا الجهاز');
    }
  }

  // ==================== WIRE EVENTS & INIT ====================
  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    $('btn-theme').onclick = () => {
      const isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
      $('btn-theme').textContent = isDark ? '☀️' : '🌙';
    };

    $('btn-share-link').onclick = async () => {
      const url = location.origin;
      try {
        if (navigator.share) await navigator.share({ title: 'لَمّة', text: 'تعالى ندردش ونتصل ونلعب على لَمّة!', url });
        else { await navigator.clipboard.writeText(url); showToast('تم نسخ الرابط! شاركه مع صديقك 🔗'); }
      } catch (_) {
        showToast(url);
      }
    };

    $('btn-profile').onclick = () => openAuthModal(true);
    $('chat-search').oninput = renderChatList;
    $('btn-room-back').onclick = closeChatRoom;
    $('btn-room-game').onclick = () => openModal('game-invite-modal');
    $('btn-room-audio').onclick = () => activeChatTarget && activeChatTarget !== 'group' && window.__startCall(activeChatTarget, 'audio');
    $('btn-room-video').onclick = () => activeChatTarget && activeChatTarget !== 'group' && window.__startCall(activeChatTarget, 'video');
    $('btn-send-msg').onclick = sendChatText;
    $('btn-record-voice').onclick = toggleVoiceRecord;
    $('btn-invite-game').onclick = () => openModal('game-invite-modal');

    $('chat-message-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChatText(); });
    $('chat-message-input').addEventListener('input', () => {
      if (!activeChatTarget) return;
      sendWs({ type: 'chat:typing', targetId: activeChatTarget, active: true });
      clearTimeout(typingTimeout);
      typingTimeout = setTimeout(() => sendWs({ type: 'chat:typing', targetId: activeChatTarget, active: false }), 1600);
    });

    $('chat-image-input').onchange = async e => {
      const file = e.target.files?.[0];
      if (!file || !activeChatTarget) return;
      const src = await compressImage(file);
      sendWs({ type: 'chat:send', targetId: activeChatTarget, kind: 'image', src });
      e.target.value = '';
    };

    $('post-image-input').onchange = async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      pendingPostImage = await compressImage(file);
      $('post-image-preview').src = pendingPostImage;
      $('post-preview-wrap').classList.remove('hidden');
    };
    $('btn-clear-post-img').onclick = () => {
      pendingPostImage = null;
      $('post-image-input').value = '';
      $('post-preview-wrap').classList.add('hidden');
    };
    $('btn-post-tag').onclick = () => {
      tagIndex = (tagIndex + 1) % POST_TAGS.length;
      $('btn-post-tag').textContent = POST_TAGS[tagIndex] || '🏷️ وسم';
    };
    $('btn-publish-post').onclick = () => {
      const text = $('post-text-input').value.trim();
      if (!text && !pendingPostImage) { showToast('اكتب نصاً أو اختر صورة أولاً'); return; }
      sendWs({ type: 'post:create', text, image: pendingPostImage, tag: POST_TAGS[tagIndex] });
      $('post-text-input').value = '';
      pendingPostImage = null;
      tagIndex = 0;
      $('post-preview-wrap').classList.add('hidden');
      $('btn-post-tag').textContent = '🏷️ وسم';
      showToast('تم نشر منشورك ✅');
    };

    $('btn-submit-comment').onclick = () => {
      const text = $('comment-input').value.trim();
      if (!text || !activeCommentPostId) return;
      sendWs({ type: 'post:comment', postId: activeCommentPostId, text });
      $('comment-input').value = '';
    };
    $('comment-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-submit-comment').click(); });

    $('story-emoji-picker').querySelectorAll('button').forEach(btn => {
      btn.onclick = () => {
        selectedStoryEmoji = btn.dataset.emoji;
        $('story-emoji-picker').querySelectorAll('button').forEach(b => b.style.borderColor = b === btn ? 'var(--primary)' : 'var(--border)');
      };
    });
    $('btn-publish-story').onclick = () => {
      const text = $('story-text-input').value.trim();
      if (!text) { showToast('اكتب نص القصة أولاً'); return; }
      sendWs({ type: 'story:create', text, emoji: selectedStoryEmoji });
      $('story-text-input').value = '';
      closeModal('story-add-modal');
      showToast('تم نشر قصتك ✨');
    };

    $('btn-call-accept').onclick = acceptIncomingCall;
    $('btn-call-reject').onclick = rejectIncomingCall;
    $('btn-call-hangup').onclick = hangupCall;
    $('btn-call-mute').onclick = toggleMute;
    $('btn-call-cam').onclick = toggleCam;
    $('btn-call-switch-cam').onclick = switchCam;
  }

  function init() {
    if (localStorage.getItem(THEME_KEY) === 'dark') {
      document.documentElement.classList.add('dark');
      $('btn-theme').textContent = '☀️';
    }
    LammaGames.configure({
      userId: profile?.id || null,
      sendWs,
      toast: showToast,
      escapeHtml,
      onWin: () => {
        wins += 1;
        localStorage.setItem(WINS_KEY, String(wins));
        $('games-wins-count').textContent = wins;
      }
    });
    bindEvents();
    if (profile) {
      saveProfile(profile);
      connectWs();
    } else {
      setConnStatus('offline');
      openAuthModal(false);
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  init();
})();
