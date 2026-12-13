// app.js - Conclave 前端交互逻辑
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// 内联 SVG 图标（与 index.html 的 <symbol> 共用），禁止用 emoji 当结构图标
function icon(name, cls) {
  return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

const state = {
  token: localStorage.getItem('conclave_token') || '',
  theme: localStorage.getItem('conclave_theme') || 'dark',
  roleEnabled: true,
  sidebarPos: localStorage.getItem('conclave_sidebar') || 'left',
  sessionId: localStorage.getItem('conclave_session') || ('s-' + Date.now().toString(36)),
  bg: { enabled: false, url: '', opacity: 30, blur: 0 },
  running: false,
  lite: false,
  selectedModel: '',
  modelOptions: []
};

// 轻量模式：?lite=1 或 localStorage 里的开关。
// 桌面壳默认用它——目的是砍掉合成层（backdrop-filter）、动画与外部字体，
// 这些是 Chromium 渲染进程内存的大头。
state.lite = new URLSearchParams(location.search).get('lite') === '1'
  || localStorage.getItem('conclave_lite') === '1';
if (state.lite) {
  document.documentElement.setAttribute('data-lite', 'true');
  // 不加载 Google Fonts，直接走 CSS 里的系统字体栈
  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]')
      .forEach(l => l.remove());
  });
}

// ---------- 工具 ----------
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), ms);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
  const res = await fetch(path, { ...opts, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = {};
  try { data = await res.json(); } catch (e) {}
  if (data.needSetup || data.needLogin || (data.needPassword && !opts._skipAuth)) {
    await handleAuth();
    throw new Error('AUTH_REQUIRED');
  }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

// ---------- 鉴权流程 ----------
async function handleAuth() {
  const st = await api('/api/auth/status', { _skipAuth: true });
  if (!st.lanEnabled) return; // 本机无需密码
  const pass = prompt('局域网访问需要登录密码：');
  if (pass == null) { location.reload(); return; }
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ password: pass }) });
    const d = await r.json();
    if (d.ok) { state.token = d.token; localStorage.setItem('conclave_token', d.token); }
    else { alert('密码错误'); location.reload(); }
  } catch (e) { location.reload(); }
}

// ---------- 主题 ----------
// 侧边栏位置（左/右）
function applySidebarPos(pos) {
  state.sidebarPos = pos === 'right' ? 'right' : 'left';
  document.body.setAttribute('data-sidebar', state.sidebarPos);
  localStorage.setItem('conclave_sidebar', state.sidebarPos);
  $$('.sb-pos').forEach(b => b.classList.toggle('active', b.dataset.pos === state.sidebarPos));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  state.theme = theme;
  localStorage.setItem('conclave_theme', theme);
  $('#theme-toggle').innerHTML = icon(theme === 'dark' ? 'moon' : 'sun');
  const btn = $$('.theme-btn').find(b => b.dataset.theme === theme);
  if (btn) { $$('.theme-btn').forEach(b => b.classList.remove('active')); btn.classList.add('active'); }
}

// ---------- 背景 ----------
function loadBgPref() {
  try {
    const p = JSON.parse(localStorage.getItem('conclave_bg') || '{}');
    Object.assign(state.bg, p);
  } catch (e) {}
  if (state.bg.enabled && state.bg.url) applyBg();
}
function applyBg() {
  const bgEl = $('#chat-bg');
  const { enabled, url, opacity, blur } = state.bg;
  if (!enabled || !url) { bgEl.style.opacity = 0; bgEl.style.backgroundImage = ''; return; }
  bgEl.style.backgroundImage = 'url(' + url + ')';
  bgEl.style.opacity = (opacity / 100).toFixed(2);
  bgEl.style.filter = 'blur(' + blur + 'px)';
  $('#bg-opacity').value = opacity; $('#bg-opacity-val').textContent = opacity;
  $('#bg-blur').value = blur; $('#bg-blur-val').textContent = blur;
}
function saveBgPref() { localStorage.setItem('conclave_bg', JSON.stringify(state.bg)); }

// ---------- 消息渲染 ----------
function escapeHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

function renderCode(text) {
  // 将 ``` 代码块转为 pre/code，并高亮
  const blocks = text.split(String.fromCharCode(96, 96, 96));
  if (blocks.length < 3) return escapeHtml(text).replace(/\n/g, '<br>');
  let html = '';
  for (let i = 0; i < blocks.length; i++) {
    if (i % 2 === 0) {
      html += escapeHtml(blocks[i]).replace(/\n/g, '<br>');
    } else {
      const line = blocks[i];
      const nl = line.indexOf('\n');
      let lang = '', code = line;
      if (nl > -1 && line.slice(0, nl).trim() && !line.slice(0, nl).includes(' ')) {
        lang = line.slice(0, nl).trim(); code = line.slice(nl + 1);
      }
      html += '<pre><code class="language-' + lang + '">' + escapeHtml(code) + '</code></pre>';
    }
  }
  return html;
}

// 创建消息骨架：.msg > .avatar + .msg-content > .msg-body
function createMsgShell(type) {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + type;
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.innerHTML = icon(type === 'user' ? 'user' : 'logo');
  const content = document.createElement('div');
  content.className = 'msg-content';
  const body = document.createElement('div');
  body.className = 'msg-body';
  content.appendChild(body);
  wrap.appendChild(avatar);
  wrap.appendChild(content);
  return wrap;
}

function addMessage(content, type = 'model', meta = {}) {
  const wrap = createMsgShell(type);
  const msgContent = wrap.querySelector('.msg-content');
  const body = wrap.querySelector('.msg-body');
  if (meta) {
    const tags = [];
    if (meta.role) tags.push('<span class="tag">' + escapeHtml(meta.role) + '</span>');
    if (meta.strategy) tags.push('<span class="tag">合议: ' + escapeHtml(meta.strategy) + '</span>');
    if (meta.fromCache) tags.push('<span class="tag">' + icon('database') + '缓存</span>');
    if (meta.kbHits > 0) tags.push('<span class="tag">' + icon('database') + meta.kbHits + '</span>');
    if (meta.searchHits > 0) tags.push('<span class="tag">' + icon('search') + meta.searchHits + '</span>');
    if (meta.toolCalls && meta.toolCalls.length) tags.push('<span class="tag tool-tag">' + icon('tool') + meta.toolCalls.length + ' 工具</span>');
    if (tags.length) {
      const metaEl = document.createElement('div');
      metaEl.className = 'meta';
      metaEl.innerHTML = tags.join('');
      msgContent.insertBefore(metaEl, body);
    }
    // 工具调用明细
    if (meta.toolCalls && meta.toolCalls.length) {
      const toolBox = document.createElement('div');
      toolBox.className = 'tool-calls';
      meta.toolCalls.forEach(tc => {
        const ok = !!(tc.result && tc.result.ok);
        const row = document.createElement('div');
        row.className = 'tool-row';
        row.innerHTML = icon(ok ? 'check' : 'x') +
          escapeHtml(tc.tool || '') +
          ' · ' + (ok ? '成功' : escapeHtml((tc.result && tc.result.error) || '失败'));
        toolBox.appendChild(row);
      });
      msgContent.insertBefore(toolBox, body);
    }
  }
  body.innerHTML = renderCode(content);
  $('#messages').appendChild(wrap);
  $('#messages').scrollTop = $('#messages').scrollHeight;
  // 高亮
  if (window.hljs && typeof hljs.highlightElement === 'function') { wrap.querySelectorAll('pre code').forEach(b => { try { hljs.highlightElement(b); } catch (e) {} }); }
  return wrap;
}

function addSystem(content, type = 'system') {
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + type;
  const contentEl = document.createElement('div');
  contentEl.className = 'msg-content';
  contentEl.innerHTML = '<div class="msg-body">' + escapeHtml(content) + '</div>';
  wrap.appendChild(contentEl);
  $('#messages').appendChild(wrap);
  $('#messages').scrollTop = $('#messages').scrollHeight;
}

function addTyping() {
  const wrap = document.createElement('div');
  wrap.className = 'msg model';
  wrap.id = 'typing';
  wrap.innerHTML = '<div class="avatar">' + icon('logo') + '</div>' +
    '<div class="msg-content"><div class="typing"><span></span><span></span><span></span></div></div>';
  $('#messages').appendChild(wrap);
  $('#messages').scrollTop = $('#messages').scrollHeight;
  return wrap;
}

// ---------- 空状态（DSH 风格：logo + 问候 + 居中输入框 + 马赛克背景） ----------
const EMPTY_PROMPTS = [
  '帮我看看当前目录的结构',
  '写个脚本统计各文件夹占用空间',
  '解释一下 agent-loop.js 的执行流程',
  '把今天的待办整理成清单'
];

// 用 logo 采样成方块网格，做缓慢呼吸的马赛克背景
function startMosaic(canvas, src, grid) {
  if (!canvas || !canvas.getContext) return;
  const GRID = grid || 96;
  const ctx = canvas.getContext('2d');
  const img = new Image();
  let raf = null;
  let stopped = false;

  const stop = () => { stopped = true; if (raf) cancelAnimationFrame(raf); };
  canvas._stop = stop;

  img.onload = () => {
    // 缩到 GRID×GRID 采样，取每个格子的透明度
    const off = document.createElement('canvas');
    off.width = GRID; off.height = GRID;
    const octx = off.getContext('2d');
    octx.drawImage(img, 0, 0, GRID, GRID);
    let data;
    try { data = octx.getImageData(0, 0, GRID, GRID).data; } catch (e) { return; }
    const cells = [];
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const a = data[(y * GRID + x) * 4 + 3] / 255;
        // 全部格子都参与：logo 区域 a 高（更亮），其余 a 为 0（只有波动）
        cells.push({ x, y, a, phase: Math.random() * Math.PI * 2 });
      }
    }

    let lastFrame = 0;
    const draw = (t) => {
      if (stopped) return;
      raf = requestAnimationFrame(draw);
      // 格子多，限到约 30fps，省电也够顺
      if (t - lastFrame < 33) return;
      lastFrame = t;

      const dpr = window.devicePixelRatio || 1;
      const size = canvas.clientWidth || 360;
      if (canvas.width !== Math.floor(size * dpr)) {
        canvas.width = Math.floor(size * dpr);
        canvas.height = Math.floor(size * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      const cell = size / GRID;
      const time = t / 1000;
      const cx = GRID / 2, cy = GRID / 2;
      // 浅色主题下白色方块会完全看不见，换成深色
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const rgb = isLight ? '15,23,42' : '255,255,255';
      // 按亮度分桶设置 fillStyle，减少样式切换；桶多一些避免出现亮度带
      const BUCKETS = 12;
      const buckets = [];
      for (let i = 0; i < BUCKETS; i++) buckets.push([]);

      for (const c of cells) {
        const dx = c.x - cx + 0.5;
        const dy = c.y - cy + 0.5;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const wave = Math.sin(dist * 0.5 - time * 1.5);
        const breathe = Math.sin(time * 0.5 + c.phase * 0.2) * 0.5 + 0.5;
        const scanPhase = Math.sin(c.y * 0.35 - time * 0.8);
        const scan = scanPhase > 0.93 ? (scanPhase - 0.93) * 6 : 0;

        const ambient = 0.008 + (wave * 0.5 + 0.5) * 0.038;
        const shape = c.a * (0.12 + breathe * 0.09);
        const alpha = ambient + shape + scan * 0.18;
        if (alpha <= 0.006) continue;

        const b = Math.min(BUCKETS - 1, Math.floor(alpha / 0.42 * BUCKETS));
        buckets[b].push(c, wave);
      }

      for (let b = 0; b < BUCKETS; b++) {
        const list = buckets[b];
        if (!list.length) continue;
        const a = Math.min(0.85, (b + 1) / BUCKETS * 0.42);
        ctx.fillStyle = 'rgba(' + rgb + ',' + a.toFixed(3) + ')';
        for (let i = 0; i < list.length; i += 2) {
          const c = list[i];
          const wave = list[i + 1];
          const grow = cell * (0.10 + (wave * 0.5 + 0.5) * 0.10);
          ctx.fillRect(c.x * cell + grow, c.y * cell + grow, cell - grow * 2, cell - grow * 2);
        }
      }
    };
    raf = requestAnimationFrame(draw);
  };
  img.src = src;
}

