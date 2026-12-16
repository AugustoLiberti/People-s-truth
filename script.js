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

/* ---------- dashboard (all voters) ---------- */
const STATUS = {
  definitive: { label: 'Definitive',        cls: 'bg-green-100 text-green-800',  title: 'Definitive answers' },
  leaning:    { label: 'Leaning',           cls: 'bg-blue-100 text-blue-800',    title: 'Leaning (clear majority, needs more votes)' },
  tossup:     { label: 'Still 50/50',       cls: 'bg-yellow-100 text-yellow-800',title: 'Too close to call' },
  collecting: { label: 'Collecting votes',  cls: 'bg-gray-100 text-gray-600',    title: 'Not enough votes yet' }
};

function questionCard(q, s) {
  const total = s.total, pctA = total ? Math.round(s.a / total * 100) : 0, pctB = total ? 100 - pctA : 0;
  const mine = localStorage.getItem('vote_' + q.id);
  const st = STATUS[s.status];
  const winner = s.leader === 'A' ? q.optionA : s.leader === 'B' ? q.optionB : null;
  return `
    <div class="text-left border rounded-lg p-3 mb-3">
      <div class="flex justify-between items-start gap-2 mb-2">
        <span class="font-semibold">${esc(q.question)}</span>
        <span class="text-xs px-2 py-1 rounded whitespace-nowrap ${st.cls}">${st.label}${s.status==='definitive'&&winner?': '+esc(winner):''}</span>
      </div>
      <div class="flex h-3 rounded overflow-hidden bg-gray-200">
        <div class="bg-blue-500" style="width:${pctA}%"></div><div class="bg-orange-400" style="width:${pctB}%"></div>
      </div>
      <div class="flex justify-between text-sm mt-1">
        <span>${esc(q.optionA)} ${pctA}%${mine==='A'?' ✅':''}</span>
        <span class="text-gray-400">${total} votes</span>
        <span>${esc(q.optionB)} ${pctB}%${mine==='B'?' ✅':''}</span>
      </div>
    </div>`;
}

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
  const items = questions.map(q => ({ q, s: byId.get(q.id) || { a: 0, b: 0, total: 0, status: 'collecting', leader: null } }));
  const margin = x => Math.abs(x.s.a - x.s.b) / (x.s.total || 1);
  const sections = ['definitive', 'leaning', 'tossup', 'collecting'].map(key => {
    const group = items.filter(x => x.s.status === key).sort((x, y) => margin(y) - margin(x));
    return group.length
      ? `<h3 class="text-lg font-semibold text-left mt-6 mb-2">${STATUS[key].title} (${group.length})</h3>${group.map(x => questionCard(x.q, x.s)).join('')}`
      : '';
  }).join('');
  const r = data.rules;
  $app().innerHTML = `
    <div class="fade-in p-2">
      <h1 class="text-3xl font-bold mb-1">Results 🧮</h1>
      <p class="text-gray-600 mb-2">${data.participants} participants · ${data.totalVotes} votes</p>
      <p class="text-xs text-gray-500 mb-2">“Definitive” = at least ${r.definitiveVotes} votes and a majority that holds with 95% confidence. Under ${r.minVotes} votes there's no verdict yet.</p>
      ${sections}
      <div class="mt-6 flex gap-2 justify-center">
        <a href="https://twitter.com/intent/tweet?text=Check%20out%20People%27s%20Truth%20results!%20" target="_blank" class="px-3 py-2 bg-blue-400 text-white rounded">Twitter</a>
        <a href="https://api.whatsapp.com/send?text=Check%20out%20People%27s%20Truth%20results!%20" target="_blank" class="px-3 py-2 bg-green-500 text-white rounded">WhatsApp</a>
        <a href="https://www.facebook.com/sharer/sharer.php?u=" target="_blank" class="px-3 py-2 bg-blue-800 text-white rounded">Facebook</a>
        <button onclick="copyLink()" class="px-3 py-2 bg-gray-300 text-black rounded">Copy Link</button>
      </div>
      <button onclick="restart()" class="mt-6 px-4 py-2 bg-blue-500 text-white rounded">Next person</button>
    </div>`;
}

function copyLink() { navigator.clipboard.writeText(window.location.href); }
function restart() { currentQuestion = 0; askForName(); }
document.addEventListener('DOMContentLoaded', () => { flushPending(); askForName(); });
