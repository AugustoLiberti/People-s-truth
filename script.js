const API = '/api/votes';
let currentQuestion = 0;
let shownAt = Date.now();
let userName = '';
let currentVoterId = null;   // one fresh anonymous id per person, kept only in memory

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $app = () => document.getElementById('app');

/* ---------- identity (one anonymous id per participant) ---------- */
function newVoterId() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
}
const voterId = () => currentVoterId || (currentVoterId = newVoterId());

/* ---------- sending votes (with offline retry queue) ---------- */
const getPending = () => { try { return JSON.parse(localStorage.getItem('pt_pending') || '{}'); } catch { return {}; } };
const setPending = p => localStorage.setItem('pt_pending', JSON.stringify(p));

async function doFlush() {
  const queue = getPending();
  for (const qid of Object.keys(queue)) {
    const item = queue[qid];
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item), keepalive: true });
      if (r.ok || r.status === 400) {           // 400 = invalid, retrying won't help
        const cur = getPending();
        if (cur[qid] && cur[qid].clientTs === item.clientTs) { delete cur[qid]; setPending(cur); }
      }
    } catch { /* offline: keep it queued */ }
  }
}
let flushChain = Promise.resolve();
const flushPending = () => (flushChain = flushChain.then(doFlush));

async function fetchStats() {
  await flushPending();                         // make sure my own votes are counted first
  const r = await fetch(API, { cache: 'no-store' });
  if (!r.ok) throw new Error('stats ' + r.status);
  return r.json();
}

/* ---------- quiz ---------- */
function askForName() {
  $app().innerHTML = `
    <div class="fade-in">
      <h1 class="text-4xl font-bold mb-4">People's Truth</h1>
      <p id="participants" class="text-sm text-gray-500 mb-4">&nbsp;</p>
      <h2 class="text-2xl font-bold mb-4">What’s your name?</h2>
      <input id="nameInput" placeholder="Enter your name" class="w-full px-4 py-2 mb-4 border rounded">
      <button onclick="startQuiz()" class="px-6 py-2 bg-blue-600 text-white rounded">Start Quiz</button>
    </div>`;
  fetchStats().then(s => {
    const el = document.getElementById('participants');
    if (el) el.textContent = `Total participants: ${s.participants}`;
  }).catch(() => {});
}

function startQuiz() {
  const name = document.getElementById('nameInput').value.trim();
  if (!name) { alert('Please enter your name.'); return; }
  userName = name;
  currentVoterId = newVoterId();                 // new person = new voter
  Object.keys(localStorage).filter(k => k.startsWith('vote_')).forEach(k => localStorage.removeItem(k));
  currentQuestion = 0;
  showQuestion();
}

function showQuestion() {
  const total = questions.length;
  if (currentQuestion >= total) return showFinalResults();
  const q = questions[currentQuestion];
  const prev = localStorage.getItem('vote_' + q.id);
  const pct = Math.round((currentQuestion / total) * 100);
  shownAt = Date.now();
  $app().innerHTML = `
    <div class="fade-in">
      <h1 class="text-3xl font-bold mb-2">People's Truth</h1>
      <div class="w-full bg-gray-200 h-1 mb-4"><div class="bg-blue-500 h-1" style="width:${pct}%"></div></div>
      <h2 class="text-xl font-semibold mb-6">${esc(q.question)}</h2>
      <div class="flex gap-4 justify-center">
        <button onclick="vote(${q.id},'A')" class="flex-1 py-4 ${prev==='A'?'bg-green-100':'bg-white'} text-gray-800 border rounded hover:bg-gray-100">${esc(q.optionA)} ${prev==='A'?'✅':''}</button>
        <button onclick="vote(${q.id},'B')" class="flex-1 py-4 ${prev==='B'?'bg-green-100':'bg-white'} text-gray-800 border rounded hover:bg-gray-100">${esc(q.optionB)} ${prev==='B'?'✅':''}</button>
      </div>
      ${currentQuestion>0?'<button onclick="prevQuestion()" class="mt-6 px-4 py-2 bg-gray-300 rounded">Back</button>':''}
    </div>`;
}

function vote(id, opt) {
  localStorage.setItem('vote_' + id, opt);
  const queue = getPending();
  queue[voterId() + ':' + id] = {
    questionId: id,
    choice: opt,
    voterId: voterId(),
    clientTs: Date.now(),
    timeTakenSec: Math.round((Date.now() - shownAt) / 100) / 10,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    deviceType: /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'desktop'
  };
  setPending(queue);
  flushPending();
  currentQuestion++;
  showQuestion();
}

