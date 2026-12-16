// POST /api/votes  -> record (or change) one voter's answer to one question
// GET  /api/votes  -> aggregated results from ALL voters, with a verdict per question
import pg from "pg";

const { Pool } = pg;

// A result is "definitive" only with enough votes AND a majority that is
// statistically clear (95% Wilson interval for the leader excludes 50%).
const RULES = { minVotes: 30, definitiveVotes: 100 };

let pool;
let ready;

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: Netlify.env.get("NETLIFY_DATABASE_URL"),
      ssl: { rejectUnauthorized: false },
      max: 1,
    });
  }
  if (!ready) {
    ready = pool
      .query(
        `CREATE TABLE IF NOT EXISTS pt_votes (
           question_id   integer     NOT NULL,
           voter_id      uuid        NOT NULL,
           choice        char(1)     NOT NULL CHECK (choice IN ('A','B')),
           client_ts     bigint      NOT NULL DEFAULT 0,
           created_at    timestamptz NOT NULL DEFAULT now(),
           updated_at    timestamptz NOT NULL DEFAULT now(),
           time_taken_sec real,
           country       text,
           device_type   text,
           timezone      text,
           PRIMARY KEY (question_id, voter_id)
         )`
      )
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready.then(() => pool);
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function castVote(req, context) {
  let d;
  try {
    d = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const questionId = Number(d.questionId);
  if (!Number.isInteger(questionId) || questionId < 1 || questionId > 1000)
    return json({ error: "Invalid questionId" }, 400);
  if (d.choice !== "A" && d.choice !== "B")
    return json({ error: "Invalid choice" }, 400);
  if (typeof d.voterId !== "string" || !UUID.test(d.voterId))
    return json({ error: "Invalid voterId" }, 400);

  const clientTs = Number.isFinite(Number(d.clientTs)) ? Math.floor(Number(d.clientTs)) : Date.now();
  const t = Number(d.timeTakenSec);
  const timeTaken = Number.isFinite(t) ? Math.min(Math.max(t, 0), 3600) : null;
  const str = (v, n) => (typeof v === "string" && v ? v.slice(0, n) : null);

  const db = await getPool();
  // One row per (question, voter). Changing your mind updates the row,
  // and an older, late-arriving request can never overwrite a newer one.
  await db.query(
    `INSERT INTO pt_votes
       (question_id, voter_id, choice, client_ts, time_taken_sec, country, device_type, timezone)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (question_id, voter_id) DO UPDATE
       SET choice = EXCLUDED.choice,
           client_ts = EXCLUDED.client_ts,
           updated_at = now()
       WHERE pt_votes.client_ts <= EXCLUDED.client_ts`,
    [
      questionId,
      d.voterId.toLowerCase(),
      d.choice,
      clientTs,
      timeTaken,
      context?.geo?.country?.code ?? null,
      str(d.deviceType, 20),
      str(d.timezone, 64),
    ]
  );
  return json({ ok: true });
}

function wilson(k, n, z = 1.96) {
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { lo: center - margin, hi: center + margin };
}

function verdict(a, b) {
  const total = a + b;
  if (total < RULES.minVotes) return { status: "collecting", leader: null };
  const leader = a === b ? null : a > b ? "A" : "B";
  const { lo } = wilson(Math.max(a, b), total);
  if (leader && lo > 0.5)
    return { status: total >= RULES.definitiveVotes ? "definitive" : "leaning", leader };
  return { status: "tossup", leader };
}

async function getStats() {
  const db = await getPool();
  const [rows, people] = await Promise.all([
    db.query(
      `SELECT question_id,
              sum(CASE WHEN choice = 'A' THEN 1 ELSE 0 END)::int AS a,
              sum(CASE WHEN choice = 'B' THEN 1 ELSE 0 END)::int AS b
         FROM pt_votes GROUP BY question_id ORDER BY question_id`
    ),
    db.query(`SELECT count(DISTINCT voter_id)::int AS n FROM pt_votes`),
  ]);
  const questions = rows.rows.map((r) => ({
    id: r.question_id,
    a: r.a,
    b: r.b,
    total: r.a + r.b,
    ...verdict(r.a, r.b),
  }));
  return json({
    participants: people.rows[0].n,
    totalVotes: questions.reduce((s, q) => s + q.total, 0),
    rules: RULES,
    questions,
  });
}

export default async (req, context) => {
  try {
    if (req.method === "POST") return await castVote(req, context);
    if (req.method === "GET") return await getStats();
    return json({ error: "Method not allowed" }, 405);
  } catch (err) {
    console.error(err);
    return json({ error: "Server error" }, 500);
  }
};

export const config = {
  path: "/api/votes",
  rateLimit: {
    action: "rate_limit",
    aggregateBy: ["ip", "domain"],
    windowSize: 60,
    windowLimit: 60,
  },
};