function greetingByHour() {
  const h = new Date().getHours();
  if (h < 5) return '夜深了';
  if (h < 11) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

function renderEmptyState() {
  const box = $('#messages');
  if (!box || box.querySelector('.msg') || box.querySelector('.empty-state')) return;
  $('#chat-area').dataset.empty = 'true';
  const el = document.createElement('div');
  el.className = 'empty-state';
  el.innerHTML =
    '<canvas class="empty-mosaic" id="empty-mosaic"></canvas>' +
    '<div class="es-mark"><img src="/assets/mark-light-512.png" alt="O-yuan"></div>' +
    '<h2>' + greetingByHour() + '，我是 O-yuan</h2>' +
    '<p>可以执行命令、读写文件、联网搜索、检索知识库，也能把复杂任务拆给子代理。</p>' +
    '<div class="es-chips">' + EMPTY_PROMPTS.map(p => '<button type="button" class="es-chip">' + escapeHtml(p) + '</button>').join('') + '</div>' +
    '<div class="es-meta">Enter 发送 · Shift + Enter 换行</div>';
  box.appendChild(el);

  const cv = el.querySelector('#empty-mosaic');
  // 轻量模式不画马赛克：canvas 常驻重绘会持续占渲染进程内存
  if (cv && !state.lite) startMosaic(cv, '/assets/mark-light-512.png');
  else if (cv) cv.remove();

  el.querySelectorAll('.es-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = $('#input');
      input.value = btn.textContent;
      input.focus();
      autoResize();
    });
  });
}

function clearEmptyState() {
  const el = document.querySelector('#messages .empty-state');
  if (el) {
    const cv = el.querySelector('.empty-mosaic');
    if (cv && cv._stop) cv._stop();
    el.remove();
  }
  const ca = $('#chat-area');
  if (ca) delete ca.dataset.empty;
}

// 长任务侧栏：已用来源（不是百分比，是实际查过的东西）
function renderSources(items) {
  const box = $('#wf-sources');
  if (!box) return;
  if (!items || !items.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const typeName = { web: '网页', page: '抓取', kb: '知识库' };
  box.innerHTML = '<div class="wf-sources-title">已用来源 · ' + items.length + '</div>' +
    items.map(s => {
      const label = typeName[s.type] || '来源';
      const href = /^kb:/.test(String(s.url)) ? '' : escapeHtml(s.url);
      const title = escapeHtml(String(s.title || s.url || ''));
      return '<div class="wf-source"><span class="wf-source-type">' + label + '</span>' +
        (href ? '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + title + '</a>'
              : '<span>' + title + '</span>') + '</div>';
    }).join('');
}

// ---------- 工作流面板 ----------
let wfState = { active: false, phases: [], phaseIdx: 0, tools: {} };

function showWorkflow() {
  wfState = { active: true, phases: [], phaseIdx: 0, tools: {}, sources: [] };
  $('#workflow-panel').classList.remove('hidden');
  $('#wf-phases').innerHTML = '';
  $('#wf-tools').innerHTML = '';
  const src = $('#wf-sources');
  if (src) { src.innerHTML = ''; src.classList.add('hidden'); }
}

function hideWorkflow() { $('#workflow-panel').classList.add('hidden'); }

function renderWfPhases() {
  const box = $('#wf-phases');
  box.innerHTML = '';
  wfState.phases.forEach((p, i) => {
    const el = document.createElement('span');
    el.className = 'wf-phase' + (i < wfState.phaseIdx ? ' done' : i === wfState.phaseIdx ? ' active' : '');
    el.innerHTML = (i < wfState.phaseIdx ? icon('check') + ' ' : i === wfState.phaseIdx ? '<span class="dot"></span>' : '') + escapeHtml(p);
    box.appendChild(el);
  });
}

function wfPhase(name, message) {
  if (!wfState.active) return;
  const idx = wfState.phases.indexOf(name);
  if (idx >= 0) wfState.phaseIdx = idx;
  if (message) $('#wf-phase-name').textContent = message;
  renderWfPhases();
}

function wfTool(tool, status, detail) {
  if (!wfState.active) return;
  const box = $('#wf-tools');
  let el = box.querySelector('[data-tool="' + tool + '"]');
  if (!el) {
    el = document.createElement('div');
    el.className = 'wf-tool';
    el.dataset.tool = tool;
    box.appendChild(el);
  }
  if (status === 'running') {
    el.className = 'wf-tool running';
    el.innerHTML = '<span class="spin"></span> ' + escapeHtml(detail || tool);
  } else {
    el.className = 'wf-tool done';
    el.innerHTML = icon('check') + ' ' + escapeHtml(detail || tool);
  }
}

// ---------- 渲染辅助 ----------
// 创建 Think 思考折叠行
function createThinkRow(text, running) {
  const details = document.createElement('details');
  details.className = 'think-row';
  details.setAttribute('data-state', running ? 'running' : 'ok');
  const firstLine = (s) => { const i = s.indexOf('\n'); return i === -1 ? s : s.slice(0, i); };
  const latestLine = (s) => { const t = s.trimEnd(); const i = t.lastIndexOf('\n'); return i === -1 ? t : t.slice(i + 1); };
  const summary = running ? latestLine(text) : firstLine(text);
  details.innerHTML =
    '<summary>' +
      '<span class="think-icon">' + icon('think') + '</span>' +
      '<span class="think-title">Think</span>' +
      '<span class="think-sep"></span>' +
      '<span class="think-summary" data-follow-end="' + (running ? 'true' : '') + '">' + escapeHtml(summary) + '</span>' +
      '<span class="think-chevron">' + icon('chevron') + '</span>' +
    '</summary>' +
    '<div class="think-body"></div>';
  details.querySelector('.think-body').textContent = text;
  return details;
}

// 更新 Think 行的摘要（流式时跟随最新行）
function updateThinkRow(details, text, running) {
  const latestLine = (s) => { const t = s.trimEnd(); const i = t.lastIndexOf('\n'); return i === -1 ? t : t.slice(i + 1); };
  details.querySelector('.think-body').textContent = text;
  if (running) {
    const sum = details.querySelector('.think-summary');
    sum.textContent = latestLine(text);
    sum.setAttribute('data-follow-end', 'true');
  }
}

// 创建命令/工具卡片
function createCommandCard({ name, state, summary, detail }) {
  const card = document.createElement('div');
  card.className = 'cmd-card';
  card.setAttribute('data-state', state); // running | ok | error
  if (state === 'running') {
    card.innerHTML =
      '<summary class="cmd-row">' +
        '<span class="cmd-icon">' + icon('terminal') + '</span>' +
        '<span class="cmd-title">' + escapeHtml(name) + '</span>' +
        '<span class="cmd-sep"></span>' +
        '<span class="cmd-summary">' + escapeHtml(summary || '运行中…') + '</span>' +
      '</summary>';
  } else {
    const iconHtml = state === 'error' ? icon('x') : icon('check');
    card.innerHTML =
      '<details class="cmd-details">' +
        '<summary class="cmd-row">' +
          '<span class="cmd-icon" data-state="' + state + '">' + iconHtml + '</span>' +
          '<span class="cmd-title">' + escapeHtml(name) + '</span>' +
          '<span class="cmd-sep"></span>' +
          '<span class="cmd-summary" data-error="' + (state === 'error' ? 'true' : '') + '">' + escapeHtml(summary || (state === 'error' ? '失败' : '完成')) + '</span>' +
          '<span class="cmd-chevron">' + icon('chevron') + '</span>' +
        '</summary>' +
        '<pre class="cmd-body">' + escapeHtml(detail || summary || '') + '</pre>' +
      '</details>';
  }
  return card;
}

// ---------- 发送（流式） ----------
let currentAbort = null;

function setSendMode(mode) {
  const btn = $('#send-btn');
  if (!btn) return;
  btn.dataset.mode = mode;
  btn.innerHTML = icon(mode === 'stop' ? 'stop' : 'send');
  btn.title = mode === 'stop' ? '停止生成' : '发送';
  btn.classList.toggle('is-stop', mode === 'stop');
  state.running = mode === 'stop';
}

async function stopRun() {
  if (currentAbort) { try { currentAbort.abort(); } catch (e) { /* ignore */ } }
  try {
    await fetch('/api/chat/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId })
    });
  } catch (e) { /* ignore */ }
  toast('已停止');
}

// ---------- 会话导出 ----------
// 用 fetch + blob 而不是给 <a> 直接挂 URL：局域网鉴权下需要带 Authorization 头
async function exportSession(fmt) {
  const url = '/api/session/export?sessionId=' + encodeURIComponent(state.sessionId) + '&format=' + fmt;
  try {
    const headers = {};
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    const res = await fetch(url, { headers });
    if (!res.ok) { toast('导出失败: HTTP ' + res.status); return; }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'oyuan-session.' + (fmt === 'json' ? 'json' : 'md');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('已导出 ' + (fmt === 'json' ? 'JSON' : 'Markdown'));
  } catch (e) {
    toast('导出失败: ' + e.message);
  }
}