function prevQuestion() { if (currentQuestion > 0) { currentQuestion--; showQuestion(); } }

function showFinalResults() {
  const name = esc(userName);
  $app().innerHTML = `
    <div class="fade-in">
      <h1 class="text-3xl font-bold mb-2">People's Truth</h1>
      <h2 class="text-2xl mb-4">${name}, your journey ends here.</h2>
      <div class="flex gap-4 justify-center mb-4">
        <button onclick="showAnalytics()" class="px-4 py-2 bg-teal-600 text-white rounded">🧮 See what the world answered</button>
        <button onclick="restart()" class="px-4 py-2 bg-blue-500 text-white rounded">Next person</button>
      </div>
    </div>`;
}

/* ---------- results: how you compare with everyone ---------- */
let resultsItems = [];
let resultsFilter = 'all';

function pctPair(a, b) {
  const t = a + b, pa = t ? Math.round(a / t * 100) : 0;
  return [pa, t ? 100 - pa : 0];
}

function voteRow(label, count, pct, isMine) {
  return `
    <div class="mb-2">
      <div class="flex justify-between items-center text-sm mb-1">
        <span class="${isMine ? 'font-semibold' : 'text-gray-600'}">${esc(label)}${isMine ? ' <span class="text-xs px-2 py-0.5 rounded bg-blue-600 text-white">You</span>' : ''}</span>
        <span class="${isMine ? 'font-semibold' : 'text-gray-600'}">${pct}% <span class="text-gray-400 font-normal">(${count})</span></span>
      </div>
      <div class="h-3 bg-gray-200 rounded overflow-hidden"><div class="h-3 ${isMine ? 'bg-blue-600' : 'bg-gray-400'}" style="width:${pct}%"></div></div>
    </div>`;
}

const SIDE_TAG = {
  with:    ['bg-green-100 text-green-800',  '✅ You’re with the majority'],
  against: ['bg-orange-100 text-orange-800','🦄 You’re in the minority'],
  even:    ['bg-yellow-100 text-yellow-800','⚖️ Dead even']
};
const VERDICT_TEXT = { definitive: '✔ Definitive answer', leaning: 'Leaning', tossup: 'Too close to call', collecting: 'Few votes so far' };

function questionCard(x) {
  const { q, s, mine, side } = x;
  const [pa, pb] = pctPair(s.a, s.b);
  const tag = side ? `<span class="text-xs px-2 py-1 rounded whitespace-nowrap ${SIDE_TAG[side][0]}">${SIDE_TAG[side][1]}</span>` : '';
  return `
    <div class="text-left border rounded-xl p-4 mb-3 bg-white">
      <div class="flex justify-between items-start gap-2 mb-3">
        <span class="font-semibold">${esc(q.question)}</span>${tag}
      </div>
      ${voteRow(q.optionA, s.a, pa, mine === 'A')}
      ${voteRow(q.optionB, s.b, pb, mine === 'B')}
      <div class="flex justify-between text-xs text-gray-500 mt-2">
        <span>🗳️ ${s.total} ${s.total === 1 ? 'vote' : 'votes'}</span>
        <span>${VERDICT_TEXT[s.status] || ''}</span>
      </div>
    </div>`;
}

