// root/backend/server.js
// Express 5 backend for Rummy Score Tracker (game totals only)
// - Serves ../public
// - Persists finished games (totals only) to backend/remmy-games.json
// - Leaderboard returns games (newest first), grouped-by-date, and all-time aggregate
// - Supports clearing leaderboard with password
// - SPA fallback compatible with Express 5 (no '*' route)

const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = 3018;

// ---- Paths ----
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// Stores finished games only (totals per player)
const DATA_FILE = path.join(__dirname, 'remmy-games.json');

// ---- Middleware ----
app.use(express.json({ limit: '256kb' }));
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// Serve static frontend
app.use(express.static(PUBLIC_DIR));

// ---- Data helpers ----
async function ensureDataFile() {
  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, '[]', 'utf-8'); // array of game objects
  }
}
async function readGames() {
  await ensureDataFile();
  const json = await fs.readFile(DATA_FILE, 'utf-8');
  try { return JSON.parse(json); }
  catch {
    console.error('Corrupt games file; resetting to [].');
    await fs.writeFile(DATA_FILE, '[]', 'utf-8');
    return [];
  }
}
async function writeGames(arr) {
  await fs.writeFile(DATA_FILE, JSON.stringify(arr, null, 2), 'utf-8');
}

// ---- API ----
//
// POST /api/game
// Body: { players:[...], totals:[{player,total}], roundsCount?:number }
app.post('/api/game', async (req, res) => {
  const { players, totals, roundsCount } = req.body || {};

  if (!Array.isArray(players) || !Array.isArray(totals) || players.length === 0) {
    return res.status(400).json({ success: false, error: 'Invalid payload. Expect players[] and totals[]' });
  }
  for (const t of totals) {
    if (typeof t !== 'object' || typeof t.player !== 'string' || typeof t.total !== 'number') {
      return res.status(400).json({ success: false, error: 'Invalid totals entry.' });
    }
  }

  const now = new Date();
  const ts = now.toISOString();
  const date = ts.slice(0,10); // YYYY-MM-DD
  const gameId = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');

  const gameRecord = {
    gameId,
    ts,
    date,
    players,
    totals,        // ONLY totals per player
    roundsCount: Number.isInteger(roundsCount) ? roundsCount : undefined
  };

  try {
    const games = await readGames();
    games.push(gameRecord);
    games.sort((a,b) => (b.ts || '').localeCompare(a.ts || ''));
    await writeGames(games);
    res.json({ success: true, gameId, ts, date });
  } catch (err) {
    console.error('Failed to save game:', err);
    res.status(500).json({ success: false, error: 'Failed to save game.' });
  }
});

// GET /api/leaderboard -> array of games (newest first)
app.get('/api/leaderboard', async (_req, res) => {
  try {
    const games = await readGames();
    games.sort((a,b) => (b.ts || '').localeCompare(a.ts || ''));
    res.json(games);
  } catch (err) {
    console.error('Failed to read games:', err);
    res.status(500).json({ success: false, error: 'Failed to read leaderboard.' });
  }
});

// GET /api/leaderboard/grouped -> [{ date, games: [...] }] newest date first
app.get('/api/leaderboard/grouped', async (_req, res) => {
  try {
    const games = await readGames();
    const byDate = new Map();
    for (const g of games) {
      const key = g.date || (g.ts ? String(g.ts).slice(0,10) : 'unknown');
      if (!byDate.has(key)) byDate.set(key, []);
      byDate.get(key).push(g);
    }
    const groups = Array.from(byDate.entries()).map(([date, arr]) => {
      arr.sort((a,b) => (b.ts || '').localeCompare(a.ts || ''));
      return { date, games: arr };
    }).sort((a,b) => b.date.localeCompare(a.date));
    res.json(groups);
  } catch (err) {
    console.error('Failed to build grouped leaderboard:', err);
    res.status(500).json({ success: false, error: 'Failed to build grouped leaderboard.' });
  }
});

// GET /api/leaderboard/aggregate -> all-time totals per player
// Response: { players: [ { player, total, gamesAppeared }, ... ], gamesCount }
app.get('/api/leaderboard/aggregate', async (_req, res) => {
  try {
    const games = await readGames();
    const totals = new Map();
    const appearances = new Map();

    for (const g of games) {
      const seenInThisGame = new Set();
      for (const t of (g.totals || [])) {
        totals.set(t.player, (totals.get(t.player) || 0) + (t.total || 0));
        if (!seenInThisGame.has(t.player)) {
          appearances.set(t.player, (appearances.get(t.player) || 0) + 1);
          seenInThisGame.add(t.player);
        }
      }
    }

    const players = Array.from(totals.entries()).map(([player, total]) => ({
      player,
      total,
      gamesAppeared: appearances.get(player) || 0
    })).sort((a,b) => b.total - a.total || a.player.localeCompare(b.player));

    res.json({ players, gamesCount: games.length });
  } catch (err) {
    console.error('Failed to build aggregate totals:', err);
    res.status(500).json({ success: false, error: 'Failed to build aggregate totals.' });
  }
});

// POST /api/leaderboard/clear -> clear all games with password
// Body: { password: "nothing" }
app.post('/api/leaderboard/clear', async (req, res) => {
  try {
    const { password } = req.body || {};
    // ⚠️ Hard-coded per request: not for production
    if (password !== 'nothing') {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    await writeGames([]); // clear file
    res.json({ success: true, cleared: true });
  } catch (err) {
    console.error('Failed to clear leaderboard:', err);
    res.status(500).json({ success: false, error: 'Failed to clear leaderboard.' });
  }
});

// ---- SPA fallback (Express 5 safe) ----
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ---- Start ----
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Serving frontend from ${PUBLIC_DIR}`);
  console.log(`Games file: ${DATA_FILE}`);
});