// ---------- 命令面板 ----------
const PALETTE_COMMANDS = [
  { id: 'new', label: '新会话', icon: 'plus', hint: 'Ctrl+N', run: () => $('#new-session-btn').click() },
  { id: 'settings', label: '打开设置', icon: 'settings', hint: 'Ctrl+,', run: () => openSettings() },
  { id: 'theme', label: '切换深浅主题', icon: 'moon', run: () => $('#theme-toggle').click() },
  { id: 'compact', label: '压缩上下文', icon: 'layers', run: () => $('#compact-btn').click() },
  { id: 'export-md', label: '导出会话（Markdown）', icon: 'download', run: () => exportSession('md') },
  { id: 'export-json', label: '导出会话（JSON）', icon: 'download', run: () => exportSession('json') },
  { id: 'stop', label: '停止当前任务', icon: 'stop', run: () => { if (state.running) stopRun(); else toast('当前没有运行中的任务'); } },
  {
    id: 'clear', label: '清空当前会话', icon: 'trash', run: async () => {
      if (!window.confirm('清空当前会话？此操作不可撤销。')) return;
      try {
        await api('/api/session/clear', { method: 'POST', body: { sessionId: state.sessionId } });
        $('#messages').innerHTML = '';
        renderEmptyState();
        toast('会话已清空');
      } catch (e) { toast('清空失败: ' + e.message); }
    }
  }
];

let paletteItems = [];
let paletteIndex = 0;

function renderPalette(filter) {
  const q = String(filter || '').trim().toLowerCase();
  paletteItems = PALETTE_COMMANDS.filter(c =>
    !q || c.label.toLowerCase().includes(q) || c.id.includes(q)
  );
  paletteIndex = 0;
  const box = $('#palette-list');
  if (!paletteItems.length) {
    box.innerHTML = '<div class="palette-empty">没有匹配的命令</div>';
    return;
  }
  box.innerHTML = paletteItems.map((c, i) =>
    '<div class="palette-item' + (i === 0 ? ' active' : '') + '" data-idx="' + i + '">' +
      icon(c.icon) +
      '<span>' + escapeHtml(c.label) + '</span>' +
      (c.hint ? '<span class="p-hint">' + escapeHtml(c.hint) + '</span>' : '') +
    '</div>'
  ).join('');
}