function renderResultsList() {
  const list = {
    all: resultsItems,
    with: resultsItems.filter(x => x.side === 'with'),
    against: resultsItems.filter(x => x.side === 'against').sort((x, y) => x.share - y.share)
  }[resultsFilter];
  document.getElementById('resultsList').innerHTML =
    list.map(questionCard).join('') || '<p class="text-gray-500 py-6">Nothing here yet.</p>';
  document.querySelectorAll('[data-filter]').forEach(b => {
    const on = b.dataset.filter === resultsFilter;
    b.className = 'px-3 py-1 rounded-full text-sm border ' + (on ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700');
  });
}

function setResultsFilter(f) { resultsFilter = f; renderResultsList(); }

async function showAnalytics() {
  $app().innerHTML = '<div class="p-6 text-gray-500">Loading results…</div>';
  let data;
  try { data = await fetchStats(); }
  catch {
    $app().innerHTML = `<div class="p-6"><p class="mb-4">Couldn't load the results.</p>
      <button onclick="showAnalytics()" class="px-4 py-2 bg-blue-500 text-white rounded">Retry</button></div>`;
    return;
  }
  const byId = new Map(data.questions.map(s => [s.id, s]));
  resultsItems = questions.map(q => {
    const s = byId.get(q.id) || { a: 0, b: 0, total: 0, status: 'collecting', leader: null };
    const mine = localStorage.getItem('vote_' + q.id);
    const mineCount = mine === 'A' ? s.a : mine === 'B' ? s.b : 0;
    const other = s.total - mineCount;
    const side = mine && s.total ? (mineCount > other ? 'with' : mineCount < other ? 'against' : 'even') : null;
    const share = mine && s.total ? Math.round(mineCount / s.total * 100) : null;
    return { q, s, mine, side, share };
  });
  resultsFilter = 'all';

  const answered = resultsItems.filter(x => x.share !== null);
  const withN = answered.filter(x => x.side === 'with').length;
  const againstN = answered.filter(x => x.side === 'against').length;
  const avg = answered.length ? Math.round(answered.reduce((t, x) => t + x.share, 0) / answered.length) : null;
  const persona = avg === null ? null
    : avg >= 60 ? ['🤝', 'Team Mainstream', 'You usually think like the crowd.']
    : avg >= 45 ? ['⚖️', 'Balanced Thinker', 'You’re right in the middle of the crowd.']
    : ['🦄', 'Free Thinker', 'You often go your own way.'];
  const name = esc(userName);
  const shareText = encodeURIComponent(avg === null
    ? "Check out People's Truth! Which side are you on?"
    : `I picked the same as ${avg}% of voters on People's Truth. What about you?`);

  $app().innerHTML = `
    <div class="fade-in">
      <h1 class="text-3xl font-bold mb-1">${name ? name + ', here’s how you compare' : 'How you compare'}</h1>
      <p class="text-sm text-gray-500 mb-4">${data.participants} participants · ${data.totalVotes} votes</p>
      ${persona ? `
      <div class="rounded-2xl bg-blue-50 border border-blue-100 p-4 mb-4">
        <div class="text-4xl mb-1">${persona[0]}</div>
        <div class="text-xl font-bold">${persona[1]}</div>
        <div class="text-sm text-gray-600 mb-3">${persona[2]}</div>
        <div class="flex justify-center gap-6 text-center">
          <div><div class="text-2xl font-bold">${avg}%</div><div class="text-xs text-gray-500">picked the same as you, on average</div></div>
          <div><div class="text-2xl font-bold">${withN}/${answered.length}</div><div class="text-xs text-gray-500">answers with the majority</div></div>
        </div>
      </div>` : ''}
      <div class="flex gap-2 justify-center mb-4">
        <button data-filter="all" onclick="setResultsFilter('all')">All (${resultsItems.length})</button>
        <button data-filter="with" onclick="setResultsFilter('with')">With the majority (${withN})</button>
        <button data-filter="against" onclick="setResultsFilter('against')">In the minority (${againstN})</button>
      </div>
      <div id="resultsList"></div>
      <p class="text-xs text-gray-400 mt-2">“Definitive” = at least ${data.rules.definitiveVotes} votes and a majority that holds with 95% confidence.</p>
      <div class="mt-6 flex gap-2 justify-center flex-wrap">
        <a href="https://twitter.com/intent/tweet?text=${shareText}&url=${encodeURIComponent(location.href)}" target="_blank" class="px-3 py-2 bg-blue-400 text-white rounded">Twitter</a>
        <a href="https://api.whatsapp.com/send?text=${shareText}%20${encodeURIComponent(location.href)}" target="_blank" class="px-3 py-2 bg-green-500 text-white rounded">WhatsApp</a>
        <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(location.href)}" target="_blank" class="px-3 py-2 bg-blue-800 text-white rounded">Facebook</a>
        <button onclick="copyLink()" class="px-3 py-2 bg-gray-300 text-black rounded">Copy Link</button>
      </div>
      <button onclick="restart()" class="mt-6 px-4 py-2 bg-blue-500 text-white rounded">Next person</button>
    </div>`;
  renderResultsList();
}

function copyLink() { navigator.clipboard.writeText(window.location.href); }
function restart() { currentQuestion = 0; askForName(); }
document.addEventListener('DOMContentLoaded', () => { flushPending(); askForName(); });