function movePalette(delta) {
  if (!paletteItems.length) return;
  paletteIndex = (paletteIndex + delta + paletteItems.length) % paletteItems.length;
  $$('#palette-list .palette-item').forEach((el, i) => el.classList.toggle('active', i === paletteIndex));
  const active = $('#palette-list .palette-item.active');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

function runPalette() {
  const cmd = paletteItems[paletteIndex];
  if (!cmd) return;
  closePalette();
  try { cmd.run(); } catch (e) { toast('命令执行失败: ' + e.message); }
}

function openPalette() {
  const modal = $('#palette-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  const input = $('#palette-input');
  input.value = '';
  renderPalette('');
  setTimeout(() => input.focus(), 20);
}

function closePalette() {
  const modal = $('#palette-modal');
  if (modal) modal.classList.add('hidden');
}

// ---------- 推理强度滑块 ----------
// 四档 UI，存储仍然沿用旧的 0-10 数值（后端与缓存键都按这个来），只是换了表现层。
const EFFORT_LABELS = ['不思考', 'low', 'high', 'max'];
const EFFORT_STORE = [0, 3, 7, 10];
const EFFORT_COST = ['0.6x', '0.9x', '1.4x', '2.2x'];

function effortToSlot(level) {
  const v = Number(level);
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v <= 4) return 1;
  if (v <= 8) return 2;
  return 3;
}

let sparkRaf = null;
let sparkParts = [];

// max 档的算力涌动：从滑块那个点呈扇形向左上方喷出马赛克方块
function startSparks(cv) {
  if (!cv || sparkRaf) return;
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 260;
  const h = cv.clientHeight || 94;
  cv.width = Math.floor(w * dpr);
  cv.height = Math.floor(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 喷射源：滑块所在位置（右端）、贴着轨道那一行
  const originX = w * 0.97;
  const originY = h - 6;

  const spawn = () => {
    // 角度 180°~198°：几乎纯水平向左，只有很小的上扬，否则会顶到画布上沿
    const angle = (180 + Math.random() * 18) * Math.PI / 180;
    const speed = 2.6 + Math.random() * 6.4;
    return {
      x: originX - Math.random() * 4,
      y: originY - Math.random() * 3,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 1,
      size: 2 + Math.random() * 5,
      bright: 0.6 + Math.random() * 0.4
    };
  };

  // 预填充：模拟「已经喷了一会儿」的状态，粒子沿喷射路径铺开，
  // 近端密、远端稀。y 必须夹在画布内，否则大部分会被裁在顶部。
  for (let k = 0; k < 150; k++) {
    const p = spawn();
    const t = Math.pow(Math.random(), 1.4);   // 0 近 → 1 远，偏向近端
    const travel = t * 70;
    p.x = Math.max(-6, originX + p.vx * travel);
    p.y = Math.max(6, Math.min(originY, originY + p.vy * travel - t * t * 14));
    p.life = Math.max(0.08, 1 - t * 0.85);
    sparkParts.push(p);
  }

  const loop = () => {
    // 设置面板关掉后 canvas 不可见，必须停下来，否则 rAF 会在后台一直烧 CPU
    if (!cv.isConnected || cv.offsetParent === null) {
      sparkRaf = null;
      sparkParts = [];
      return;
    }
    ctx.clearRect(0, 0, w, h);

    if (sparkParts.length < 260) {
      const burst = 5 + Math.floor(Math.random() * 4);
      for (let k = 0; k < burst; k++) sparkParts.push(spawn(false));
    }

    for (let i = sparkParts.length - 1; i >= 0; i--) {
      const p = sparkParts[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.985;          // 空气阻力，越飞越慢
      p.vy += 0.035;          // 轻微下坠，形成弧线
      p.life -= 0.011;
      if (p.life <= 0 || p.x < -10 || p.y > h + 10) { sparkParts.splice(i, 1); continue; }
      // 越靠近源点越亮（白），越远越暗越绿，形成喷射衰减
      const dist = Math.hypot(originX - p.x, originY - p.y) / w;
      const a = Math.min(1, p.life * p.bright * (1.15 - dist * 1.1));
      const color = dist < 0.18
        ? 'rgba(235, 255, 242, ' + a.toFixed(3) + ')'      // 源点附近白热
        : dist < 0.45
          ? 'rgba(134, 239, 172, ' + a.toFixed(3) + ')'    // 中段亮绿
          : 'rgba(34, 197, 94, ' + (a * 0.85).toFixed(3) + ')'; // 远端深绿
      ctx.fillStyle = color;
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
    sparkRaf = requestAnimationFrame(loop);
  };
  loop();
}

function stopSparks(cv) {
  if (sparkRaf) { cancelAnimationFrame(sparkRaf); sparkRaf = null; }
  sparkParts = [];
  if (cv) {
    try { cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); } catch (e) { /* ignore */ }
  }
}

function applyEffort(slot, persist) {
  const wrap = $('#effort-wrap');
  if (!wrap) return;
  const raw = Math.max(0, Math.min(3, Number(slot) || 0));
  const lv = Math.round(raw);
  wrap.dataset.level = String(lv);
  // 填充比例跟着手指走（连续），档位语义取四舍五入
  wrap.style.setProperty('--pos', (raw / 3 * 100).toFixed(2));

  const slider = $('#effort-slider');
  if (slider && Math.abs(Number(slider.value) - raw) > 0.001) slider.value = String(raw);

  $$('#effort-ticks span').forEach(s => s.classList.toggle('on', Number(s.dataset.lv) === lv));
  const cost = $('#effort-cost');
  if (cost) cost.textContent = EFFORT_COST[lv];
  const title = $('#ef-pop-title');
  if (title) title.textContent = EFFORT_LABELS[lv];
  const trigLevel = $('#effort-trigger-level');
  if (trigLevel) trigLevel.textContent = EFFORT_LABELS[lv];

  const cv = $('#effort-sparks');
  // 先按模型能力决定显不显示；不支持就什么都不跑
  if (!syncEffortAvailability()) return;
  // 注意：这里不受 state.lite 限制。lite 模式是为了省掉背景马赛克那种
  // 常驻重绘的开销，而粒子只在面板打开且 max 档时才跑，开销很小。
  const panelOpen = !$('#effort-pop').classList.contains('hidden');
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (lv === 3 && panelOpen && !reduced) startSparks(cv);
  else stopSparks(cv);

  if (persist) {
    api('/api/config', { method: 'POST', body: { think: { level: EFFORT_STORE[lv] } } })
      .catch(e => toast(e.message));
  }
}

// 当前模型是否支持推理等级：选中的模型，或「自动」时的主模型
function currentModelSupportsReasoning() {
  const opts = state.modelOptions || [];
  const cur = opts.find(o => o.id === state.selectedModel);
  if (cur) return !!cur.supportsReasoning;
  const primary = opts.find(o => o.primary);
  return primary ? !!primary.supportsReasoning : false;
}

// 按当前模型能力切换滑块 / 提示的可见性
function syncEffortAvailability() {
  const supported = currentModelSupportsReasoning();
  const pop = $('#effort-pop');
  const wrap = $('#effort-wrap');
  const tip = $('#effort-unsupported');
  const head = document.querySelector('.ef-pop-head');
  const costRow = document.querySelector('.ef-cost-row');
  const dot = document.querySelector('#effort-trigger .ef-dot');
  const lvSpan = $('#effort-trigger-level');
  if (wrap) wrap.classList.toggle('hidden', !supported);
  if (head) head.classList.toggle('hidden', !supported);
  if (costRow) costRow.classList.toggle('hidden', !supported);
  if (tip) tip.classList.toggle('hidden', supported);
  // 不支持时收掉面板顶部给粒子留的空档
  if (pop) pop.classList.toggle('no-effort', !supported);
  // 触发器也不再显示档位名
  if (dot) dot.classList.toggle('hidden', !supported);
  if (lvSpan) lvSpan.classList.toggle('hidden', !supported);
  if (!supported) stopSparks($('#effort-sparks'));
  return supported;
}

// 模型列表（面板内）
function renderModelPicker() {
  const box = $('#ef-models');
  if (!box) return;
  const opts = [{ id: '', label: '自动选择' }].concat(state.modelOptions || []);
  if (!opts.some(o => o.id === state.selectedModel)) state.selectedModel = '';
  box.innerHTML = opts.map(o =>
    '<div class="ef-model' + (o.id === state.selectedModel ? ' on' : '') + '" data-id="' + escapeHtml(o.id) + '">' +
      '<span class="ef-model-name">' + escapeHtml(o.label) + '</span>' +
      (o.id === state.selectedModel ? '<span class="ef-model-tag">当前</span>' : '') +
    '</div>'
  ).join('');
  const cur = opts.find(o => o.id === state.selectedModel);
  const trig = $('#effort-trigger-model');
  if (trig) trig.textContent = (cur && cur.id) ? cur.label : '自动';
  // 模型换了，推理等级可能要跟着隐藏 / 显示
  syncEffortAvailability();
}

// 点击面板外部关闭
function closeEffortPop() {
  const pop = $('#effort-pop');
  const trig = $('#effort-trigger');
  if (!pop || pop.classList.contains('hidden')) return;
  pop.classList.add('hidden');
  if (trig) trig.classList.remove('open');
  stopSparks($('#effort-sparks'));
}

function openEffortPop() {
  const pop = $('#effort-pop');
  const trig = $('#effort-trigger');
  if (!pop) return;
  pop.classList.remove('hidden');
  if (trig) trig.classList.add('open');
  applyEffort(Number($('#effort-slider').value), false);
}

// ---------- 工具审批 ----------
let pendingApproval = null;

function showApproval(data) {
  pendingApproval = data || {};
  $('#approval-tool').textContent = data.tool || 'tool';
  const modeEl = $('#approval-mode');
  if (modeEl) modeEl.textContent = data.mode || 'prompt';
  $('#approval-reason').textContent = data.reason || ('工具 ' + (data.tool || '') + ' 请求执行');
  try {
    $('#approval-args').textContent = JSON.stringify(data.args || {}, null, 2).slice(0, 1200);
  } catch (e) { $('#approval-args').textContent = ''; }
  $('#approval-note').value = '';
  $('#approval-modal').classList.remove('hidden');
  setTimeout(() => { const b = $('#approval-allow-once'); if (b) b.focus(); }, 30);
}

async function decideApproval(allowed, remember) {
  if (!pendingApproval) return;
  const id = pendingApproval.id;
  const tool = pendingApproval.tool || '';
  const note = ($('#approval-note').value || '').trim();
  pendingApproval = null;
  $('#approval-modal').classList.add('hidden');
  try {
    await fetch('/api/approval/decide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, allowed, note, remember })
    });
    if (allowed) toast(remember ? ('已允许 ' + tool + '，本次会话内不再询问') : '已允许执行');
    else addSystem('已拒绝 ' + tool + (note ? '，并说明：' + note : ''), 'system');
  } catch (e) {
    toast('提交审批失败: ' + e.message);
  }
}

// ---------- 选中即追问 ----------
// 选中消息里的任意文本，浮出「追问」按钮；点击把选中内容转成引用插入输入框。
function setupSelectionReply() {
  const box = $('#messages');
  if (!box) return;
  let floatBtn = null;
  let lastText = '';

  const hide = () => {
    if (floatBtn) { floatBtn.remove(); floatBtn = null; }
  };

  const show = (x, y, text) => {
    hide();
    lastText = text;
    floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.className = 'selection-reply';
    floatBtn.innerHTML = icon('think') + '<span>追问</span>';
    floatBtn.style.left = x + 'px';
    floatBtn.style.top = y + 'px';
    // mousedown 而不是 click：避免选区被浏览器清空后拿不到文本
    floatBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const input = $('#input');
      const quoted = lastText.split('\n').map(l => '> ' + l).join('\n');
      input.value = quoted + '\n\n' + input.value;
      input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) { /* ignore */ }
      autoResize();
      hide();
    });
    document.body.appendChild(floatBtn);
  };

  box.addEventListener('mouseup', () => {
    // 延后一帧，让浏览器先完成选区
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) { hide(); return; }
      const text = String(sel.toString() || '').trim();
      if (text.length < 2) { hide(); return; }
      let range;
      try { range = sel.getRangeAt(0); } catch (e) { hide(); return; }
      if (!range || !box.contains(range.commonAncestorContainer)) { hide(); return; }
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { hide(); return; }
      show(rect.left + rect.width / 2, rect.top - 36, text.slice(0, 4000));
    }, 0);
  });

  // 滚动或点击别处就收起
  box.addEventListener('scroll', hide, { passive: true });
  document.addEventListener('mousedown', (e) => {
    if (floatBtn && !floatBtn.contains(e.target)) hide();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
}

async function sendMessage() {
  const input = $('#input');
  const text = input.value.trim();
  if (!text) return;
  // 中途插话：agent 还在跑时，确认后打断当前任务并立刻发出新指令
  if (state.running) {
    if (!window.confirm('当前任务还在运行。\n\n打断它并发送新指令？')) return;
    await stopRun();
    await new Promise(r => setTimeout(r, 250));
    input.value = text;
  }
  input.value = '';
  autoResize();
  clearEmptyState();
  addMessage(text, 'user', { role: '我' });
  showWorkflow();
  addTyping();
  setSendMode('stop');
  currentAbort = new AbortController();
  try {
    const res = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, sessionId: state.sessionId, modelId: state.selectedModel || '' }),
      signal: currentAbort.signal
    });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalText = '';
    let meta = {};
    // 创建模型消息容器
    $('#typing').remove();
    let modelMsg = null;
    let modelContent = null;
    let modelBody = null;
    const cmdCards = new Map(); // tool名 -> 卡片元素
    const toolOrder = [];       // 工具调用顺序（用于分组）
    let thinkRow = null;        // 当前 Think 折叠行
    let todoBox = null;         // 计划表容器

    const flushEvent = (event, data) => {
      if (event === 'plan') {
        wfState.phases = data.phases || []; wfState.phaseIdx = 0;
        renderWfPhases();
      } else if (event === 'todo') {
        const steps = data.steps || [];
        if (!steps.length) return;
        if (!todoBox) {
          todoBox = document.createElement('div');
          todoBox.className = 'todo-box';
          if (modelContent) modelContent.insertBefore(todoBox, modelBody);
          else $('#messages').appendChild(todoBox);
        }
        todoBox.innerHTML = '<div class="todo-title">' + icon('layers') + '执行计划</div>' +
          steps.map((s, i) => {
            const cls = s.status === 'done' ? 'done' : s.status === 'active' ? 'active' : '';
            const mark = s.status === 'done' ? icon('check') : s.status === 'active' ? '<span class="todo-spin"></span>' : (i + 1);
            return '<div class="todo-step ' + cls + '"><span class="todo-idx">' + mark + '</span><span class="todo-text">' + escapeHtml(s.text) + '</span></div>';
          }).join('');
        $('#messages').scrollTop = ('#messages').scrollHeight;
      } else if (event === 'sources') {
        renderSources(data.items || []);
      } else if (event === 'heartbeat') {
        // 心跳保持连接
      } else if (event === 'status') {
        wfPhase(data.phase, data.message);
      } else if (event === 'tool_call') {
        // 命令卡片（工具调用分组展示）
        const name = data.tool || 'tool';
        const isModel = name.startsWith('model:');
        if (data.status === 'running' && !isModel) {
          if (!cmdCards.has(name)) {
            const card = createCommandCard({ name, state: 'running', summary: data.detail || '运行中…' });
            if (modelContent) modelContent.insertBefore(card, modelBody);
            else $('#messages').appendChild(card);
            cmdCards.set(name, card);
            toolOrder.push(name);
          } else {
            const card = cmdCards.get(name);
            card.setAttribute('data-state', 'running');
            card.innerHTML = '<summary class="cmd-row">' +
              '<span class="cmd-icon">' + icon('terminal') + '</span>' +
              '<span class="cmd-title">' + escapeHtml(name) + '</span>' +
              '<span class="cmd-sep"></span>' +
              '<span class="cmd-summary">' + escapeHtml(data.detail || '运行中…') + '</span>' +
            '</summary>';
          }
        } else if (data.status === 'done' && !isModel) {
          let card = cmdCards.get(name);
          if (!card) {
            card = createCommandCard({ name, state: 'ok', summary: data.detail || '完成' });
            $('#messages').appendChild(card);
            cmdCards.set(name, card);
            toolOrder.push(name);
          } else {
            card.setAttribute('data-state', data.error ? 'error' : 'ok');
            const summary = data.detail || (data.error ? '失败' : '完成');
            card.innerHTML =
              '<details class="cmd-details"' + (data.error ? ' data-error="true"' : '') + '>' +
                '<summary class="cmd-row">' +
                  '<span class="cmd-icon" data-state="' + (data.error ? 'error' : 'ok') + '">' + (data.error ? icon('x') : icon('check')) + '</span>' +
                  '<span class="cmd-title">' + escapeHtml(name) + '</span>' +
                  '<span class="cmd-sep"></span>' +
                  '<span class="cmd-summary" data-error="' + (data.error ? 'true' : '') + '">' + escapeHtml(summary) + '</span>' +
                  '<span class="cmd-chevron">' + icon('chevron') + '</span>' +
                '</summary>' +
                '<pre class="cmd-body">' + escapeHtml(data.detail || summary) + '</pre>' +
              '</details>';
          }
        }
        // 工作流小条仍保留
        wfTool(data.tool, data.status, data.detail);
        $('#messages').scrollTop = $('#messages').scrollHeight;
      } else if (event === 'approval/request') {
        // 危险操作审批：弹窗三选项（允许 / 允许并记住 / 拒绝并说明）
        showApproval(data);
      } else if (event === 'think') {
        // Think 思考折叠行
        if (!thinkRow) {
          thinkRow = createThinkRow(data.text || '', true);
          if (modelContent) modelContent.insertBefore(thinkRow, modelBody);
          else $('#messages').appendChild(thinkRow);
        } else {
          updateThinkRow(thinkRow, data.text || '', true);
        }
        $('#messages').scrollTop = $('#messages').scrollHeight;
      } else if (event === 'token') {
        finalText += data.delta;
        if (!modelMsg) {
          modelMsg = createMsgShell('model');
          modelContent = modelMsg.querySelector('.msg-content');
          modelBody = modelMsg.querySelector('.msg-body');
          $('#messages').appendChild(modelMsg);
        }
        // 正文 + 流式光标（简单可靠）
        const body = modelBody;
        const oldCur = body.querySelector('.stream-cursor');
        if (oldCur) oldCur.remove();
        const p = document.createElement('p');
        p.textContent = finalText;
        const c = document.createElement('span');
        c.className = 'stream-cursor';
        p.appendChild(c);
        body.innerHTML = '';
        body.appendChild(p);
        $('#messages').scrollTop = $('#messages').scrollHeight;
      } else if (event === 'done') {
        meta = data;
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop();
      for (const part of parts) {
        const lines = part.split('\n');
        const evLine = lines.find(l => l.startsWith('event:'));
        const dataLine = lines.find(l => l.startsWith('data:'));
        if (!evLine || !dataLine) continue;
        const event = evLine.slice(6).trim();
        const data = JSON.parse(dataLine.slice(5).trim());
        flushEvent(event, data);
      }
    }
    // 最终整理（Markdown 正文，保留命令卡片）
    if (modelMsg) {
      // done 事件带 reasoning 但 think 行未创建时补充（settled 态）
      if (meta.reasoning && !thinkRow) {
        thinkRow = createThinkRow(meta.reasoning, false);
        modelContent.insertBefore(thinkRow, modelContent.firstChild);
      }
      if (thinkRow) thinkRow.setAttribute('data-state', 'ok');
      if (modelBody) {
        // 去掉流式光标
        const cur = modelBody.querySelector('.stream-cursor');
        if (cur) cur.remove();
        modelBody.innerHTML = renderCode(finalText || '');
      }
      if (window.hljs && typeof hljs.highlightElement === 'function') modelMsg.querySelectorAll('pre code').forEach(b => { try { hljs.highlightElement(b); } catch(e){} });
      // 无内容时给个占位
      if (!finalText && !cmdCards.size && modelBody) modelBody.innerHTML = '<p>（空回复）</p>';
      // 版本即消息：每条回复挂一个可回滚的检查点
      if (meta.checkpointId && !meta.aborted) {
        modelMsg.dataset.checkpoint = meta.checkpointId;
        const bar = document.createElement('div');
        bar.className = 'msg-actions';
        bar.innerHTML = '<button type="button" class="msg-action-btn restore-btn" data-ck="' + meta.checkpointId + '">' +
          icon('refresh') + '回滚到此</button>';
        modelMsg.querySelector('.msg-content').appendChild(bar);
      }
    } else if (finalText) {
      addMessage(finalText, 'model', {});
    }
    hideWorkflow();
  } catch (e) {
    $('#typing').remove();
    hideWorkflow();
    if (e.name === 'AbortError') {
      // 用户主动停止：保留已生成内容，不按错误处理
      if (!finalText && modelBody) modelBody.innerHTML = '<p>（已停止）</p>';
      addSystem('已停止生成', 'system');
    } else if (e.message !== 'AUTH_REQUIRED') {
      addSystem('请求失败: ' + e.message, 'error');
    }
  } finally {
    setSendMode('send');
    currentAbort = null;
    loadStatus();
  }
}

function autoResize() {
  const t = $('#input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
}

// ---------- 加载状态 ----------
// 加载并渲染历史会话分组列表（左侧栏）
// 会话列表：缓存全量数据，搜索时只做过滤，不重新请求
let sessionGroupsCache = [];

function renderSessionHistory(keyword) {
  const box = $('#ls-history');
  if (!box) return;
  const kw = String(keyword || '').trim().toLowerCase();
  const groups = sessionGroupsCache;
  box.innerHTML = '';
  if (!groups.length) {
    box.innerHTML = '<div class="ls-group-title">暂无历史会话</div>';
    return;
  }
  let shown = 0;
  groups.forEach(g => {
    const sessions = kw
      ? g.sessions.filter(s => String(s.title || '').toLowerCase().includes(kw))
      : g.sessions;
    if (!sessions.length) return;
    const groupEl = document.createElement('div');
    groupEl.className = 'ls-group';
    groupEl.innerHTML = '<div class="ls-group-title">' + escapeHtml(g.group) + '</div>';
    sessions.forEach(sess => {
      shown++;
      const item = document.createElement('div');
      item.className = 'ls-item' + (sess.id === state.sessionId ? ' active' : '');
      item.dataset.id = sess.id;
      const d = new Date(sess.updatedAt);
      const time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      item.innerHTML = '<span class="ls-item-title">' + escapeHtml(sess.title || '新会话') + '</span><span class="ls-item-time">' + time + '</span>';
      groupEl.appendChild(item);
    });
    box.appendChild(groupEl);
  });
  if (!shown) {
    box.innerHTML = '<div class="ls-group-title">没有匹配「' + escapeHtml(kw) + '」的会话</div>';
  }
}

async function loadSessionHistory() {
  const box = $('#ls-history');
  if (!box) return;
  try {
    const s = await api('/api/session');
    sessionGroupsCache = s.groups || [];
    const input = $('#ls-search-input');
    renderSessionHistory(input ? input.value : '');
  } catch (e) { box.innerHTML = '<div class="ls-group-title">会话列表加载失败</div>'; }
}

async function loadStatus() {
  try {
    const s = await api('/api/status');
    // 模式（合议需≥2个有效API，否则置灰锁定为单模型）
    $('#mode-select').value = s.deliberationMode || 'weighted';
    setModeChip(s.canDeliberate ? s.deliberationMode : '单模型直答');
    $('#mode-select').disabled = !s.canDeliberate;
    const modeNote = $('#mode-note');
    if (modeNote) {
      modeNote.textContent = s.canDeliberate
        ? '已启用合议（' + s.effectiveApiCount + ' 个有效API）'
        : '单模型模式：需配置≥2个有效API才可启用合议（当前 ' + s.effectiveApiCount + ' 个）';
    }
    // 思考
    applyEffort(effortToSlot(s.think.level), false);
    $('#think-mode').value = s.think.controlMode || 'native';
    // 角色
    state.roleEnabled = s.roleEnabled;
    renderRoles(s.roles, s.selectedRole, s.roleEnabled);
    $('#role-enable').checked = s.roleEnabled;
    // 权限
    $('#perm-select').value = s.permissions.configured || 'medium';
    $('#cfg-perm').value = s.permissions.configured || 'medium';
    renderPermNote(s.permissions.effective);
    // 知识库/搜索
    $('#rag-enable').checked = s.kb.enabled;
    $('#search-enable').checked = s.features.find(f=>f.id==='search')?.enabled === true;
    $('#kb-info').textContent = s.kb.docs + ' 文档 · ' + s.kb.chunks + ' 片段';
    // 缓存
    $('#cache-rate').textContent = (s.cache.hitRate * 100).toFixed(1) + '%';
    $('#cache-hit').textContent = s.cache.hit;
    $('#cache-miss').textContent = s.cache.miss;
    $('#cache-size').textContent = s.cache.size + '/' + s.cache.maxSize;
    // 风控
    $('#risk-tokens').textContent = (s.risk.tokensUsed / 1000).toFixed(1) + 'K';
    $('#risk-remain').textContent = (s.risk.remaining / 1000).toFixed(0) + 'K';
    // 任务 & 黑名单 & 会话
    $('#task-running').textContent = s.tasks.running;
    $('#blacklist-n').textContent = s.blacklist.length;
    if ($('#session-turns')) $('#session-turns').textContent = s.session ? s.session.totalTurns : 0;
    // 原生
    const nb = $('#native-badge');
    if (nb) {
      nb.innerHTML = icon('cpu') + '<b>' + (s.native ? 'C++' : 'JS') + '</b>';
      nb.title = s.native ? '原生加速已启用' : '原生扩展未编译，使用 JS 实现';
    }
    // 模型列表（推理强度面板里）
    if (s.models && s.models.length) {
      const enabled = s.models.filter(m => m.enabled !== false);
      state.modelOptions = enabled.map(m => ({
        id: m.id,
        label: (m.name || m.model || m.id) + (m.primary ? '（主）' : ''),
        primary: !!m.primary,
        supportsReasoning: !!m.supportsReasoning
      }));
      renderModelPicker();
    }
    // 局域网
    $('#cfg-host').value = s.lan.host;
    $('#cfg-port').value = s.lan.port;
    // GUI Agent 状态 + 配置
    if ($('#gui-agent-status')) {
      try {
        const ga = await api('/api/gui/agent/status');
        $('#gui-agent-status').textContent = ga.available
          ? '✅ 可用（vision模型: ' + ga.visionModel + '）' + (ga.active ? ' · 运行中' : '')
          : '⚠️ ' + (ga.reason || '未配置vision模型');
        $('#gui-enable').checked = ga.enabled;
        if (ga.mode === 'interval') $('#gui-mode-interval').checked = true;
        else if (ga.mode === 'auto') $('#gui-mode-auto').checked = true;
        else { $('#gui-mode-interval').checked = false; $('#gui-mode-auto').checked = false; }
        $('#gui-interval').value = ga.interval || 1.0;
        // 聊天框上方的 GUI 模式指示条
        const bar = $('#gui-mode-bar');
        if (bar) {
          if (ga.active) {
            bar.classList.remove('hidden');
            const hint = $('#gui-mode-hint');
            if (hint) hint.textContent = ga.mode === 'interval'
              ? '聊天中可自动调用GUI（定时截图 ' + (ga.interval||1) + ' 次/秒）'
              : '聊天中可自动调用GUI（模型自主截图）';
          } else { bar.classList.add('hidden'); }
        }
      } catch (e) { $('#gui-agent-status').textContent = '⚠️ 需完全访问权限'; }
    }
    // 模型
    renderModels(s.models);
    // 功能开关
    renderFeatures(s.features);
    // 缓存配置
    $('#cfg-cache').checked = s.cache.enabled;
    $('#cfg-cache-size').value = s.cache.maxSize;
    $('#cfg-token-limit').value = s.risk.dailyLimit;
  } catch (e) { console.error('loadStatus', e); }
}

function setModeChip(mode) {
  const map = { fast: '快速返回', equal: '均等投票', weighted: '加权投票', deep: '深度合议' };
  $('#mode-chip').textContent = map[mode] || mode;
}

function renderPermNote(effective) {
  const map = {
    none: '无权限：仅工作区内操作 + 安全命令（不涉及系统底层）',
    medium: '中等：访问所有目录 + 高级Shell + 增删文件（系统核心除外）',
    full: '完全访问：任意命令 / 任意文件 / 系统配置'
  };
  $('#perm-note').textContent = '当前生效: ' + (map[effective] || effective);
}

function renderRoles(roles, selected, enabled) {
  const sel = $('#role-select');
  sel.innerHTML = '';
  // "无角色"选项 = 纯通用大模型（不注入任何系统提示）
  const none = document.createElement('option');
  none.value = ''; none.textContent = '（无角色 · 通用大模型）';
  if (!selected) none.selected = true;
  sel.appendChild(none);
  roles.forEach(r => {
    const o = document.createElement('option');
    o.value = r.id; o.textContent = r.name;
    if (r.id === selected) o.selected = true;
    sel.appendChild(o);
  });
  renderPersona(roles.find(r => r.id === selected));
}

function renderPersona(role) {
  const card = $('#persona-card');
  if (!role || !state.roleEnabled) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'flex';
  $('#persona-name').textContent = role.name || '-';
  $('#persona-greeting').textContent = role.greeting || '';
  $('#persona-tone').textContent = role.tone || '';
  const av = $('#persona-avatar');
  if (role.avatar) av.innerHTML = '<img src="' + escapeHtml(role.avatar) + '" alt="avatar">';
  else av.innerHTML = '◆';
}

let editingRoleId = null;

function openRoleModal(role) {
  editingRoleId = role ? role.id : null;
  $('#role-modal-title').textContent = role ? '编辑角色：' + role.name : '新建角色';
  $('#rm-name').value = role ? role.name : '';
  $('#rm-appearance').value = role ? (role.appearance||'') : '';
  $('#rm-tone').value = role ? (role.tone||'') : '';
  $('#rm-greeting').value = role ? (role.greeting||'') : '';
  $('#rm-style').value = role ? (role.style||'') : '';
  $('#rm-rules').value = role ? (role.rules||'') : '';
  $('#rm-forbidden').value = role ? (role.forbidden||'') : '';
  $('#rm-background').value = role ? (role.background||'') : '';
  $('#rm-avatar').value = role ? (role.avatar||'') : '';
  $('#role-modal').classList.remove('hidden');
}

async function saveRoleModal() {
  const body = {
    name: $('#rm-name').value.trim() || '未命名角色',
    appearance: $('#rm-appearance').value.trim(),
    tone: $('#rm-tone').value.trim(),
    greeting: $('#rm-greeting').value.trim(),
    style: $('#rm-style').value.trim(),
    rules: $('#rm-rules').value.trim(),
    forbidden: $('#rm-forbidden').value.trim(),
    background: $('#rm-background').value.trim(),
    avatar: $('#rm-avatar').value.trim()
  };
  try {
    if (editingRoleId) await api('/api/roles/' + encodeURIComponent(editingRoleId), { method: 'PUT', body });
    else await api('/api/roles', { method: 'POST', body });
    $('#role-modal').classList.add('hidden');
    toast('角色已保存');
    loadStatus();
  } catch (e) { toast('保存失败: ' + e.message); }
}

async function deleteCurrentRole() {
  const id = $('#role-select').value;
  if (!id) return;
  if (!confirm('确定删除角色「' + $('#role-select').options[$('#role-select').selectedIndex].text + '」？')) return;
  try {
    await api('/api/roles/' + encodeURIComponent(id), { method: 'DELETE' });
    toast('角色已删除');
    loadStatus();
  } catch (e) { toast('删除失败: ' + e.message); }
}

const GROUP_LABELS = { core: '核心', knowledge: '知识', persona: '人格', security: '安全', economy: '风控', ext: '扩展', ui: '界面' };

function renderFeatures(features) {
  const box = $('#features-list');
  if (!box) return;
  box.innerHTML = '';
  features.forEach(f => {
    const row = document.createElement('div');
    row.className = 'feature-row';
    row.innerHTML = `
      <div class="f-info">
        <b>${escapeHtml(f.label)}</b>
        <span class="f-group">${GROUP_LABELS[f.group] || f.group}</span>
        <p>${escapeHtml(f.desc || '')}</p>
      </div>
      <label class="switch"><input type="checkbox" class="f-toggle" data-id="${f.id}" ${f.enabled?'checked':''} ${f.group==='core'?'disabled':''}><span></span></label>
    `;
    box.appendChild(row);
  });
  box.querySelectorAll('.f-toggle').forEach(t => {
    t.addEventListener('change', async () => {
      try {
        await api('/api/features', { method: 'POST', body: { id: t.dataset.id, enabled: t.checked } });
        toast((t.checked ? '已开启：' : '已关闭：') + GROUP_LABELS[t.dataset.id] || t.dataset.id);
      } catch (e) { toast('操作失败: ' + e.message); t.checked = !t.checked; }
    });
  });
}

function renderModels(models) {
  const box = $('#models-list');
  box.innerHTML = '';
  models.forEach(m => {
    const card = document.createElement('div');
    card.className = 'model-card';
    card.dataset.id = m.id;
    card.innerHTML = `
      <div class="row"><label>名称</label><input class="m-name" value="${escapeHtml(m.name||'')}"></div>
      <div class="row"><label>模型 ID</label>
        <div class="model-id-row">
          <input class="m-model" value="${escapeHtml(m.model||'')}" placeholder="填模型ID，或点右侧自动检测">
          <button class="btn m-detect" type="button" title="自动检测该供应商可用模型">${icon('search')} 自动检测</button>
          <select class="m-detect-list hidden" title="选择检测到的模型"></select>
        </div>
      </div>
      <div class="row"><label>Base URL</label><input class="m-base" value="${escapeHtml(m.baseUrl||'')}"></div>
      <div class="row"><label>API Key（可粘贴）</label>
        <div class="key-row">
          <input class="m-key" type="password" autocomplete="off" spellcheck="false" value="${escapeHtml(m.apiKey || '')}" placeholder="输入 API Key">
          <button class="btn key-eye" type="button" title="显示/隐藏">${icon('eye')}</button>
        </div>
      </div>
      <div class="row"><label>权重</label><input class="m-weight" type="number" step="0.1" min="0" max="2" value="${m.weight||1}"></div>
      <div class="row"><label>思考控制</label><select class="m-think">
        <option value="native" ${m.think_control_mode==='native'?'selected':''}>native</option>
        <option value="prompt_override" ${m.think_control_mode==='prompt_override'?'selected':''}>prompt_override</option>
      </select></div>
      <label><input type="checkbox" class="m-enable" ${m.enabled?'checked':''}> 启用</label>
      <label><input type="checkbox" class="m-vision" ${m.vision?'checked':''}> 支持图形识别(vision)</label>
      <label><input type="radio" name="primary-model" class="m-primary" value="${escapeHtml(m.id)}" ${m.primary?'checked':''}> 设为主模型（合议协调者）</label>
      <div class="model-actions">
        <button class="btn m-test" style="margin-top:8px">🔌 测试连接</button>
        <button class="btn m-del" style="margin-top:8px">删除</button>
      </div>
      <div class="m-test-result" style="margin-top:6px;font-size:12px"></div>
    `;
    box.appendChild(card);
    card.querySelector('.key-eye').addEventListener('click', () => {
      const k = card.querySelector('.m-key');
      k.type = k.type === 'password' ? 'text' : 'password';
    });
    card.querySelector('.m-test').addEventListener('click', async (e) => {
      const btn = e.target;
      const resultEl = card.querySelector('.m-test-result');
      const cfg = {
        model: card.querySelector('.m-model').value,
        baseUrl: card.querySelector('.m-base').value,
        apiKey: card.querySelector('.m-key').value || (m.apiKey && m.apiKey !== '***' ? m.apiKey : '')
      };
      btn.disabled = true; btn.textContent = '测试中…'; resultEl.textContent = '';
      try {
        const rr = await api('/api/models/test', { method: 'POST', body: cfg });
        if (rr.ok) { resultEl.style.color = 'var(--ok)'; resultEl.textContent = '✅ 连接成功 (' + rr.latency + 'ms, model=' + (rr.model||'') + ')'; }
        else { resultEl.style.color = 'var(--err)'; resultEl.textContent = '❌ 连接失败: ' + (rr.error || '') + ' (' + rr.latency + 'ms)'; }
      } catch (e2) { resultEl.style.color = 'var(--err)'; resultEl.textContent = '❌ ' + e2.message; }
      finally { btn.disabled = false; btn.textContent = '🔌 测试连接'; }
    });
    // 自动检测模型列表
    card.querySelector('.m-detect').addEventListener('click', async (e) => {
      const btn = e.target;
      const sel = card.querySelector('.m-detect-list');
      const cfg = {
        baseUrl: card.querySelector('.m-base').value,
        apiKey: card.querySelector('.m-key').value || (m.apiKey && m.apiKey !== '***' ? m.apiKey : '')
      };
      btn.disabled = true; btn.textContent = '检测中…';
      try {
        const rr = await api('/api/models/list', { method: 'POST', body: cfg });
        if (rr.ok && rr.models && rr.models.length) {
          sel.innerHTML = '<option value="">选择模型（共 ' + rr.count + ' 个）</option>' +
            rr.models.map(x => '<option value="' + escapeHtml(x) + '">' + escapeHtml(x) + '</option>').join('');
          sel.classList.remove('hidden');
          toast('检测到 ' + rr.count + ' 个模型');
        } else {
          sel.classList.add('hidden');
          toast('未检测到模型: ' + (rr.error || ''));
        }
      } catch (e2) { sel.classList.add('hidden'); toast('检测失败: ' + e2.message); }
      finally { btn.disabled = false; btn.textContent = '🔍 自动检测'; }
    });
    // 选择检测到的模型 → 填入输入框
    card.querySelector('.m-detect-list').addEventListener('change', (e) => {
      if (e.target.value) card.querySelector('.m-model').value = e.target.value;
      e.target.classList.add('hidden');
    });
  });
}

// ---------- 设置 ----------
function openSettings() { $('#settings-modal').classList.remove('hidden'); }
function closeSettings() { $('#settings-modal').classList.add('hidden'); }

async function saveModels() {
  const primaryId = document.querySelector('input[name="primary-model"]:checked')?.value;
  const models = $$('.model-card').map(card => ({
    id: card.dataset.id || card.querySelector('.m-name').value,
    name: card.querySelector('.m-name').value,
    model: card.querySelector('.m-model').value,
    baseUrl: card.querySelector('.m-base').value,
    apiKey: card.querySelector('.m-key').value,
    weight: parseFloat(card.querySelector('.m-weight').value) || 1,
    enabled: card.querySelector('.m-enable').checked,
    vision: card.querySelector('.m-vision') ? card.querySelector('.m-vision').checked : false,
    think_control_mode: card.querySelector('.m-think').value,
    primary: card.dataset.id === primaryId || card.querySelector('.m-primary')?.checked
  }));
  try {
    await api('/api/config', { method: 'POST', body: { models } });
    toast('模型已保存' + (primaryId ? '，主模型: ' + primaryId : ''));
  } catch (e) { toast('保存失败: ' + e.message); }
}

async function saveNet() {
  const host = $('#cfg-host').value;
  const body = {
    server: { host, port: parseInt($('#cfg-port').value) || 3088, allowLan: host === '0.0.0.0' }
  };
  try {
    await api('/api/config', { method: 'POST', body });
    toast('网络设置已保存，重启生效');
  } catch (e) { toast('保存失败: ' + e.message); }
}

// ---------- 初始化 ----------
async function init() {
  // 兜底：无论初始化是否出错，8 秒后一定撤掉启动遮罩，避免卡在加载页
  setTimeout(() => { try { hideBootLoader(); } catch (e) {} }, 8000);
  applyTheme(state.theme);
  loadBgPref();

  // 事件绑定
  $('#theme-toggle').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  $('#settings-toggle').addEventListener('click', openSettings);
  // 左侧历史会话面板
  $('#new-session-btn2').addEventListener('click', () => newConversation());
  // 移动端左侧栏抽屉开关（顶栏☰）
  if ($('#sidebar-toggle')) $('#sidebar-toggle').addEventListener('click', () => {
    const sb = $('#left-sidebar');
    sb.classList.toggle('open');
    const bd = $('.ls-backdrop');
    if (sb.classList.contains('open')) {
      if (!bd) {
        const b = document.createElement('div');
        b.className = 'ls-backdrop';
        b.addEventListener('click', () => { sb.classList.remove('open'); b.remove(); });
        document.body.appendChild(b);
      }
    } else if (bd) { bd.remove(); }
  });
  $('#ls-settings-btn').addEventListener('click', openSettings);
  // 会话搜索（只过滤本地缓存，不重新请求）
  const lsSearch = $('#ls-search-input');
  if (lsSearch) {
    lsSearch.addEventListener('input', () => renderSessionHistory(lsSearch.value));
    lsSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { lsSearch.value = ''; renderSessionHistory(''); }
    });
  }
  // 历史会话点击切换
  $('#ls-history').addEventListener('click', async (e) => {
    const item = e.target.closest('.ls-item');
    if (!item || !item.dataset.id) return;
    switchSession(item.dataset.id);
  });
  // 原顶栏新会话按钮
  const newConversation = async () => {
    try { await api('/api/session/clear', { method: 'POST', body: { sessionId: state.sessionId } }); } catch(e){}
    state.sessionId = 's-' + Date.now().toString(36);
    localStorage.setItem('conclave_session', state.sessionId);
    $('#messages').innerHTML = '';
    // 新会话直接回到欢迎页，不再塞一条系统提示
    renderEmptyState();
    loadSessionHistory();
  };
  if ($('#new-session-btn')) $('#new-session-btn').addEventListener('click', newConversation);
  // 切换会话：加载历史消息
  const switchSession = async (id) => {
    state.sessionId = id;
    localStorage.setItem('conclave_session', id);
    $('#messages').innerHTML = '';
    clearEmptyState();
    try {
      const r = await api('/api/session/messages', { method: 'POST', body: { sessionId: id } });
      const hist = r.history || [];
      hist.forEach(h => {
        if (h.role === 'user') addMessage(h.content, 'user', { role: '我' });
        else if (h.role === 'assistant') addMessage(h.content, 'model', {});
      });
      // 空会话回到欢迎页
      if (!hist.length) renderEmptyState();
    } catch (e) { /* ignore */ }
    // 高亮当前项
    $('.ls-item').forEach(x => x.classList.toggle('active', x.dataset.id === id));
    loadSessionHistory();
  };
  $('#modal-close').addEventListener('click', closeSettings);
  $('#settings-modal').addEventListener('click', (e) => { if (e.target === $('#settings-modal')) closeSettings(); });
  $('#send-btn').addEventListener('click', () => {
    if ($('#send-btn').dataset.mode === 'stop') { stopRun(); return; }
    sendMessage();
  });

  // 会话导出
  $('#export-md-btn').addEventListener('click', () => exportSession('md'));
  $('#export-json-btn').addEventListener('click', () => exportSession('json'));

  // 快捷键：Ctrl/Cmd + K 聚焦输入、+ N 新会话、+ , 打开设置
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const key = String(e.key || '').toLowerCase();
    if (key === 'k') {
      e.preventDefault();
      openPalette();
    } else if (key === 'n') {
      e.preventDefault();
      newConversation();
    } else if (key === ',') {
      e.preventDefault();
      openSettings();
    }
  });

  // 命令面板
  const paletteInput = $('#palette-input');
  if (paletteInput) {
    paletteInput.addEventListener('input', () => renderPalette(paletteInput.value));
    paletteInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); movePalette(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); movePalette(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); runPalette(); }
      else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    });
  }
  const paletteList = $('#palette-list');
  if (paletteList) {
    paletteList.addEventListener('mousemove', (e) => {
      const item = e.target.closest('.palette-item');
      if (!item) return;
      paletteIndex = Number(item.dataset.idx) || 0;
      $$('#palette-list .palette-item').forEach((el, i) => el.classList.toggle('active', i === paletteIndex));
    });
    paletteList.addEventListener('click', (e) => {
      const item = e.target.closest('.palette-item');
      if (!item) return;
      paletteIndex = Number(item.dataset.idx) || 0;
      runPalette();
    });
  }
  const paletteModal = $('#palette-modal');
  if (paletteModal) {
    paletteModal.addEventListener('click', (e) => { if (e.target === paletteModal) closePalette(); });
  }

  // 手动压缩上下文
  $('#compact-btn').addEventListener('click', async () => {
    try {
      const r = await api('/api/compact', { method: 'POST', body: { sessionId: state.sessionId } });
      toast(r.ok ? ('已压缩 ' + r.dropped + ' 条早期对话') : (r.error || '无需压缩'));
      loadStatus();
    } catch (e) { toast('压缩失败: ' + e.message); }
  });

  // 审批弹窗三选项
  $('#approval-allow-once').addEventListener('click', () => decideApproval(true, false));
  $('#approval-allow-remember').addEventListener('click', () => decideApproval(true, true));
  $('#approval-deny').addEventListener('click', () => decideApproval(false, false));
  $('#approval-note').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); decideApproval(false, false); }
  });

  // 回滚：事件委托，避免每条消息重复绑定
  $('#messages').addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('.restore-btn');
    if (!btn) return;
    const ck = btn.dataset.ck;
    if (!ck) return;
    if (!window.confirm('回滚到这条消息之前？\n\n会还原被修改的文件，对话不会被撤销。\n（通过持久化 shell 直接改的文件不在追踪范围内）')) return;
    try {
      const r = await api('/api/checkpoints/restore', { method: 'POST', body: { sessionId: state.sessionId, id: ck } });
      const okCount = (r.results || []).filter(x => x.ok).length;
      const bad = (r.results || []).filter(x => !x.ok);
      toast('已回滚 ' + okCount + ' 个文件' + (bad.length ? '，' + bad.length + ' 个失败' : ''));
    } catch (err) { toast('回滚失败: ' + err.message); }
  });
  $('#input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });
  $('#input').addEventListener('input', autoResize);

  // 侧边栏模式
  $('#mode-select').addEventListener('change', async () => {
    const m = $('#mode-select').value; setModeChip(m);
    try { await api('/api/config', { method: 'POST', body: { deliberation: { mode: m } } }); }
    catch(e){ toast(e.message); }
  });
  // 推理强度滑块：拖动时连续跟手，松手吸附到最近档位
  const effortSlider = $('#effort-slider');
  if (effortSlider) {
    effortSlider.addEventListener('input', (e) => applyEffort(Number(e.target.value), false));
    effortSlider.addEventListener('change', (e) => {
      const snapped = Math.round(Number(e.target.value));
      applyEffort(snapped, true);
      // 让滑块自己滑到档位上（CSS 有过渡）
      e.target.value = String(snapped);
      applyEffort(snapped, false);
    });
    applyEffort(Number(effortSlider.value), false);
  }

  // 触发器与面板
  const effortTrigger = $('#effort-trigger');
  if (effortTrigger) {
    effortTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const pop = $('#effort-pop');
      if (pop.classList.contains('hidden')) openEffortPop();
      else closeEffortPop();
    });
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#effort-pop') && !e.target.closest('#effort-trigger')) closeEffortPop();
  });
  const efModels = $('#ef-models');
  if (efModels) {
    efModels.addEventListener('click', (e) => {
      const item = e.target.closest('.ef-model');
      if (!item) return;
      state.selectedModel = item.dataset.id || '';
      renderModelPicker();
      const label = item.querySelector('.ef-model-name');
      toast('模型：' + (state.selectedModel ? (label ? label.textContent : state.selectedModel) : '自动选择'));
    });
  }
  $('#think-mode').addEventListener('change', async () => {
    try { await api('/api/config', { method: 'POST', body: { think: { controlMode: $('#think-mode').value } } }); }
    catch(e){ toast(e.message); }
  });
  $('#role-select').addEventListener('change', async () => {
    const id = $('#role-select').value;
    try {
      await api('/api/roles/select', { method: 'POST', body: { id } });
      const d = await api('/api/roles');
      renderPersona(d.roles.find(r => r.id === id));
    }
    catch(e){ toast(e.message); }
  });
  $('#role-enable').addEventListener('change', async () => {
    try { await api('/api/roles/enabled', { method: 'POST', body: { enabled: $('#role-enable').checked } }); }
    catch(e){ toast(e.message); }
  });
  $('#role-refresh').addEventListener('click', async () => { await loadStatus(); toast('角色已刷新'); });
  $('#role-new').addEventListener('click', () => openRoleModal(null));
  $('#role-edit').addEventListener('click', async () => {
    const id = $('#role-select').value;
    try {
      const d = await api('/api/roles');
      const role = d.roles.find(r => r.id === id);
      openRoleModal(role);
    } catch (e) { toast(e.message); }
  });
  $('#role-del').addEventListener('click', deleteCurrentRole);
  // AI 角色生成器
  $('#role-gen-btn').addEventListener('click', async () => {
    const desc = $('#role-gen-input').value.trim();
    if (!desc) { toast('请先描述你想要的角色'); return; }
    $('#role-gen-btn').disabled = true;
    $('#role-gen-btn').textContent = '生成中…';
    try {
      const r = await api('/api/roles/generate', { method: 'POST', body: { description: desc } });
      toast('角色「' + r.name + '」已生成并启用');
      $('#role-gen-input').value = '';
      await loadStatus();
    } catch (e) { toast('生成失败: ' + e.message); }
    finally { $('#role-gen-btn').disabled = false; $('#role-gen-btn').textContent = '生成角色'; }
  });
  $('#role-modal-close').addEventListener('click', () => $('#role-modal').classList.add('hidden'));
  $('#role-modal').addEventListener('click', (e) => { if (e.target === $('#role-modal')) $('#role-modal').classList.add('hidden'); });
  $('#rm-save').addEventListener('click', saveRoleModal);
  // GUI Agent 配置（互斥模式）
  const guiSaveConfig = async () => {
    const enabled = $('#gui-enable').checked;
    const mode = enabled ? ($('#gui-mode-interval').checked ? 'interval' : $('#gui-mode-auto').checked ? 'auto' : 'none') : 'none';
    const interval = parseFloat($('#gui-interval').value) || 1.0;
    try {
      await api('/api/gui/agent/config', { method: 'POST', body: { enabled, mode, interval } });
      toast(mode === 'none' ? 'GUI 能力已关闭' : mode === 'interval' ? '定时截图模式已启用（' + interval + ' 次/秒）' : '自动化模式已启用（模型自主截图）');
    } catch (e) { toast('保存失败: ' + e.message); }
  };
  $('#gui-enable').addEventListener('change', () => {
    if (!$('#gui-enable').checked) { $('#gui-mode-interval').checked = false; $('#gui-mode-auto').checked = false; }
    else if (!$('#gui-mode-interval').checked && !$('#gui-mode-auto').checked) $('#gui-mode-interval').checked = true;
    guiSaveConfig();
  });
  // 互斥：选了一个就取消另一个；都不选 = 关闭
  $('#gui-mode-interval').addEventListener('change', (e) => { if (e.target.checked) { $('#gui-mode-auto').checked = false; $('#gui-enable').checked = true; } else if (!$('#gui-mode-auto').checked) { $('#gui-enable').checked = false; } guiSaveConfig(); });
  $('#gui-mode-auto').addEventListener('change', (e) => { if (e.target.checked) { $('#gui-mode-interval').checked = false; $('#gui-enable').checked = true; } else if (!$('#gui-mode-interval').checked) { $('#gui-enable').checked = false; } guiSaveConfig(); });
  $('#gui-interval').addEventListener('change', guiSaveConfig);
  // GUI Agent 运行
  $('#gui-agent-run').addEventListener('click', async () => {
    const task = $('#gui-agent-task').value.trim();
    if (!task) { toast('请描述任务'); return; }
    const logBox = $('#gui-agent-log');
    const btn = $('#gui-agent-run');
    btn.disabled = true; btn.textContent = '运行中…';
    logBox.innerHTML = '<div class="ga-step">⏳ 启动 GUI Agent（截图→识别→操作循环）</div>';
    try {
      const mode = $('#gui-mode-interval').checked ? 'interval' : $('#gui-mode-auto').checked ? 'auto' : 'none';
      const interval = parseFloat($('#gui-interval').value) || 1.0;
      const r = await api('/api/gui/agent', { method: 'POST', body: { task, maxSteps: 8, mode, interval } });
      if (r.ok) {
        logBox.innerHTML = '';
        (r.steps || []).forEach(st => {
          const d = document.createElement('div');
          d.className = 'ga-step' + (st.done ? ' done' : '');
          d.textContent = '步骤' + st.step + ': ' + (st.done ? '✅ ' : '') + (st.action ? (st.action.action + ' ' + (st.action.x!=null?'('+st.action.x+','+st.action.y+')':'') + (st.action.text?' "'+st.action.text+'"':'')) : st.note || '');
          logBox.appendChild(d);
        });
        const fin = document.createElement('div');
        fin.className = 'ga-step done';
        fin.textContent = r.done ? '✅ 任务完成: ' + (r.summary || '') : 'ℹ️ ' + (r.note || '未完成');
        logBox.appendChild(fin);
      } else {
        logBox.innerHTML = '<div class="ga-step">❌ ' + (r.error || '执行失败') + '</div>';
      }
    } catch (e) {
      logBox.innerHTML = '<div class="ga-step">❌ ' + e.message + '</div>';
    } finally {
      btn.disabled = false; btn.textContent = '▶ 运行 GUI Agent';
    }
  });
  $('#rag-enable').addEventListener('change', async () => { try { await api('/api/kb/enabled', { method:'POST', body:{ enabled: $('#rag-enable').checked } }); } catch(e){toast(e.message);} });
  $('#search-enable').addEventListener('change', async () => {
    try { await api('/api/config', { method:'POST', body:{ search:{ enabled: $('#search-enable').checked } } }); toast('搜索已' + ($('#search-enable').checked?'开启':'关闭')); }
    catch(e){ toast(e.message); }
  });
  $('#perm-select').addEventListener('change', async () => {
    try { await api('/api/config', { method: 'POST', body: { permissions: $('#perm-select').value } }); await loadStatus(); toast('权限已更新'); }
    catch(e){ toast(e.message); }
  });
  $('#cfg-perm').addEventListener('change', () => { $('#perm-select').value = $('#cfg-perm').value; });

  // 设置 tabs
  $$('.tab').forEach(t => t.addEventListener('click', () => {
    $$('.tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    $$('.tab-panel').forEach(p => p.classList.add('hidden'));
    $('#panel-' + t.dataset.tab).classList.remove('hidden');
  }));

  // 设置按钮
  $('#add-model-btn').addEventListener('click', () => {
    const box = $('#models-list');
    const card = document.createElement('div');
    card.className = 'model-card';
    card.dataset.id = 'model-' + Date.now();
    card.innerHTML = `
      <div class="row"><label>名称</label><input class="m-name" value="新模型"></div>
      <div class="row"><label>模型 ID</label><input class="m-model" value=""></div>
      <div class="row"><label>Base URL</label><input class="m-base" value="https://api.openai.com/v1"></div>
      <div class="row"><label>API Key（可粘贴）</label>
        <div class="key-row">
          <input class="m-key" type="text" autocomplete="off" spellcheck="false">
          <button class="btn key-eye" type="button" title="显示/隐藏">${icon('eye')}</button>
        </div>
      </div>
      <div class="row"><label>权重</label><input class="m-weight" type="number" step="0.1" min="0" max="2" value="1"></div>
      <div class="row"><label>思考控制</label><select class="m-think">
        <option value="native">native</option><option value="prompt_override">prompt_override</option>
      </select></div>
      <label><input type="checkbox" class="m-enable" checked> 启用</label>
      <label><input type="checkbox" class="m-vision"> 支持图形识别(vision)</label>
      <button class="btn m-del" style="margin-top:8px">删除</button>
    `;
    box.appendChild(card);
    card.querySelector('.key-eye').addEventListener('click', () => {
      const k = card.querySelector('.m-key');
      k.type = k.type === 'password' ? 'text' : 'password';
    });
    card.querySelector('.m-del').addEventListener('click', () => card.remove());
  });
  $('#save-models-btn').addEventListener('click', saveModels);
  $('#save-net-btn').addEventListener('click', saveNet);
  $('#set-password-btn').addEventListener('click', async () => {
    const p = prompt('设置登录密码（至少 6 位，请自行设计并牢记）：');
    if (!p) return;
    try {
      await api('/api/setup/password', { method:'POST', body:{ password: p } });
      // 设置密码成功后，自动开放局域网（已满足安全锁要求）
      await api('/api/config', { method:'POST', body:{ server:{ host: $('#cfg-host').value, port: parseInt($('#cfg-port').value)||3088 } } });
      toast('密码已设置，局域网已开放（重启生效）');
      $('#risk-check').classList.add('hidden');
      $('#set-password-btn').style.display = 'none';
    } catch(e){ toast(e.message); }
  });
  $('#confirm-risk-btn').addEventListener('click', async () => {
    if (!$('#risk-ack').checked) { toast('请先勾选确认风险'); return; }
    try {
      await api('/api/setup/risks', { method:'POST', body:{ acknowledged: true } });
      await api('/api/config', { method:'POST', body:{ server:{ host: $('#cfg-host').value, port: parseInt($('#cfg-port').value)||3088 } } });
      toast('已确认风险并开放局域网，重启生效');
    } catch(e){ toast(e.message); }
  });

  // 缓存
  $('#cache-clear-btn').addEventListener('click', async () => { await api('/api/cache/clear',{method:'POST'}); toast('缓存已清空'); loadStatus(); });
  $('#cache-export-btn').addEventListener('click', async () => {
    const r = await api('/api/cache/export');
    const blob = new Blob([r.data], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cache-backup.json'; a.click();
  });
  $('#cache-import-btn').addEventListener('click', () => $('#cache-import-file').click());
  $('#cache-import-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const text = await f.text();
    try { await api('/api/cache/import', { method:'POST', body:{ data: text } }); toast('缓存已导入'); loadStatus(); } catch(err){ toast('导入失败: '+err.message); }
  });

  // 主题与背景 + 侧边栏位置
  $$('.theme-btn').forEach(b => b.addEventListener('click', () => applyTheme(b.dataset.theme)));
  $$('.sb-pos').forEach(b => b.addEventListener('click', () => applySidebarPos(b.dataset.pos)));
  applySidebarPos(state.sidebarPos);
  $('#upload-bg-btn').addEventListener('click', () => $('#bg-file').click());
  $('#bg-file').addEventListener('change', (e) => {
    const f = e.target.files[0]; if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.bg.url = reader.result; state.bg.enabled = true; applyBg(); saveBgPref(); toast('背景已应用');
    };
    reader.readAsDataURL(f);
  });
  $('#bg-opacity').addEventListener('input', () => { state.bg.opacity = parseInt($('#bg-opacity').value); $('#bg-opacity-val').textContent = state.bg.opacity; applyBg(); saveBgPref(); });
  $('#bg-blur').addEventListener('input', () => { state.bg.blur = parseInt($('#bg-blur').value); $('#bg-blur-val').textContent = state.bg.blur; applyBg(); saveBgPref(); });
  $('#bg-reset-btn').addEventListener('click', () => { state.bg = { enabled:false, url:'', opacity:30, blur:0 }; saveBgPref(); applyBg(); toast('已恢复默认背景'); });
  $('#save-all-btn').addEventListener('click', async () => {
    try {
      await api('/api/config', { method:'POST', body:{
        cache:{ enabled: $('#cfg-cache').checked, maxSize: parseInt($('#cfg-cache-size').value)||500 },
        risk:{ dailyTokenLimit: parseInt($('#cfg-token-limit').value)||1000000 },
        permissions: $('#cfg-perm').value,
        ui:{ theme: state.theme }
      }});
      await saveModels();
      toast('设置已保存');
      closeSettings();
      loadStatus();
    } catch(e){ toast('保存失败: '+e.message); }
  });

  // 首次加载：等状态和历史回来再露出界面，最多等 5 秒兜底
  const bootStart = Date.now();
  await Promise.race([
    Promise.all([loadStatus(), loadSessionHistory()]),
    new Promise(r => setTimeout(r, 5000))
  ]);
  // 本地服务通常几十毫秒就返回，启动动画一闪而过等于没有；给个最小停留时间
  const elapsed = Date.now() - bootStart;
  if (elapsed < 700) await new Promise(r => setTimeout(r, 700 - elapsed));
  autoResize();
  renderEmptyState();
  setupSelectionReply();
  hideBootLoader();
}

function hideBootLoader() {
  const el = document.getElementById('boot-loader');
  if (!el) return;
  el.classList.add('done');
  setTimeout(() => { try { el.remove(); } catch (e) {} }, 700);
}

document.addEventListener('DOMContentLoaded', init);
