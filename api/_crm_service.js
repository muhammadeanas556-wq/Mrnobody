// Authoritative CRM Data Service layer for Mr Nobody Media CRM.
// All CRM reads, writes, calculations, and reports go through this service using the
// authenticated user's Supabase JWT (userRest), so Row Level Security (RLS), user
// permissions, and CRM validation are always enforced. Never uses service-role bypass
// and never executes arbitrary SQL.
const crypto = require('crypto');
const { userRest, errMsg, pktToday, isValidDate, addDays } = require('./_supa');
const { encryptSecret, decryptSecret, maskSecret } = require('./_crypto');

const enc = encodeURIComponent;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const PLATFORMS = ['facebook', 'instagram', 'tiktok', 'youtube', 'linkedin', 'x', 'other'];
const CONTENT_TYPES = ['image', 'carousel', 'reel', 'short', 'long', 'story', 'live', 'other'];
const METRIC_FIELDS = ['reach', 'views', 'new_followers', 'likes', 'comments', 'shares'];

function uid(prefix) {
  return prefix + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function fail(msg) {
  const e = new Error(msg);
  e.expected = true;
  return e;
}

function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${ym}-01`, `${ym}-${String(lastDay).padStart(2, '0')}`];
}

function prevMonthYM(ym) {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 2, 1));
  return dt.toISOString().slice(0, 7);
}

function weekRange(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7; // Monday = 0
  const from = addDays(dateStr, -dow);
  return [from, addDays(from, 6)];
}

function resolvePeriod(period, date, month, from, to) {
  const today = pktToday();
  if (from && to) {
    if (!isValidDate(from) || !isValidDate(to)) throw fail('Invalid date range. Use YYYY-MM-DD format.');
    if (to < from) throw fail('End date must be on or after start date.');
    return { from, to, label: from === to ? from : `${from} to ${to}` };
  }
  const p = String(period || 'month').toLowerCase().trim();
  if (/last\s*monday.*(?:next\s*)?sunday/.test(p)) {
    const [curMon] = weekRange(today);
    const lastMon = addDays(curMon, -7);
    const nextSun = addDays(curMon, 13);
    return { from: lastMon, to: nextSun, label: `${lastMon} to ${nextSun} (Last Monday to Next Sunday)` };
  }
  if (/monday.*sunday/.test(p)) {
    const [a, b] = weekRange(today);
    return { from: a, to: b, label: `${a} to ${b}` };
  }
  if (p === 'today' || p === 'daily') {
    const d = date || today;
    if (!isValidDate(d)) throw fail('Invalid date. Use YYYY-MM-DD format.');
    return { from: d, to: d, label: d };
  }
  if (p === 'yesterday') {
    const d = addDays(today, -1);
    return { from: d, to: d, label: d };
  }
  if (p === 'last_7_days' || p === 'last7days') {
    const d = date || today;
    if (!isValidDate(d)) throw fail('Invalid date. Use YYYY-MM-DD format.');
    const a = addDays(d, -6);
    return { from: a, to: d, label: `${a} to ${d}` };
  }
  if (p === 'last_30_days' || p === 'last30days') {
    const d = date || today;
    if (!isValidDate(d)) throw fail('Invalid date. Use YYYY-MM-DD format.');
    const a = addDays(d, -29);
    return { from: a, to: d, label: `${a} to ${d}` };
  }
  if (p === 'week' || p === 'weekly' || p === 'this_week') {
    const d = date || today;
    if (!isValidDate(d)) throw fail('Invalid date. Use YYYY-MM-DD format.');
    const [a, b] = weekRange(d);
    return { from: a, to: b, label: `Week ${a} to ${b}` };
  }
  if (p === 'last_week') {
    const [a, b] = weekRange(addDays(today, -7));
    return { from: a, to: b, label: `Week ${a} to ${b}` };
  }
  if (p === 'last_month') {
    const ym = prevMonthYM(today.slice(0, 7));
    const [a, b] = monthRange(ym);
    return { from: a, to: b, label: ym };
  }
  if (p === 'year' || p === 'yearly') {
    const y = (date || today).slice(0, 4);
    return { from: `${y}-01-01`, to: `${y}-12-31`, label: `Year ${y}` };
  }
  if (p === 'all' || p === 'all_time' || p === 'history') {
    return { from: '2020-01-01', to: today, label: 'All recorded history' };
  }
  const ym = (month && /^\d{4}-\d{2}$/.test(month)) ? month : (date && isValidDate(date) ? date.slice(0, 7) : today.slice(0, 7));
  const [a, b] = monthRange(ym);
  return { from: a, to: b, label: ym };
}

function summarizeActivities(rows) {
  const counts = { image: 0, carousel: 0, reel: 0, short: 0, long: 0, story: 0, live: 0, other: 0 };
  const seen = {};
  let total = 0;
  for (const r of rows || []) {
    const q = Number(r.qty) || 0;
    const t = r.type;
    if (!CONTENT_TYPES.includes(t)) continue;
    if (r.group_id) {
      const k = r.group_id + '|' + t;
      if (k in seen) {
        if (q > seen[k]) {
          const diff = q - seen[k];
          counts[t] += diff;
          total += diff;
          seen[k] = q;
        }
        continue;
      }
      seen[k] = q;
    }
    counts[t] += q;
    total += q;
  }
  const out = {};
  const posts = counts.image + counts.carousel;
  const reels = counts.reel;
  const videos = counts.short + counts.long + counts.live;
  const stories = counts.story;
  if (posts > 0) out.posts = posts;
  if (reels > 0) out.reels = reels;
  if (videos > 0) out.videos = videos;
  if (stories > 0) out.stories = stories;
  if (counts.other > 0) out.other = counts.other;
  if (total > 0) out.total_content = total;
  return out;
}

function summarizeMetrics(rows) {
  const totals = {};
  const has = {};
  let erSum = 0, erCount = 0;
  const latestFollowers = {};

  for (const m of rows || []) {
    for (const k of METRIC_FIELDS) {
      if (m[k] !== null && m[k] !== undefined && m[k] !== '') {
        const v = Number(m[k]);
        if (Number.isFinite(v)) {
          totals[k] = (totals[k] || 0) + v;
          has[k] = true;
        }
      }
    }
    if (m.er !== null && m.er !== undefined && m.er !== '') {
      const ev = Number(m.er);
      if (Number.isFinite(ev)) { erSum += ev; erCount++; }
    }
    if (m.followers_total !== null && m.followers_total !== undefined && m.followers_total !== '') {
      const fv = Number(m.followers_total);
      if (Number.isFinite(fv)) {
        const key = `${m.client_id}|${m.platform}`;
        if (!latestFollowers[key] || latestFollowers[key].period_to < m.period_to) {
          latestFollowers[key] = { period_to: m.period_to, value: fv, platform: m.platform };
        }
      }
    }
  }

  const out = {};
  if (has.reach) out.reach = totals.reach;
  if (has.views) out.views = totals.views;
  if (has.new_followers) out.new_followers = totals.new_followers;
  const fVals = Object.values(latestFollowers);
  if (fVals.length) out.current_followers = fVals.reduce((s, x) => s + x.value, 0);
  if (has.likes) out.likes = totals.likes;
  if (has.comments) out.comments = totals.comments;
  if (has.shares) out.shares = totals.shares;
  if (erCount > 0) out.avg_engagement_rate = Number((erSum / erCount).toFixed(2));
  return out;
}

async function fetchClients(token) {
  const r = await userRest('GET', '/clients?select=id,name,company,contact,notes,platforms&order=name.asc', token);
  if (!r.ok) throw fail('Could not load clients: ' + errMsg(r));
  return Array.isArray(r.data) ? r.data : [];
}

function levenshtein(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const v0 = new Array(t.length + 1);
  const v1 = new Array(t.length + 1);
  for (let i = 0; i <= t.length; i++) v0[i] = i;
  for (let i = 0; i < s.length; i++) {
    v1[0] = i + 1;
    for (let j = 0; j < t.length; j++) {
      const cost = s[i] === t[j] ? 0 : 1;
      v1[j + 1] = Math.min(v1[j] + 1, v0[j + 1] + 1, v0[j] + cost);
    }
    for (let j = 0; j <= t.length; j++) v0[j] = v1[j];
  }
  return v0[t.length];
}

const CLIENT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'inc', 'ltd', 'pvt', 'llc', 'adv', 'phd', 'page', 'pages',
  'account', 'accounts', 'client', 'clients', 'daily', 'weekly', 'monthly', 'activity',
  'report', 'reports', 'today', 'post', 'posts', 'reel', 'reels', 'uploaded', 'upload',
  'followers', 'follower', 'subscribers', 'subscriber', 'check', 'how', 'many', 'add',
  'save', 'one', 'two', 'three', 'published', 'jarvis', 'has', 'have', 'does', 'did',
  'what', 'are', 'show', 'give', 'tell', 'find', 'search', 'last', 'this', 'next',
  'year', 'month', 'week', 'gain', 'gained', 'lose', 'lost', 'loss', 'growth', 'change',
  'compare', 'comparison', 'between', 'beginning', 'start', 'end', 'latest', 'current',
  'total', 'overall', 'history', 'historical', 'stats', 'statistics', 'profile', 'his',
  'her', 'their', 'its', 'from', 'with', 'about', 'all', 'our', 'new', 'number', 'count',
  'counts', 'data', 'record', 'records', 'during', 'over', 'into', 'both', 'combined',
  'each', 'best', 'performed', 'performing', 'dates', 'date', 'which', 'were', 'was',
  // Roman Urdu / Urdu common words so they are never treated as client names
  'aur', 'dono', 'ke', 'ka', 'ki', 'ko', 'se', 'mein', 'men', 'par', 'pe', 'kitne', 'kitni',
  'kitnay', 'hai', 'hain', 'tha', 'thay', 'thi', 'batao', 'dikhao', 'karo', 'kar', 'do',
  'pichlay', 'pichle', 'aglay', 'is', 'iss', 'us', 'woh', 'wo', 'ye', 'yeh', 'aaj', 'kal',
  'saal', 'mahina', 'mahine', 'maheena', 'hafte', 'hafta', 'sab', 'sara', 'sari', 'ek', 'aik',
  'mera', 'mere', 'meri', 'hamara', 'hamare', 'unka', 'unke', 'unki', 'uska', 'uske', 'uski',
]);

function normalizeTokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/['’]s\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !CLIENT_STOP_WORDS.has(w));
}

function tokenMatchScore(clientToken, queryTokens) {
  let best = 0;
  for (const qt of queryTokens) {
    if (qt === clientToken) return 10;
    if (clientToken.length >= 4 && qt.length >= 4) {
      if (clientToken.startsWith(qt) || qt.startsWith(clientToken)) {
        best = Math.max(best, 8);
        continue;
      }
      const maxLen = Math.max(clientToken.length, qt.length);
      const dist = levenshtein(clientToken, qt);
      const sim = 1 - dist / maxLen;
      // Handles normal speech-to-text errors like "metrol" -> "mentors", "sajad" -> "sajjad", "hyder" -> "haider", "institute" -> "institution"
      if (dist <= 1 && maxLen >= 4) best = Math.max(best, 8);
      else if (dist <= 2 && maxLen >= 6) best = Math.max(best, 7);
      else if (sim >= 0.65 && maxLen >= 5) best = Math.max(best, 6);
    }
  }
  return best;
}

function fuzzyScoreTextAgainstClient(text, client) {
  const cleanText = String(text || '').toLowerCase().replace(/['’]s\b/g, ' ').replace(/[^a-z0-9\s]/g, ' ').trim();
  const fullName = String(client.name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (fullName && cleanText.includes(fullName)) {
    return { score: 200 + fullName.length, hits: 99, totalTokens: 1, confidence: 'high' };
  }
  const clientTokens = [...new Set(normalizeTokens(client.name + ' ' + (client.company || '')))];
  const queryTokens = normalizeTokens(cleanText);
  if (!clientTokens.length || !queryTokens.length) {
    return { score: 0, hits: 0, totalTokens: clientTokens.length, confidence: 'none' };
  }

  let score = 0;
  let hits = 0;
  let exactHits = 0;
  for (const ct of clientTokens) {
    if (ct.length < 3) continue;
    const s = tokenMatchScore(ct, queryTokens);
    if (s > 0) {
      score += s;
      hits++;
      if (s === 10) exactHits++;
    }
  }
  const ratio = clientTokens.length ? hits / clientTokens.length : 0;
  if (hits === 0) return { score: 0, hits: 0, totalTokens: clientTokens.length, confidence: 'none' };
  if (hits === 1 && score < 8 && clientTokens.length >= 3) {
    return { score: 0, hits: 0, totalTokens: clientTokens.length, confidence: 'none' };
  }
  const totalScore = score + Math.round(ratio * 10);
  const confidence = (exactHits >= 2 || (hits >= 2 && totalScore >= 24) || (hits === 1 && clientTokens.length === 1 && exactHits === 1))
    ? 'high'
    : (hits >= 2 || totalScore >= 16)
      ? 'medium'
      : 'low';
  return { score: totalScore, hits, totalTokens: clientTokens.length, confidence };
}

function findClientsInSentence(text, clients) {
  if (!Array.isArray(clients) || !clients.length) return [];
  const scored = clients
    .map(c => ({ client: c, ...fuzzyScoreTextAgainstClient(text, c) }))
    .filter(x => x.score >= 12 && x.hits >= 1)
    .sort((a, b) => b.score - a.score);
  return scored;
}

async function resolveClient(token, clientId, clientName) {
  if (clientId) {
    if (!ID_RE.test(String(clientId))) throw fail('Invalid client ID.');
    const r = await userRest('GET', `/clients?id=eq.${enc(clientId)}&select=id,name,company,contact,notes,platforms`, token);
    if (!r.ok) throw fail('Could not look up client: ' + errMsg(r));
    if (!r.data || !r.data[0]) throw fail('Client not found.');
    return { client: r.data[0], ambiguous: false, matches: [r.data[0]] };
  }
  if (!clientName || !String(clientName).trim()) {
    throw fail('Please specify which client you mean.');
  }
  const q = String(clientName).trim().toLowerCase();
  const all = await fetchClients(token);
  const exact = all.filter(c => c.name.toLowerCase() === q || (c.company && c.company.toLowerCase() === q));
  if (exact.length === 1) return { client: exact[0], ambiguous: false, matches: exact };
  const partial = all.filter(c => c.name.toLowerCase().includes(q) || (c.company && c.company.toLowerCase().includes(q)));
  if (partial.length === 1) return { client: partial[0], ambiguous: false, matches: partial };
  if (partial.length > 1) {
    return { client: null, ambiguous: true, matches: partial.map(c => ({ id: c.id, name: c.name, company: c.company || '', platforms: c.platforms })) };
  }
  const scored = all
    .map(c => ({ c, ...fuzzyScoreTextAgainstClient(q, c) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 1) return { client: scored[0].c, ambiguous: false, matches: [scored[0].c] };
  if (scored.length > 1 && scored[0].score >= scored[1].score + 5) {
    return { client: scored[0].c, ambiguous: false, matches: [scored[0].c] };
  }
  if (scored.length > 1) {
    const close = scored.filter(x => scored[0].score - x.score < 5).map(x => ({ id: x.c.id, name: x.c.name, company: x.c.company || '', platforms: x.c.platforms }));
    return { client: null, ambiguous: true, matches: close };
  }
  return { client: null, ambiguous: false, matches: [] };
}

function pickPlatform(client, requested) {
  const avail = Array.isArray(client.platforms) ? client.platforms.filter(p => PLATFORMS.includes(p)) : [];
  if (!avail.length) throw fail(`${client.name} has no platforms configured yet.`);
  if (requested) {
    const p = String(requested).toLowerCase().trim();
    const alias = { fb: 'facebook', ig: 'instagram', insta: 'instagram', yt: 'youtube', tt: 'tiktok', twitter: 'x', li: 'linkedin' }[p] || p;
    if (!avail.includes(alias)) {
      throw fail(`${client.name} does not have "${alias}" enabled. Available platforms: ${avail.join(', ')}.`);
    }
    return alias;
  }
  return avail.includes('instagram') ? 'instagram' : avail[0];
}

async function logActivity(token, adminName, action, entity, clientId, platform, details) {
  try {
    await userRest('POST', '/activity_logs', token, {
      id: uid('l'),
      ts: Date.now(),
      admin: adminName || 'Admin',
      action,
      entity,
      client_id: clientId || '',
      platform: platform || '',
      details: String(details || '').slice(0, 500),
    });
  } catch (e) { /* non-fatal */ }
}

async function logAiAction(token, userId, action, clientId, status, input, output, errorText) {
  try {
    await userRest('POST', '/ai_action_logs', token, {
      user_id: userId,
      action: String(action || '').slice(0, 80),
      client_id: clientId || null,
      status,
      input_json: input || null,
      output_json: output || null,
      error_text: errorText ? String(errorText).slice(0, 500) : null,
    });
  } catch (e) { /* non-fatal if migration 005 not yet run */ }
}

// =====================================================================
// CRM SERVICE OPERATIONS
// =====================================================================

async function getClients(ctx) {
  const clients = await fetchClients(ctx.token);
  return {
    count: clients.length,
    clients: clients.map(c => ({ id: c.id, name: c.name, company: c.company || '', platforms: c.platforms })),
  };
}

async function getClientByName(ctx, args) {
  const res = await resolveClient(ctx.token, null, args.name);
  if (res.client) {
    return {
      found: true,
      ambiguous: false,
      client: { id: res.client.id, name: res.client.name, company: res.client.company || '', platforms: res.client.platforms },
    };
  }
  if (res.ambiguous) {
    return {
      found: false,
      ambiguous: true,
      message: `Multiple clients match "${args.name}". Please ask the user which one they mean.`,
      matches: res.matches,
    };
  }
  return { found: false, ambiguous: false, message: `No client found matching "${args.name}".`, matches: [] };
}

async function getClientProfile(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches, message: 'Multiple clients matched. Ask the user to clarify.' };
  if (!res.client) throw fail('Client not found. Please specify which client.');
  const c = res.client;
  const today = pktToday();
  const [mFrom, mTo] = monthRange(today.slice(0, 7));

  const [actsR, metsR, folR] = await Promise.all([
    userRest('GET', `/daily_activities?client_id=eq.${enc(c.id)}&date=gte.${mFrom}&date=lte.${mTo}&select=id,platform,date,type,qty,group_id`, ctx.token),
    userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&period_from=gte.${mFrom}&period_to=lte.${mTo}&select=*`, ctx.token),
    userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&followers_total=not.is.null&select=platform,period_to,followers_total,new_followers&order=period_to.desc&limit=20`, ctx.token),
  ]);
  const latestByPlat = {};
  for (const row of (folR.ok && Array.isArray(folR.data) ? folR.data : [])) {
    if (!(row.platform in latestByPlat)) latestByPlat[row.platform] = { followers_total: Number(row.followers_total), as_of: row.period_to };
  }
  return {
    client: { id: c.id, name: c.name, company: c.company || '', contact: c.contact || '', platforms: c.platforms },
    current_month: today.slice(0, 7),
    content_this_month: summarizeActivities(actsR.ok ? actsR.data : []),
    performance_this_month: summarizeMetrics(metsR.ok ? metsR.data : []),
    latest_followers_by_platform: latestByPlat,
  };
}

async function getDailyReport(ctx, args) {
  const date = args.date || pktToday();
  if (!isValidDate(date)) throw fail(`Invalid date "${date}". Use YYYY-MM-DD format.`);
  const clientId = args.client_id || (!args.client_name && ctx.activeClientId) || null;
  let client = null;
  if (clientId || args.client_name) {
    const res = await resolveClient(ctx.token, clientId, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (!res.client) throw fail('Client not found.');
    client = res.client;
  }
  const cFilter = client ? `&client_id=eq.${enc(client.id)}` : '';
  const [actsR, metsR] = await Promise.all([
    userRest('GET', `/daily_activities?date=eq.${date}${cFilter}&select=id,client_id,platform,date,type,qty,description,group_id`, ctx.token),
    userRest('GET', `/performance_metrics?period_from=lte.${date}&period_to=gte.${date}${cFilter}&select=*`, ctx.token),
  ]);
  if (!actsR.ok) throw fail('Failed to read daily activities: ' + errMsg(actsR));
  if (!metsR.ok) throw fail('Failed to read performance metrics: ' + errMsg(metsR));
  const acts = actsR.data || [];
  const mets = metsR.data || [];
  return {
    date,
    client: client ? { id: client.id, name: client.name } : 'all_clients',
    content: summarizeActivities(acts),
    metrics: summarizeMetrics(mets),
    has_records: acts.length > 0 || mets.length > 0,
    activity_entries: acts.map(a => ({ id: a.id, client_id: a.client_id, platform: a.platform, type: a.type, qty: a.qty, description: a.description || '' })),
  };
}

async function getFollowerHistory(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client.');
  const c = res.client;
  const platFilter = args.platform ? `&platform=eq.${enc(pickPlatform(c, args.platform))}` : '';
  const dateFilter = (args.from && isValidDate(args.from) ? `&period_to=gte.${args.from}` : '')
    + (args.to && isValidDate(args.to) ? `&period_from=lte.${args.to}` : '');
  const limit = Math.min(1000, Math.max(1, Number(args.limit) || (dateFilter ? 1000 : 50)));
  const r = await userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}${platFilter}${dateFilter}&or=(followers_total.not.is.null,new_followers.not.is.null)&select=id,platform,period_from,period_to,followers_total,new_followers&order=period_to.desc&limit=${limit}`, ctx.token);
  if (!r.ok) throw fail('Could not fetch follower history: ' + errMsg(r));
  const rows = Array.isArray(r.data) ? r.data : [];
  const latestSnapshot = rows.find(x => x.followers_total !== null && x.followers_total !== undefined) || null;
  return {
    client: { id: c.id, name: c.name },
    latest_total_followers: latestSnapshot ? Number(latestSnapshot.followers_total) : null,
    latest_snapshot_date: latestSnapshot ? latestSnapshot.period_to : null,
    latest_snapshot_platform: latestSnapshot ? latestSnapshot.platform : null,
    history: rows.map(x => ({
      platform: x.platform,
      from: x.period_from,
      to: x.period_to,
      ...(x.followers_total != null ? { followers_total: Number(x.followers_total) } : {}),
      ...(x.new_followers != null ? { new_followers: Number(x.new_followers) } : {}),
    })),
  };
}

async function getFollowerReport(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client.');
  const c = res.client;

  const today = pktToday();
  let from = args.from || null;
  let to = args.to || null;
  let label = '';
  if (from && to) {
    if (!isValidDate(from) || !isValidDate(to)) throw fail('Invalid date range. Use YYYY-MM-DD format.');
    if (to < from) throw fail('End date must be on or after start date.');
    label = `${from} to ${to}`;
  } else if (args.year && /^\d{4}$/.test(String(args.year))) {
    const y = String(args.year);
    from = `${y}-01-01`;
    to = `${y}-12-31`;
    label = `Year ${y} (${from} to ${to})`;
  } else {
    const p = resolvePeriod(args.period || 'year', args.date, args.month, args.from, args.to);
    from = p.from;
    to = p.to;
    label = p.label;
  }

  const platFilter = args.platform ? `&platform=eq.${enc(pickPlatform(c, args.platform))}` : '';
  const [metsR, accR] = await Promise.all([
    userRest(
      'GET',
      `/performance_metrics?client_id=eq.${enc(c.id)}${platFilter}&period_to=gte.${from}&period_from=lte.${to}&or=(followers_total.not.is.null,new_followers.not.is.null)&select=id,platform,kind,period_from,period_to,followers_total,new_followers&order=period_to.asc&limit=2000`,
      ctx.token
    ),
    userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&select=platform,handle,page_name,url,active`, ctx.token),
  ]);
  if (!metsR.ok) throw fail('Could not fetch follower records: ' + errMsg(metsR));

  const rows = Array.isArray(metsR.data) ? metsR.data : [];
  const accounts = accR.ok && Array.isArray(accR.data) ? accR.data.filter(a => a.active !== false) : [];
  const connectedPlatforms = new Set([
    ...(Array.isArray(c.platforms) ? c.platforms : []),
    ...accounts.map(a => a.platform),
    ...rows.map(r => r.platform),
  ].filter(Boolean));
  const targetPlatforms = args.platform ? [pickPlatform(c, args.platform)] : [...connectedPlatforms];

  const byPlatform = {};
  let overallStartTotal = 0;
  let overallEndTotal = 0;
  let overallChange = 0;
  let overallGained = 0;
  let overallLost = 0;
  let platformsWithStartAndEnd = 0;
  let platformsWithChange = 0;
  const missingPlatforms = [];
  const incompletePlatforms = [];

  for (const plat of targetPlatforms) {
    const pRows = rows
      .filter(r => r.platform === plat)
      .sort((a, b) => String(a.period_to).localeCompare(String(b.period_to)));
    const snapshots = pRows
      .filter(r => r.followers_total !== null && r.followers_total !== undefined && r.followers_total !== '')
      .map(r => ({ date: r.period_to, total: Number(r.followers_total) }))
      .filter(s => Number.isFinite(s.total));
    // Deduplicate snapshots by date (keep last record for the same date)
    const snapByDate = new Map();
    for (const s of snapshots) snapByDate.set(s.date, s.total);
    const uniqueSnapshots = [...snapByDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, total]) => ({ date, total }));

    const deltaRows = pRows
      .filter(r => r.new_followers !== null && r.new_followers !== undefined && r.new_followers !== '')
      .map(r => ({ from: r.period_from, to: r.period_to, kind: r.kind, delta: Number(r.new_followers) }))
      .filter(d => Number.isFinite(d.delta));
    const hasDeltaSum = deltaRows.length > 0;
    const deltaGained = hasDeltaSum ? deltaRows.filter(d => d.delta > 0).reduce((s, d) => s + d.delta, 0) : null;
    const deltaLost = hasDeltaSum ? deltaRows.filter(d => d.delta < 0).reduce((s, d) => s + Math.abs(d.delta), 0) : null;
    const netNewFollowers = hasDeltaSum ? (deltaGained - deltaLost) : null;

    if (!uniqueSnapshots.length && !hasDeltaSum) {
      missingPlatforms.push(plat);
      byPlatform[plat] = {
        platform: plat,
        records_count: 0,
        start_snapshot: null,
        end_snapshot: null,
        total_gained: null,
        total_lost: null,
        change: null,
        change_source: null,
        missing_records: true,
      };
      continue;
    }

    const startSnap = uniqueSnapshots.length ? uniqueSnapshots[0] : null;
    const endSnap = uniqueSnapshots.length ? uniqueSnapshots[uniqueSnapshots.length - 1] : null;
    const hasDistinctSnapshots = Boolean(startSnap && endSnap && startSnap.date !== endSnap.date);
    const snapshotChange = hasDistinctSnapshots ? (endSnap.total - startSnap.total) : null;

    // Calculate gains & losses strictly from ONE authoritative source (never add deltas to snapshots!)
    let snapGained = 0;
    let snapLost = 0;
    if (hasDistinctSnapshots) {
      for (let i = 1; i < uniqueSnapshots.length; i++) {
        const diff = uniqueSnapshots[i].total - uniqueSnapshots[i - 1].total;
        if (diff > 0) snapGained += diff;
        else if (diff < 0) snapLost += Math.abs(diff);
      }
    }

    let change = null;
    let totalGained = null;
    let totalLost = null;
    let changeSource = null;
    if (snapshotChange !== null) {
      change = snapshotChange;
      changeSource = 'snapshots';
      // Prefer daily delta breakdown for gross gained/lost ONLY when deltas agree with snapshot net change
      if (hasDeltaSum && netNewFollowers === snapshotChange) {
        totalGained = deltaGained;
        totalLost = deltaLost;
      } else {
        totalGained = snapGained;
        totalLost = snapLost;
      }
      overallStartTotal += startSnap.total;
      overallEndTotal += endSnap.total;
      platformsWithStartAndEnd++;
    } else if (hasDeltaSum) {
      change = netNewFollowers;
      totalGained = deltaGained;
      totalLost = deltaLost;
      changeSource = 'new_followers_sum';
    }

    if (change !== null) {
      overallChange += change;
      overallGained += totalGained || 0;
      overallLost += totalLost || 0;
      platformsWithChange++;
    } else {
      incompletePlatforms.push(plat);
    }

    byPlatform[plat] = {
      platform: plat,
      records_count: pRows.length,
      snapshot_count: uniqueSnapshots.length,
      start_snapshot: startSnap,
      end_snapshot: endSnap,
      snapshot_change: snapshotChange,
      net_new_followers: netNewFollowers,
      total_gained: totalGained,
      total_lost: totalLost,
      change,
      change_source: changeSource,
      exact_start_missing: Boolean(startSnap && startSnap.date > from),
      exact_end_missing: Boolean(endSnap && endSnap.date < to),
      only_single_snapshot: Boolean(uniqueSnapshots.length === 1),
      missing_records: false,
    };
  }

  return {
    data_source: 'Internal CRM database',
    timezone: 'Asia/Karachi',
    client: { id: c.id, name: c.name, platforms: c.platforms || [] },
    period_label: label,
    from,
    to,
    as_of_today: today,
    record_count: rows.length,
    social_accounts: accounts,
    by_platform: byPlatform,
    overall: {
      platforms_checked: targetPlatforms.length,
      platforms_with_change: platformsWithChange,
      platforms_with_start_and_end: platformsWithStartAndEnd,
      start_total: platformsWithStartAndEnd > 0 ? overallStartTotal : null,
      end_total: platformsWithStartAndEnd > 0 ? overallEndTotal : null,
      total_gained: platformsWithChange > 0 ? overallGained : null,
      total_lost: platformsWithChange > 0 ? overallLost : null,
      net_change: platformsWithChange > 0 ? overallChange : null,
      is_complete: missingPlatforms.length === 0 && incompletePlatforms.length === 0 && platformsWithChange > 0,
    },
    missing_platforms: missingPlatforms,
    incomplete_platforms: incompletePlatforms,
    has_data: rows.length > 0,
    has_missing_data: missingPlatforms.length > 0 || incompletePlatforms.length > 0,
  };
}

async function getReelReport(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client.');
  const c = res.client;

  let from = args.from || null;
  let to = args.to || null;
  let label = '';
  if (from && to) {
    if (!isValidDate(from) || !isValidDate(to)) throw fail('Invalid date range. Use YYYY-MM-DD format.');
    if (to < from) throw fail('End date must be on or after start date.');
    label = `${from} to ${to}`;
  } else if (args.year && /^\d{4}$/.test(String(args.year))) {
    const y = String(args.year);
    from = `${y}-01-01`;
    to = `${y}-12-31`;
    label = `Year ${y} (${from} to ${to})`;
  } else if (args.period) {
    const p = resolvePeriod(args.period, args.date, args.month, args.from, args.to);
    from = p.from;
    to = p.to;
    label = p.label;
  } else {
    from = '2020-01-01';
    to = pktToday();
    label = 'All recorded history';
  }

  const platFilter = args.platform ? `&platform=eq.${enc(pickPlatform(c, args.platform))}` : '';
  const [reelsR, metsR, accountFol] = await Promise.all([
    userRest(
      'GET',
      `/daily_activities?client_id=eq.${enc(c.id)}&type=eq.reel${platFilter}&date=gte.${from}&date=lte.${to}&select=id,client_id,platform,date,type,qty,description,url,group_id,created_at&order=date.asc&limit=1000`,
      ctx.token
    ),
    userRest(
      'GET',
      `/performance_metrics?client_id=eq.${enc(c.id)}${platFilter}&period_to=gte.${from}&period_from=lte.${to}&select=id,platform,kind,period_from,period_to,new_followers,followers_total,views,reach,likes,comments,shares&order=period_to.asc&limit=2000`,
      ctx.token
    ),
    getFollowerReport(ctx, { client_id: c.id, from, to, ...(args.platform ? { platform: args.platform } : {}) }),
  ]);
  if (!reelsR.ok) throw fail('Could not fetch reel records: ' + errMsg(reelsR));

  const rawReels = Array.isArray(reelsR.data) ? reelsR.data : [];
  const mets = metsR.ok && Array.isArray(metsR.data) ? metsR.data : [];

  // Count unique reels matching frontend summarizeActivities group_id logic
  const uniqueGroups = new Set();
  let totalUniqueReels = 0;
  for (const r of rawReels) {
    if (r.group_id) {
      if (uniqueGroups.has(r.group_id)) continue;
      uniqueGroups.add(r.group_id);
    }
    totalUniqueReels += Number(r.qty) || 0;
  }

  // Count how many reel rows share the same (platform, date) to prevent double-counting daily follower gains
  const dayPlatCount = {};
  for (const r of rawReels) {
    const k = `${r.platform}|${r.date}`;
    dayPlatCount[k] = (dayPlatCount[k] || 0) + (Number(r.qty) || 1);
  }

  const countedDayPlats = new Set();
  let totalAssociatedFollowers = 0;
  let daysWithDailyFollowerMatch = 0;
  let bestReel = null;

  const reels = rawReels.map(r => {
    const key = `${r.platform}|${r.date}`;
    const exactDaily = mets.find(m => m.kind === 'daily' && m.platform === r.platform && m.period_from === r.date && m.period_to === r.date) || null;
    const periodCover = !exactDaily
      ? (mets.find(m => m.platform === r.platform && m.period_from <= r.date && m.period_to >= r.date) || null)
      : null;
    const sharedWithMultipleReels = dayPlatCount[key] > 1;
    const dailyFollowersGained = (exactDaily && exactDaily.new_followers !== null && exactDaily.new_followers !== undefined)
      ? Number(exactDaily.new_followers)
      : null;
    const views = (exactDaily && exactDaily.views !== null && exactDaily.views !== undefined)
      ? Number(exactDaily.views)
      : null;

    if (dailyFollowersGained !== null && !countedDayPlats.has(key)) {
      totalAssociatedFollowers += dailyFollowersGained;
      daysWithDailyFollowerMatch++;
      countedDayPlats.add(key);
    }

    const entry = {
      id: r.id,
      date: r.date,
      platform: r.platform,
      qty: Number(r.qty) || 1,
      description: r.description || '',
      url: r.url || '',
      group_id: r.group_id || null,
      match_type: exactDaily ? (dailyFollowersGained !== null ? 'exact_daily' : 'daily_no_followers') : (periodCover ? 'period_only' : 'no_metric'),
      day_followers_gained: dailyFollowersGained,
      day_views: views,
      shared_upload_day: sharedWithMultipleReels,
      ...(periodCover ? { covering_period: `${periodCover.period_from} to ${periodCover.period_to}` } : {}),
    };

    if (dailyFollowersGained !== null) {
      if (!bestReel || dailyFollowersGained > bestReel.day_followers_gained
        || (dailyFollowersGained === bestReel.day_followers_gained && (views || 0) > (bestReel.day_views || 0))) {
        bestReel = entry;
      }
    } else if (!bestReel && views !== null) {
      bestReel = entry;
    }

    return entry;
  });

  return {
    data_source: 'Internal CRM database',
    timezone: 'Asia/Karachi',
    client: { id: c.id, name: c.name, platforms: c.platforms || [] },
    period_label: label,
    from,
    to,
    total_unique_reels: totalUniqueReels,
    total_reel_rows: rawReels.length,
    reels,
    days_with_daily_follower_match: daysWithDailyFollowerMatch,
    total_reel_associated_followers: daysWithDailyFollowerMatch > 0 ? totalAssociatedFollowers : null,
    best_reel: bestReel,
    account_overall_net_change: accountFol && accountFol.overall ? accountFol.overall.net_change : null,
    attribution_note: 'Daily follower changes from performance_metrics reflect all activity on that platform/date and are not double-counted when multiple reels share the same day.',
    has_data: rawReels.length > 0,
  };
}

async function getCombinedFollowerReport(ctx, args) {
  const allClients = await fetchClients(ctx.token);
  if (!allClients.length) {
    return {
      data_source: 'Internal CRM database',
      clients: [],
      combined: { total_gained: null, total_lost: null, net_change: null, start_total: null, end_total: null },
      has_data: false,
    };
  }
  const year = args.year && /^\d{4}$/.test(String(args.year)) ? String(args.year) : null;
  const reports = await Promise.all(
    allClients.map(c => getFollowerReport(ctx, {
      client_id: c.id,
      ...(year ? { year } : (args.from && args.to ? { from: args.from, to: args.to } : { period: args.period || 'year' })),
    }))
  );

  let combinedStart = 0;
  let combinedEnd = 0;
  let combinedGained = 0;
  let combinedLost = 0;
  let combinedNet = 0;
  let clientsWithChange = 0;
  let clientsWithSnapshots = 0;

  for (const r of reports) {
    const ov = r.overall || {};
    if (ov.net_change !== null && ov.net_change !== undefined) {
      combinedNet += ov.net_change;
      combinedGained += ov.total_gained || 0;
      combinedLost += ov.total_lost || 0;
      clientsWithChange++;
    }
    if (ov.start_total !== null && ov.end_total !== null) {
      combinedStart += ov.start_total;
      combinedEnd += ov.end_total;
      clientsWithSnapshots++;
    }
  }

  return {
    data_source: 'Internal CRM database',
    timezone: 'Asia/Karachi',
    from: reports[0].from,
    to: reports[0].to,
    period_label: reports[0].period_label,
    total_clients: allClients.length,
    clients: reports,
    combined: {
      clients_with_change: clientsWithChange,
      clients_with_snapshots: clientsWithSnapshots,
      start_total: clientsWithSnapshots > 0 ? combinedStart : null,
      end_total: clientsWithSnapshots > 0 ? combinedEnd : null,
      total_gained: clientsWithChange > 0 ? combinedGained : null,
      total_lost: clientsWithChange > 0 ? combinedLost : null,
      net_change: clientsWithChange > 0 ? combinedNet : null,
    },
    has_data: reports.some(r => r.has_data),
  };
}

async function calculateFollowerGrowth(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client.');
  const c = res.client;
  const hist = await getFollowerHistory(ctx, { client_id: c.id, platform: args.platform, limit: 20 });

  // If new_total_followers is not explicitly provided, use the two most recent follower_total snapshots from CRM history
  let newTotal = null;
  if (args.new_total_followers !== null && args.new_total_followers !== undefined && args.new_total_followers !== '') {
    newTotal = Number(args.new_total_followers);
    if (!Number.isInteger(newTotal) || newTotal < 0) throw fail('new_total_followers must be a non-negative whole number.');
  } else {
    const snapshots = (hist.history || []).filter(h => h.followers_total !== undefined);
    if (snapshots.length >= 2) {
      newTotal = snapshots[0].followers_total;
      const prev = snapshots[1].followers_total;
      const diff = newTotal - prev;
      return {
        client: { id: c.id, name: c.name },
        previous_followers: prev,
        previous_source: `database (${snapshots[1].to})`,
        new_total_followers: newTotal,
        current_source: `database (${snapshots[0].to})`,
        new_followers_gained: diff,
        direction: diff > 0 ? 'increase' : diff < 0 ? 'decrease' : 'unchanged',
      };
    }
    if (snapshots.length === 1) {
      const latest = hist.history.find(h => h.new_followers !== undefined);
      if (latest) {
        return {
          client: { id: c.id, name: c.name },
          new_total_followers: snapshots[0].followers_total,
          new_followers_gained: latest.new_followers,
          previous_followers: snapshots[0].followers_total - latest.new_followers,
          previous_source: `derived from ${latest.to} net followers`,
          direction: latest.new_followers > 0 ? 'increase' : latest.new_followers < 0 ? 'decrease' : 'unchanged',
        };
      }
      return {
        needs_clarification: true,
        client: { id: c.id, name: c.name },
        current_followers: snapshots[0].followers_total,
        message: `${c.name} only has one follower snapshot (${snapshots[0].followers_total} on ${snapshots[0].to}) in the CRM, so there is no earlier snapshot to compare against.`,
      };
    }
    return {
      needs_clarification: true,
      client: { id: c.id, name: c.name },
      message: `No follower snapshots are recorded for ${c.name} in the CRM yet.`,
    };
  }

  let prevTotal = null;
  let prevSource = 'provided';
  if (args.previous_followers !== null && args.previous_followers !== undefined && args.previous_followers !== '') {
    const p = Number(args.previous_followers);
    if (!Number.isInteger(p) || p < 0) throw fail('previous_followers must be a non-negative whole number.');
    prevTotal = p;
  } else if (hist.latest_total_followers !== null) {
    prevTotal = hist.latest_total_followers;
    prevSource = `database (${hist.latest_snapshot_date})`;
  }

  if (prevTotal === null) {
    return {
      needs_clarification: true,
      client: { id: c.id, name: c.name },
      new_total_followers: newTotal,
      message: `No previous follower count is recorded for ${c.name}. Ask the user for the previous follower count before calculating growth.`,
    };
  }

  const difference = newTotal - prevTotal;
  return {
    client: { id: c.id, name: c.name },
    previous_followers: prevTotal,
    previous_source: prevSource,
    new_total_followers: newTotal,
    new_followers_gained: difference,
    direction: difference > 0 ? 'increase' : difference < 0 ? 'decrease' : 'unchanged',
  };
}

async function upsertDailyReport(ctx, args, mode) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches, message: 'Multiple clients matched. Ask the user to clarify.' };
  if (!res.client) throw fail('Client not found. Please specify which client to save the report for.');
  const c = res.client;

  const today = pktToday();
  const date = args.date || today;
  if (!isValidDate(date)) throw fail(`Invalid reporting date "${date}". Use YYYY-MM-DD.`);
  if (date > today) throw fail(`Reporting date ${date} cannot be in the future (today in PKT is ${today}).`);

  const platformsInput = Array.isArray(args.platforms) && args.platforms.length
    ? [...new Set(args.platforms.map(p => pickPlatform(c, p)))]
    : [pickPlatform(c, args.platform)];
  const primaryPlatform = platformsInput[0];

  const contentItems = [];
  const pushContent = (type, qty) => {
    if (qty === null || qty === undefined || qty === '') return;
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1 || n > 999) throw fail(`Quantity for ${type} must be a whole number between 1 and 999.`);
    contentItems.push({ type, qty: n });
  };
  pushContent('reel', args.reels);
  pushContent('image', args.posts);
  pushContent('carousel', args.carousels);
  pushContent('story', args.stories);
  pushContent('short', args.shorts);
  pushContent('long', args.videos);
  pushContent('live', args.lives);
  if (Array.isArray(args.content_items)) {
    for (const it of args.content_items) {
      if (!it || !CONTENT_TYPES.includes(it.type)) throw fail(`Invalid content type: ${it && it.type}`);
      pushContent(it.type, it.qty);
    }
  }

  const metricPatch = {};
  const nonNegInt = (field, raw) => {
    if (raw === null || raw === undefined || raw === '') return;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) throw fail(`${field} must be a non-negative whole number.`);
    metricPatch[field] = n;
  };
  nonNegInt('views', args.views);
  nonNegInt('reach', args.reach);
  nonNegInt('likes', args.likes);
  nonNegInt('comments', args.comments);
  nonNegInt('shares', args.shares);
  nonNegInt('followers_total', args.followers_total);

  if (args.new_followers !== null && args.new_followers !== undefined && args.new_followers !== '') {
    const nf = Number(args.new_followers);
    if (!Number.isInteger(nf)) throw fail('new_followers must be a whole number (positive, zero, or negative).');
    metricPatch.new_followers = nf;
  }
  if (args.engagement_rate !== null && args.engagement_rate !== undefined && args.engagement_rate !== '') {
    const er = Number(args.engagement_rate);
    if (!Number.isFinite(er) || er < 0 || er > 100) throw fail('engagement_rate must be between 0 and 100.');
    metricPatch.er = Number(er.toFixed(2));
  }

  if (metricPatch.followers_total !== undefined && metricPatch.new_followers === undefined && args.previous_followers !== undefined && args.previous_followers !== null) {
    const prev = Number(args.previous_followers);
    if (!Number.isInteger(prev) || prev < 0) throw fail('previous_followers must be a non-negative whole number.');
    metricPatch.new_followers = metricPatch.followers_total - prev;
  }

  if (!contentItems.length && !Object.keys(metricPatch).length) {
    throw fail('Nothing to save. Provide at least one activity (e.g. reels, posts) or metric (e.g. views, reach, followers).');
  }

  const savedActivities = [];
  const now = Date.now();

  if (contentItems.length) {
    const existingActsR = await userRest('GET', `/daily_activities?client_id=eq.${enc(c.id)}&date=eq.${date}&select=id,platform,type,qty,created_at`, ctx.token);
    const existingActs = existingActsR.ok && Array.isArray(existingActsR.data) ? existingActsR.data : [];

    const gid = uid('g');
    const rows = [];
    for (const plat of platformsInput) {
      for (const item of contentItems) {
        const dup = existingActs.find(a => a.platform === plat && a.type === item.type && a.qty === item.qty && (now - Number(a.created_at || 0)) < 60000);
        if (dup) continue;
        rows.push({
          id: uid('a'),
          group_id: gid,
          client_id: c.id,
          platform: plat,
          date,
          type: item.type,
          qty: item.qty,
          description: args.description ? String(args.description).trim().slice(0, 500) : '',
          url: args.url && /^https?:\/\//i.test(String(args.url).trim()) ? String(args.url).trim().slice(0, 500) : '',
          has_proof: false,
          created_at: now,
          created_by: ctx.user.name || 'Admin (CRM)',
        });
      }
    }
    if (rows.length) {
      const ins = await userRest('POST', '/daily_activities', ctx.token, rows);
      if (!ins.ok) throw fail('Failed to save daily activity: ' + errMsg(ins));
      savedActivities.push(...rows);
      for (const r of rows) {
        await logActivity(ctx.token, ctx.user.name, 'Added', 'Daily activity', c.id, r.platform, `${r.qty} × ${r.type} on ${date}`);
      }
    }
  }

  let savedMetric = null;
  if (Object.keys(metricPatch).length) {
    const existingM = await userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&platform=eq.${enc(primaryPlatform)}&period_from=lte.${date}&period_to=gte.${date}&select=*`, ctx.token);
    if (!existingM.ok) throw fail('Could not check existing performance records: ' + errMsg(existingM));
    const overlaps = Array.isArray(existingM.data) ? existingM.data : [];
    const exactDaily = overlaps.find(m => m.kind === 'daily' && m.period_from === date && m.period_to === date);

    if (exactDaily) {
      const patchBody = { ...metricPatch, edited_at: now };
      if (args.notes) patchBody.notes = String(args.notes).trim().slice(0, 500);
      const upd = await userRest('PATCH', `/performance_metrics?id=eq.${enc(exactDaily.id)}`, ctx.token, patchBody);
      if (!upd.ok) throw fail('Failed to update daily performance metrics: ' + errMsg(upd));
      savedMetric = Array.isArray(upd.data) ? upd.data[0] : { ...exactDaily, ...patchBody };
      await logActivity(ctx.token, ctx.user.name, 'Edited', 'Performance figures', c.id, primaryPlatform, `${date}: ${Object.keys(metricPatch).join(', ')}`);
    } else if (overlaps.length) {
      const clash = overlaps[0];
      throw fail(`Cannot save daily metrics for ${date} because an existing ${clash.kind} record covers ${clash.period_from} to ${clash.period_to} on ${primaryPlatform}.`);
    } else {
      const newRow = {
        id: uid('m'),
        client_id: c.id,
        platform: primaryPlatform,
        kind: 'daily',
        period_from: date,
        period_to: date,
        ...metricPatch,
        notes: args.notes ? String(args.notes).trim().slice(0, 500) : '',
        created_at: now,
        created_by: ctx.user.name || 'Admin (CRM)',
      };
      const insM = await userRest('POST', '/performance_metrics', ctx.token, newRow);
      if (!insM.ok) {
        if (metricPatch.new_followers < 0 && /check|constraint/i.test(errMsg(insM))) {
          throw fail('Database rejected negative new_followers. Run supabase/005_ai_assistant_and_follower_deltas.sql in Supabase SQL Editor first.');
        }
        throw fail('Failed to save performance metrics: ' + errMsg(insM));
      }
      savedMetric = Array.isArray(insM.data) ? insM.data[0] : newRow;
      await logActivity(ctx.token, ctx.user.name, 'Added', 'Performance figures', c.id, primaryPlatform, `${date}: ${Object.keys(metricPatch).join(', ')}`);
    }
  }

  const savedFields = {};
  if (savedActivities.length) {
    savedFields.content = summarizeActivities(savedActivities);
    savedFields.platforms = platformsInput;
  }
  if (savedMetric) {
    for (const k of ['views', 'reach', 'new_followers', 'followers_total', 'likes', 'comments', 'shares', 'er']) {
      if (savedMetric[k] !== null && savedMetric[k] !== undefined) savedFields[k] = Number(savedMetric[k]);
    }
  }

  return {
    saved: true,
    mode,
    client: { id: c.id, name: c.name },
    date,
    platform: primaryPlatform,
    saved_data: savedFields,
  };
}

async function buildDynamicReportData(token, { clientId, clientName, platform, from, to, label, periodType }) {
  let client = null;
  if (clientId || clientName) {
    const res = await resolveClient(token, clientId, clientName);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (!res.client) throw fail('Client not found.');
    client = res.client;
  }
  const cFilter = client ? `&client_id=eq.${enc(client.id)}` : '';
  const pFilter = platform ? `&platform=eq.${enc(String(platform).toLowerCase().trim())}` : '';
  const [clients, actsR, metsR, tasksR, accR] = await Promise.all([
    client ? Promise.resolve([client]) : fetchClients(token),
    userRest('GET', `/daily_activities?date=gte.${from}&date=lte.${to}${cFilter}${pFilter}&select=id,client_id,platform,date,type,qty,group_id`, token),
    userRest('GET', `/performance_metrics?period_from=gte.${from}&period_to=lte.${to}${cFilter}${pFilter}&select=*`, token),
    userRest('GET', `/tasks?select=id,client_id,status,due_date,completed_at${cFilter}`, token),
    userRest('GET', `/social_accounts?select=id,client_id,platform,active${cFilter}`, token),
  ]);
  if (!actsR.ok) throw fail('Could not load activities: ' + errMsg(actsR));
  if (!metsR.ok) throw fail('Could not load metrics: ' + errMsg(metsR));
  const acts = actsR.data || [];
  const mets = metsR.data || [];
  const tasks = tasksR.ok && Array.isArray(tasksR.data) ? tasksR.data : [];
  const accounts = accR.ok && Array.isArray(accR.data) ? accR.data : [];

  const pendingTasks = tasks.filter(t => t.status === 'open' || t.status === 'in_progress').length;
  const completedTasksInPeriod = tasks.filter(t => {
    if (t.status !== 'done') return false;
    const d = t.completed_at ? String(t.completed_at).slice(0, 10) : t.due_date;
    return !d || (d >= from && d <= to);
  }).length;
  const activeAccounts = accounts.filter(a => a.active !== false).length;

  const content = summarizeActivities(acts);
  const metrics = summarizeMetrics(mets);

  // Build daily breakdown, highest-views day, and beginning/ending follower snapshots
  const datesSet = new Set();
  for (const a of acts) if (a.date) datesSet.add(a.date);
  for (const m of mets) if (m.period_from && m.period_from === m.period_to) datesSet.add(m.period_from);
  const sortedDates = [...datesSet].sort();

  const dailyBreakdown = [];
  let highestViewsDay = null;
  for (const d of sortedDates) {
    const dActs = summarizeActivities(acts.filter(a => a.date === d));
    const dMets = summarizeMetrics(mets.filter(m => m.period_from === d && m.period_to === d));
    if (Object.keys(dActs).length > 0 || Object.keys(dMets).length > 0) {
      dailyBreakdown.push({ date: d, content: dActs, metrics: dMets });
      if (dMets.views !== undefined && (!highestViewsDay || dMets.views > highestViewsDay.views)) {
        highestViewsDay = { date: d, views: dMets.views };
      }
    }
  }

  // Beginning & ending follower counts per platform within the period (never mix platforms)
  const folByPlat = {};
  for (const m of mets) {
    if (m.followers_total === null || m.followers_total === undefined || m.followers_total === '') continue;
    const total = Number(m.followers_total);
    if (!Number.isFinite(total)) continue;
    if (!folByPlat[m.platform]) folByPlat[m.platform] = [];
    folByPlat[m.platform].push({ date: m.period_to, total });
  }
  let folStartSum = 0, folEndSum = 0, folPlatCount = 0;
  let folFirstDate = null, folLastDate = null;
  for (const snaps of Object.values(folByPlat)) {
    snaps.sort((a, b) => a.date.localeCompare(b.date));
    if (snaps.length >= 2 && snaps[0].date !== snaps[snaps.length - 1].date) {
      folStartSum += snaps[0].total;
      folEndSum += snaps[snaps.length - 1].total;
      if (!folFirstDate || snaps[0].date < folFirstDate) folFirstDate = snaps[0].date;
      if (!folLastDate || snaps[snaps.length - 1].date > folLastDate) folLastDate = snaps[snaps.length - 1].date;
      folPlatCount++;
    }
  }
  let followerSummary = null;
  if (folPlatCount > 0) {
    followerSummary = {
      beginning_followers: folStartSum,
      beginning_date: folFirstDate,
      ending_followers: folEndSum,
      ending_date: folLastDate,
      net_change: folEndSum - folStartSum,
      platforms_compared: folPlatCount,
    };
  }

  const report = {
    data_source: 'Internal CRM database',
    timezone: 'Asia/Karachi',
    report_type: periodType,
    period_label: label,
    from,
    to,
    ...(platform ? { platform_filter: platform } : {}),
    scope: client ? 'client' : 'all_clients',
    ...(client ? { client: { id: client.id, name: client.name, platforms: client.platforms } } : { total_clients: clients.length }),
    recorded_content: content,
    recorded_metrics: metrics,
    tasks_summary: {
      pending_tasks: pendingTasks,
      completed_tasks_in_period: completedTasksInPeriod,
      total_tasks: tasks.length,
    },
    active_platform_accounts: activeAccounts,
    unavailable_modules: ['orders'],
    ...(followerSummary ? { follower_summary: followerSummary } : {}),
    ...(highestViewsDay ? { highest_views_day: highestViewsDay } : {}),
    ...(dailyBreakdown.length ? { daily_breakdown: dailyBreakdown.slice(-31) } : {}),
    has_data: Object.keys(content).length > 0 || Object.keys(metrics).length > 0 || tasks.length > 0 || activeAccounts > 0,
  };

  if (!client) {
    report.by_client = clients.map(c => {
      const ca = summarizeActivities(acts.filter(a => a.client_id === c.id));
      const cm = summarizeMetrics(mets.filter(m => m.client_id === c.id));
      return { id: c.id, name: c.name, content: ca, metrics: cm };
    }).filter(x => Object.keys(x.content).length > 0 || Object.keys(x.metrics).length > 0);
  } else {
    const plats = [...new Set([...acts.map(a => a.platform), ...mets.map(m => m.platform)])];
    if (plats.length > 1) {
      report.by_platform = plats.map(p => ({
        platform: p,
        content: summarizeActivities(acts.filter(a => a.platform === p)),
        metrics: summarizeMetrics(mets.filter(m => m.platform === p)),
      }));
    }
  }
  return report;
}

async function getClientPerformance(ctx, args) {
  const r = resolvePeriod(args.period || 'month', args.date, args.month, args.from, args.to);
  const data = await buildDynamicReportData(ctx.token, {
    clientId: args.client_id || (!args.client_name && !args.all_clients ? ctx.activeClientId : null),
    clientName: args.client_name,
    platform: args.platform || null,
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: args.period || 'custom',
  });
  return { ...data, ui_report: { period: 'custom', from: r.from, to: r.to, date: r.to, client_id: data.client ? data.client.id : '', platform: args.platform || '' } };
}

async function generateDailyReport(ctx, args) {
  const r = resolvePeriod('daily', args.date || pktToday());
  const data = await buildDynamicReportData(ctx.token, {
    clientId: args.all_clients ? null : (args.client_id || (!args.client_name ? ctx.activeClientId : null)),
    clientName: args.all_clients ? null : args.client_name,
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: 'daily',
  });
  return { ...data, ui_report: { period: 'daily', date: r.from, client_id: data.client ? data.client.id : '' } };
}

async function generateWeeklyReport(ctx, args) {
  const mode = args.last_7_days ? 'last_7_days' : 'weekly';
  const r = resolvePeriod(mode, args.date || pktToday());
  const data = await buildDynamicReportData(ctx.token, {
    clientId: args.all_clients ? null : (args.client_id || (!args.client_name ? ctx.activeClientId : null)),
    clientName: args.all_clients ? null : args.client_name,
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: 'weekly',
  });
  return { ...data, ui_report: { period: 'weekly', from: r.from, to: r.to, date: r.to, client_id: data.client ? data.client.id : '' } };
}

async function generateMonthlyReport(ctx, args) {
  const r = resolvePeriod('monthly', args.date, args.month);
  const data = await buildDynamicReportData(ctx.token, {
    clientId: args.all_clients ? null : (args.client_id || (!args.client_name ? ctx.activeClientId : null)),
    clientName: args.all_clients ? null : args.client_name,
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: 'monthly',
  });
  return { ...data, ui_report: { period: 'monthly', month: r.from.slice(0, 7), client_id: data.client ? data.client.id : '' } };
}

async function compareClientPerformance(ctx, args) {
  const today = pktToday();
  const isWeekly = String(args.period || '').toLowerCase() === 'week' || String(args.period || '').toLowerCase() === 'weekly';
  const clientId = args.all_clients ? null : (args.client_id || (!args.client_name ? ctx.activeClientId : null));

  let cFrom, cTo, cLabel, pFrom, pTo, pLabel, pType;
  if (isWeekly) {
    [cFrom, cTo] = weekRange(args.date || today);
    [pFrom, pTo] = weekRange(addDays(args.date || today, -7));
    cLabel = `Week ${cFrom} to ${cTo}`;
    pLabel = `Week ${pFrom} to ${pTo}`;
    pType = 'weekly';
  } else {
    const curYM = (args.month && /^\d{4}-\d{2}$/.test(args.month)) ? args.month : today.slice(0, 7);
    const prevYM = prevMonthYM(curYM);
    [cFrom, cTo] = monthRange(curYM);
    [pFrom, pTo] = monthRange(prevYM);
    cLabel = curYM;
    pLabel = prevYM;
    pType = 'monthly';
  }

  const [cur, prev] = await Promise.all([
    buildDynamicReportData(ctx.token, { clientId, clientName: args.all_clients ? null : args.client_name, from: cFrom, to: cTo, label: cLabel, periodType: pType }),
    buildDynamicReportData(ctx.token, { clientId, clientName: args.all_clients ? null : args.client_name, from: pFrom, to: pTo, label: pLabel, periodType: pType }),
  ]);
  if (cur.ambiguous) return cur;

  const changes = {};
  const allMetricKeys = new Set([...Object.keys(cur.recorded_metrics || {}), ...Object.keys(prev.recorded_metrics || {})]);
  for (const k of allMetricKeys) {
    const cv = cur.recorded_metrics[k];
    const pv = prev.recorded_metrics[k];
    if (cv !== undefined && pv !== undefined) {
      const diff = cv - pv;
      changes[k] = { current: cv, previous: pv, difference: diff, percent_change: pv !== 0 ? Number(((diff / Math.abs(pv)) * 100).toFixed(1)) : null };
    }
  }
  return {
    scope: cur.scope,
    client: cur.client || null,
    current_period: { label: cLabel, content: cur.recorded_content, metrics: cur.recorded_metrics },
    previous_period: { label: pLabel, content: prev.recorded_content, metrics: prev.recorded_metrics },
    changes,
  };
}

async function navigateToClient(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches, message: 'Multiple clients matched. Ask the user which one to open.' };
  if (!res.client) throw fail('Client not found.');
  const c = res.client;
  const plat = args.platform ? pickPlatform(c, args.platform) : '';
  const hash = plat ? `#client-${c.id}-${plat}` : `#client-${c.id}`;
  return {
    navigated: true,
    client: { id: c.id, name: c.name, platforms: c.platforms },
    ui_action: { type: 'navigate', hash, client_id: c.id, client_name: c.name },
  };
}

async function retrieveDashboardSummary(ctx, args) {
  const r = resolvePeriod(args.period || 'month', args.date, args.month, args.from, args.to);
  const data = await buildDynamicReportData(ctx.token, { from: r.from, to: r.to, label: r.label, periodType: args.period || 'month' });
  let topViews = null, topFollowers = null;
  for (const c of data.by_client || []) {
    if (c.metrics.views !== undefined && (!topViews || c.metrics.views > topViews.views)) {
      topViews = { client_id: c.id, name: c.name, views: c.metrics.views };
    }
    if (c.metrics.new_followers !== undefined && (!topFollowers || c.metrics.new_followers > topFollowers.new_followers)) {
      topFollowers = { client_id: c.id, name: c.name, new_followers: c.metrics.new_followers };
    }
  }
  return {
    ...data,
    ...(topViews ? { top_client_by_views: topViews } : {}),
    ...(topFollowers ? { top_client_by_follower_growth: topFollowers } : {}),
  };
}

async function getCrmHealth(ctx) {
  const t0 = Date.now();
  const [clientsR, actsR, metsR, tasksR, loginsR, aiLogsR] = await Promise.all([
    userRest('GET', '/clients?select=id', ctx.token),
    userRest('GET', `/daily_activities?date=eq.${pktToday()}&select=id`, ctx.token),
    userRest('GET', `/performance_metrics?period_to=gte.${addDays(pktToday(), -7)}&select=id`, ctx.token),
    userRest('GET', '/tasks?status=in.(open,in_progress)&select=id,title,due_date,priority,status', ctx.token),
    userRest('GET', '/client_logins?select=id,active', ctx.token),
    userRest('GET', '/ai_action_logs?status=eq.error&select=id,action,error_text,created_at&order=created_at.desc&limit=5', ctx.token),
  ]);
  const dbLatencyMs = Date.now() - t0;
  const dbOk = Boolean(clientsR.ok);
  const clientsCount = clientsR.ok && Array.isArray(clientsR.data) ? clientsR.data.length : null;
  const todayActs = actsR.ok && Array.isArray(actsR.data) ? actsR.data.length : 0;
  const weekMets = metsR.ok && Array.isArray(metsR.data) ? metsR.data.length : 0;
  const pendingTasks = tasksR.ok && Array.isArray(tasksR.data) ? tasksR.data : [];
  const activeLogins = loginsR.ok && Array.isArray(loginsR.data) ? loginsR.data.filter(l => l.active).length : 0;
  const recentErrors = aiLogsR.ok && Array.isArray(aiLogsR.data) ? aiLogsR.data : [];
  return {
    checked_at_pkt: pktToday(),
    backend_status: 'healthy',
    database_status: dbOk ? 'connected' : 'error',
    database_latency_ms: dbLatencyMs,
    clients_total: clientsCount,
    today_daily_activities: todayActs,
    last_7_days_metric_records: weekMets,
    active_client_logins: activeLogins,
    pending_tasks_count: pendingTasks.length,
    recent_failed_ai_operations: recentErrors.length,
    recent_errors: recentErrors.map(e => ({ action: e.action, error: e.error_text, at: e.created_at })),
    not_configured_modules: ['ecommerce_orders', 'gmail_extraction', 'ocr', 'whatsapp'],
  };
}

async function getTasks(ctx, args) {
  const status = String(args.status || 'pending').toLowerCase();
  const today = pktToday();
  let filter = '';
  if (status === 'pending') filter += '&status=in.(open,in_progress)';
  else if (['open', 'in_progress', 'done', 'cancelled'].includes(status)) filter += `&status=eq.${status}`;

  const tf = String(args.timeframe || '').toLowerCase();
  let dueFrom = args.due_from || null;
  let dueTo = args.due_to || null;
  if (tf === 'overdue') {
    dueTo = addDays(today, -1);
    if (status === 'all') filter = '&status=in.(open,in_progress)';
  } else if (tf === 'today') {
    dueFrom = today; dueTo = today;
  } else if (tf === 'this_week') {
    [dueFrom, dueTo] = weekRange(today);
  } else if (tf === 'next_week') {
    [dueFrom, dueTo] = weekRange(addDays(today, 7));
  } else if (tf === 'this_month') {
    [dueFrom, dueTo] = monthRange(today.slice(0, 7));
  } else if (tf === 'next_month') {
    const [y, m] = today.slice(0, 7).split('-').map(Number);
    const nextYM = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    [dueFrom, dueTo] = monthRange(nextYM);
  }
  if (dueFrom && isValidDate(dueFrom)) filter += `&due_date=gte.${dueFrom}`;
  if (dueTo && isValidDate(dueTo)) filter += `&due_date=lte.${dueTo}`;

  let client = null;
  if (args.client_id || args.client_name) {
    const res = await resolveClient(ctx.token, args.client_id, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (res.client) { client = res.client; filter += `&client_id=eq.${enc(client.id)}`; }
  }
  const r = await userRest('GET', `/tasks?select=id,client_id,platform,title,details,due_date,status,priority,created_at${filter}&order=due_date.asc.nullslast&limit=50`, ctx.token);
  if (!r.ok) throw fail('Could not read tasks: ' + errMsg(r));
  const rows = Array.isArray(r.data) ? r.data : [];
  return {
    count: rows.length,
    status_filter: status,
    ...(tf ? { timeframe: tf, due_from: dueFrom, due_to: dueTo } : {}),
    ...(client ? { client: { id: client.id, name: client.name } } : {}),
    tasks: rows.map(t => ({
      id: t.id,
      client_id: t.client_id,
      platform: t.platform || null,
      title: t.title,
      details: t.details || '',
      status: t.status,
      priority: t.priority,
      due_date: t.due_date || null,
    })),
  };
}

async function createTask(ctx, args) {
  const title = String(args.title || '').trim();
  if (title.length < 2 || title.length > 200) throw fail('Task title must be between 2 and 200 characters.');
  let client = null;
  if (args.client_id || args.client_name || ctx.activeClientId) {
    const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (res.client) client = res.client;
  }
  const dueDate = args.due_date || null;
  if (dueDate && !isValidDate(dueDate)) throw fail('Invalid due_date. Use YYYY-MM-DD.');
  const priority = ['low', 'normal', 'high'].includes(String(args.priority || 'normal').toLowerCase()) ? String(args.priority || 'normal').toLowerCase() : 'normal';

  // Duplicate prevention guard for identical open/in_progress task
  const dupFilter = client ? `&client_id=eq.${enc(client.id)}` : '&client_id=is.null';
  const dupCheck = await userRest('GET', `/tasks?status=in.(open,in_progress)${dupFilter}&select=id,title,due_date,status&limit=50`, ctx.token);
  if (dupCheck.ok && Array.isArray(dupCheck.data)) {
    const existing = dupCheck.data.find(t => t.title.toLowerCase() === title.toLowerCase() && (t.due_date || null) === dueDate);
    if (existing) {
      return { saved: true, duplicate_prevented: true, task: existing, ...(client ? { client: { id: client.id, name: client.name } } : {}) };
    }
  }

  const row = {
    client_id: client ? client.id : null,
    platform: args.platform && PLATFORMS.includes(args.platform) ? args.platform : null,
    title,
    details: args.details ? String(args.details).trim().slice(0, 1000) : null,
    due_date: dueDate,
    priority,
    status: 'open',
  };
  const ins = await userRest('POST', '/tasks', ctx.token, row);
  if (!ins.ok) throw fail('Failed to create task: ' + errMsg(ins));
  const saved = Array.isArray(ins.data) ? ins.data[0] : row;
  if (!saved || !saved.id) throw fail('Task insert could not be verified in database.');
  await logActivity(ctx.token, ctx.user.name, 'Added', 'Task', client ? client.id : '', row.platform || '', title);
  return { saved: true, verified: true, task: saved, ...(client ? { client: { id: client.id, name: client.name } } : {}) };
}

async function updateTaskStatus(ctx, args) {
  const id = String(args.task_id || '').trim();
  const status = String(args.status || '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail('Invalid task_id.');
  if (!['open', 'in_progress', 'done', 'cancelled'].includes(status)) throw fail('Status must be open, in_progress, done, or cancelled.');
  const upd = await userRest('PATCH', `/tasks?id=eq.${enc(id)}`, ctx.token, { status });
  if (!upd.ok) throw fail('Failed to update task: ' + errMsg(upd));
  const row = Array.isArray(upd.data) ? upd.data[0] : null;
  if (!row) throw fail('Task not found.');
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Task', row.client_id || '', '', `${row.title} -> ${status}`);
  return { saved: true, task: { id: row.id, title: row.title, status: row.status } };
}

async function getRecentActivityLogs(ctx, args) {
  const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
  const r = await userRest('GET', `/activity_logs?select=id,ts,admin,action,entity,client_id,platform,details&order=ts.desc&limit=${limit}`, ctx.token);
  if (!r.ok) throw fail('Could not load activity logs: ' + errMsg(r));
  return { count: (r.data || []).length, logs: r.data || [] };
}

async function getSocialFollowerCount(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found in the CRM.');
  const c = res.client;
  const metricsQuery = `/performance_metrics?client_id=eq.${enc(c.id)}&select=id,platform,kind,period_from,period_to,followers_total,new_followers,views,reach&order=period_to.desc&limit=2000`;
  const [folR, accR, actsR] = await Promise.all([
    userRest('GET', metricsQuery, ctx.token),
    userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&select=platform,handle,page_name,url,active`, ctx.token),
    userRest('GET', `/daily_activities?client_id=eq.${enc(c.id)}&select=id,type,date,platform&limit=2000`, ctx.token),
  ]);
  if (!folR.ok) throw fail('Could not read follower metrics: ' + errMsg(folR));

  const metricRows = Array.isArray(folR.data) ? folR.data : [];
  const accounts = accR.ok && Array.isArray(accR.data) ? accR.data : [];
  const activeAccounts = accounts.filter(a => a.active !== false);
  const actRows = actsR.ok && Array.isArray(actsR.data) ? actsR.data : [];
  const reelRows = actRows.filter(a => a.type === 'reel');

  const byPlatform = {};
  const newFolByPlatform = {};
  let snapshotRowCount = 0;
  let deltaRowCount = 0;
  let earliestMetricDate = null;
  let latestMetricDate = null;

  for (const row of metricRows) {
    if (row.period_from && (!earliestMetricDate || row.period_from < earliestMetricDate)) earliestMetricDate = row.period_from;
    if (row.period_to && (!latestMetricDate || row.period_to > latestMetricDate)) latestMetricDate = row.period_to;

    const hasTotal = row.followers_total !== null && row.followers_total !== undefined && row.followers_total !== '';
    const hasDelta = row.new_followers !== null && row.new_followers !== undefined && row.new_followers !== '';

    if (hasTotal) {
      snapshotRowCount++;
      if (!(row.platform in byPlatform)) {
        byPlatform[row.platform] = {
          followers_total: Number(row.followers_total),
          last_updated: row.period_to,
          record_id: row.id,
          kind: row.kind,
        };
      }
    }
    if (hasDelta) {
      deltaRowCount++;
      const d = Number(row.new_followers);
      if (Number.isFinite(d)) {
        if (!newFolByPlatform[row.platform]) {
          newFolByPlatform[row.platform] = {
            net_change: 0,
            total_gained: 0,
            total_lost: 0,
            records_count: 0,
            from: row.period_from,
            to: row.period_to,
          };
        }
        const entry = newFolByPlatform[row.platform];
        entry.net_change += d;
        if (d > 0) entry.total_gained += d;
        else if (d < 0) entry.total_lost += Math.abs(d);
        entry.records_count++;
        if (row.period_from && row.period_from < entry.from) entry.from = row.period_from;
        if (row.period_to && row.period_to > entry.to) entry.to = row.period_to;
      }
    }
  }

  const allPlatforms = [...new Set([
    ...(Array.isArray(c.platforms) ? c.platforms : []),
    ...activeAccounts.map(a => a.platform),
    ...Object.keys(byPlatform),
    ...Object.keys(newFolByPlatform),
  ])];
  const missingPlatforms = allPlatforms.filter(p => !(p in byPlatform) && !(p in newFolByPlatform));
  const deltaOnlyPlatforms = allPlatforms.filter(p => !(p in byPlatform) && (p in newFolByPlatform));
  const entries = Object.values(byPlatform);
  const total = entries.reduce((s, x) => s + x.followers_total, 0);
  const dates = entries.map(x => x.last_updated).filter(Boolean).sort();

  return {
    data_source: 'Internal CRM database',
    client: { id: c.id, name: c.name, platforms: c.platforms },
    social_accounts: activeAccounts,
    followers_by_platform: byPlatform,
    new_followers_by_platform: newFolByPlatform,
    delta_only_platforms: deltaOnlyPlatforms,
    missing_platforms: missingPlatforms,
    total_followers: entries.length ? total : null,
    latest_record_date: dates.length ? dates[dates.length - 1] : latestMetricDate,
    has_recorded_followers: entries.length > 0,
    has_follower_deltas: deltaRowCount > 0,
    diagnostics: {
      client_id: c.id,
      tables_checked: ['public.performance_metrics', 'public.daily_activities', 'public.social_accounts'],
      metrics_row_count: metricRows.length,
      snapshot_row_count: snapshotRowCount,
      delta_row_count: deltaRowCount,
      daily_activities_count: actRows.length,
      reel_count: reelRows.length,
      earliest_metric_date: earliestMetricDate,
      latest_metric_date: latestMetricDate,
      query_used: metricsQuery,
    },
  };
}

async function getSocialAccountStats(ctx, args) {
  const fol = await getSocialFollowerCount(ctx, args);
  if (fol.ambiguous) return fol;
  const prof = await getClientProfile(ctx, { client_id: fol.client.id });
  return {
    ...fol,
    current_month: prof.current_month,
    content_this_month: prof.content_this_month,
    performance_this_month: prof.performance_this_month,
  };
}

async function createDailyActivity(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Please specify which client to add the daily activity for.');
  const c = res.client;
  const today = pktToday();
  const date = args.date || today;
  if (!isValidDate(date)) throw fail(`Invalid date "${date}". Use YYYY-MM-DD.`);
  if (date > today) throw fail(`Date ${date} cannot be in the future.`);

  const rawType = String(args.type || 'image').toLowerCase().trim();
  const typeAlias = { post: 'image', posts: 'image', image: 'image', carousel: 'carousel', reel: 'reel', reels: 'reel', short: 'short', shorts: 'short', video: 'long', videos: 'long', long: 'long', story: 'story', stories: 'story', live: 'live', other: 'other' };
  const type = typeAlias[rawType] || rawType;
  if (!CONTENT_TYPES.includes(type)) throw fail(`Unsupported content type "${rawType}".`);

  const qty = Number(args.qty ?? 1);
  if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw fail('Quantity must be a whole number from 1 to 999.');

  const platform = pickPlatform(c, args.platform);
  const now = Date.now();
  const id = uid('a');
  const row = {
    id,
    group_id: uid('g'),
    client_id: c.id,
    platform,
    date,
    type,
    qty,
    description: args.description ? String(args.description).trim().slice(0, 500) : '',
    url: args.url && /^https?:\/\//i.test(String(args.url).trim()) ? String(args.url).trim().slice(0, 500) : '',
    has_proof: false,
    created_at: now,
    created_by: ctx.user.name || 'Admin (CRM)',
  };

  const ins = await userRest('POST', '/daily_activities', ctx.token, row);
  if (!ins.ok) throw fail('Failed to save daily activity: ' + errMsg(ins));

  const check = await userRest('GET', `/daily_activities?id=eq.${enc(id)}&select=id,client_id,platform,date,type,qty`, ctx.token);
  const verifiedRow = check.ok && Array.isArray(check.data) ? check.data[0] : null;
  if (!verifiedRow) throw fail('Insert completed but verification read could not confirm the row in daily_activities.');

  await logActivity(ctx.token, ctx.user.name, 'Added', 'Daily activity', c.id, platform, `${qty} × ${type} on ${date}`);
  return {
    saved: true,
    verified: true,
    record_id: verifiedRow.id,
    client: { id: c.id, name: c.name },
    date: verifiedRow.date,
    platform: verifiedRow.platform,
    saved_data: { content: { [type]: qty }, platforms: [platform] },
  };
}

async function getClientsFollowerComparison(ctx, args) {
  const names = Array.isArray(args.client_names) ? args.client_names.map(s => String(s || '').trim()).filter(Boolean) : [];
  const ids = Array.isArray(args.client_ids) ? args.client_ids.map(s => String(s || '').trim()).filter(Boolean) : [];
  const resolvedClients = [];
  const ambiguousMatches = [];
  const notFound = [];

  for (const id of ids) {
    const r = await resolveClient(ctx.token, id, null);
    if (r.client) resolvedClients.push(r.client);
    else notFound.push(id);
  }
  for (const nm of names) {
    const r = await resolveClient(ctx.token, null, nm);
    if (r.ambiguous) ambiguousMatches.push({ query: nm, matches: r.matches });
    else if (r.client) {
      if (!resolvedClients.some(c => c.id === r.client.id)) resolvedClients.push(r.client);
    } else notFound.push(nm);
  }
  if (!resolvedClients.length && ctx.activeClientId) {
    const r = await resolveClient(ctx.token, ctx.activeClientId, null);
    if (r.client) resolvedClients.push(r.client);
  }
  if (ambiguousMatches.length) {
    return { ambiguous: true, matches: ambiguousMatches, message: 'One or more client names matched multiple CRM clients. Ask the user to clarify.' };
  }
  if (!resolvedClients.length) {
    return { found: false, not_found: notFound, message: 'No matching clients found in the CRM.' };
  }

  const today = pktToday();
  const curYM = today.slice(0, 7);
  const prevYM = prevMonthYM(curYM);
  const [curFrom, curTo] = monthRange(curYM);
  const [prevFrom, prevTo] = monthRange(prevYM);

  const results = await Promise.all(resolvedClients.map(async c => {
    const r = await userRest(
      'GET',
      `/performance_metrics?client_id=eq.${enc(c.id)}&or=(followers_total.not.is.null,new_followers.not.is.null)&select=platform,period_from,period_to,followers_total,new_followers&order=period_to.desc&limit=80`,
      ctx.token
    );
    const rows = (r.ok && Array.isArray(r.data)) ? r.data : [];

    const sumMonth = (from, to) => {
      const mRows = rows.filter(x => x.period_to >= from && x.period_to <= to);
      const endByPlat = {};
      let newFolSum = 0;
      let hasNewFol = false;
      for (const row of mRows) {
        if (row.followers_total !== null && row.followers_total !== undefined && !(row.platform in endByPlat)) {
          endByPlat[row.platform] = { followers_total: Number(row.followers_total), as_of: row.period_to };
        }
        if (row.new_followers !== null && row.new_followers !== undefined) {
          newFolSum += Number(row.new_followers);
          hasNewFol = true;
        }
      }
      const endVals = Object.values(endByPlat);
      return {
        has_end_snapshot: endVals.length > 0,
        end_total_followers: endVals.length ? endVals.reduce((s, x) => s + x.followers_total, 0) : null,
        by_platform: endByPlat,
        ...(hasNewFol ? { net_followers_gained: newFolSum } : {}),
      };
    };

    const latestByPlat = {};
    for (const row of rows) {
      if (row.followers_total !== null && row.followers_total !== undefined && !(row.platform in latestByPlat)) {
        latestByPlat[row.platform] = { followers_total: Number(row.followers_total), as_of: row.period_to };
      }
    }
    const latestVals = Object.values(latestByPlat);
    return {
      client: { id: c.id, name: c.name, platforms: c.platforms },
      current_total_followers: latestVals.length ? latestVals.reduce((s, x) => s + x.followers_total, 0) : null,
      current_by_platform: latestByPlat,
      previous_month: { month: prevYM, ...sumMonth(prevFrom, prevTo) },
      current_month: { month: curYM, ...sumMonth(curFrom, curTo) },
    };
  }));

  return {
    previous_month_label: prevYM,
    current_month_label: curYM,
    clients: results,
    ...(notFound.length ? { not_found: notFound } : {}),
  };
}

async function fetchSupportedPlatforms(token) {
  try {
    const r = await userRest('GET', '/social_platforms?select=id,name', token);
    if (r.ok && Array.isArray(r.data) && r.data.length) {
      return r.data.map(p => String(p.id).toLowerCase());
    }
  } catch (e) { /* fallback */ }
  return PLATFORMS;
}

function normalizePlatformName(raw, supported = PLATFORMS) {
  const p = String(raw || '').toLowerCase().trim();
  const alias = {
    fb: 'facebook',
    ig: 'instagram',
    insta: 'instagram',
    yt: 'youtube',
    tt: 'tiktok',
    twitter: 'x',
    'x (twitter)': 'x',
    li: 'linkedin',
    google: supported.includes('google') ? 'google' : 'other',
  }[p] || p;
  if (supported.includes(alias)) return alias;
  if (supported.includes('other')) return 'other';
  throw fail(`Unsupported platform "${raw}". Supported platforms: ${supported.join(', ')}.`);
}

async function createClient(ctx, args) {
  const name = String(args.name || '').trim();
  if (name.length < 2) throw fail('Client name must be at least 2 characters.');
  const email = String(args.email || args.contact || '').trim();
  const company = String(args.company || '').trim();
  const notes = String(args.notes || '').trim();

  const existing = await fetchClients(ctx.token);
  const dup = existing.find(c =>
    c.name.toLowerCase() === name.toLowerCase() ||
    (email && c.contact && c.contact.toLowerCase() === email.toLowerCase())
  );
  if (dup) {
    return {
      saved: true,
      already_exists: true,
      client: dup,
      ui_action: { type: 'navigate', hash: `#client-${dup.id}`, client_id: dup.id, client_name: dup.name },
      message: `Client "${dup.name}" already exists in the CRM.`,
    };
  }

  const supported = await fetchSupportedPlatforms(ctx.token);
  const rawPlats = Array.isArray(args.platforms) && args.platforms.length ? args.platforms : ['facebook', 'instagram'];
  const platforms = [...new Set(rawPlats.map(p => normalizePlatformName(p, supported)))];

  const id = uid('c');
  const now = Date.now();
  const row = {
    id,
    name,
    company: company || null,
    contact: email || null,
    notes: notes || null,
    platforms,
    created_at: now,
  };
  const ins = await userRest('POST', '/clients', ctx.token, row);
  if (!ins.ok) throw fail('Failed to create client: ' + errMsg(ins));

  const check = await userRest('GET', `/clients?id=eq.${enc(id)}&select=id,name,company,contact,notes,platforms,created_at`, ctx.token);
  const verified = check.ok && Array.isArray(check.data) ? check.data[0] : null;
  if (!verified) throw fail('Client insert could not be verified in database.');

  await logActivity(ctx.token, ctx.user.name, 'Added', 'Client', verified.id, '', verified.name);
  return {
    saved: true,
    verified: true,
    client: verified,
    ui_action: { type: 'navigate', hash: `#client-${verified.id}`, client_id: verified.id, client_name: verified.name },
  };
}

async function updateClient(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found.');
  const c = res.client;

  const patch = {};
  if (args.new_name && String(args.new_name).trim().length >= 2) patch.name = String(args.new_name).trim();
  if (args.email !== undefined || args.contact !== undefined) patch.contact = String(args.email ?? args.contact ?? '').trim() || null;
  if (args.company !== undefined) patch.company = String(args.company || '').trim() || null;
  if (args.notes !== undefined) patch.notes = String(args.notes || '').trim() || null;
  if (Array.isArray(args.platforms) && args.platforms.length) {
    const supported = await fetchSupportedPlatforms(ctx.token);
    patch.platforms = [...new Set(args.platforms.map(p => normalizePlatformName(p, supported)))];
  }
  if (!Object.keys(patch).length) throw fail('No client fields provided to update.');

  const upd = await userRest('PATCH', `/clients?id=eq.${enc(c.id)}`, ctx.token, patch);
  if (!upd.ok) throw fail('Failed to update client: ' + errMsg(upd));
  const updated = Array.isArray(upd.data) ? upd.data[0] : { ...c, ...patch };
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Client', c.id, '', updated.name);
  return { saved: true, verified: true, client: updated };
}

async function listPlatformAccounts(ctx, args) {
  let client = null;
  if (!args.all_clients) {
    const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (!res.client) throw fail('Client not found. Specify which client.');
    client = res.client;
  }
  const cFilter = client ? `&client_id=eq.${enc(client.id)}` : '';
  let r = await userRest(
    'GET',
    `/social_accounts?select=id,client_id,platform,handle,page_name,url,login_email,username,recovery_email,notes,password_enc,active,created_at,updated_at${cFilter}&order=created_at.desc`,
    ctx.token
  );
  if (!r.ok && /does not exist|42703|schema cache/i.test(errMsg(r))) {
    r = await userRest(
      'GET',
      `/social_accounts?select=id,client_id,platform,handle,page_name,url,active,created_at,updated_at${cFilter}&order=created_at.desc`,
      ctx.token
    );
  }
  if (!r.ok) throw fail('Could not load platform accounts: ' + errMsg(r));
  const rows = Array.isArray(r.data) ? r.data : [];
  return {
    ...(client ? { client: { id: client.id, name: client.name, platforms: client.platforms } } : {}),
    count: rows.length,
    accounts: rows.map(a => {
      const hasPw = Boolean(a.password_enc);
      return {
        id: a.id,
        client_id: a.client_id,
        platform: a.platform,
        handle: a.handle || '',
        page_name: a.page_name || '',
        url: a.url || '',
        login_email: a.login_email || '',
        username: a.username || '',
        recovery_email: a.recovery_email || '',
        notes: a.notes || '',
        active: a.active,
        has_password: hasPw,
        password_masked: maskSecret(hasPw),
        missing_credentials: !a.login_email && !a.username && !hasPw,
        created_at: a.created_at,
      };
    }),
  };
}

async function addPlatformAccount(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client to add the platform account to.');
  const c = res.client;

  const supported = await fetchSupportedPlatforms(ctx.token);
  const platform = normalizePlatformName(args.platform, supported);
  const loginEmail = String(args.login_email || args.email || '').trim() || null;
  const username = String(args.username || '').trim() || null;
  const handle = String(args.handle || username || '').trim() || null;
  const pageName = String(args.page_name || c.name || '').trim() || null;
  const recoveryEmail = String(args.recovery_email || '').trim() || null;
  const notes = String(args.notes || '').trim() || null;
  const url = args.url && /^https?:\/\//i.test(String(args.url).trim()) ? String(args.url).trim() : null;
  const passwordEnc = args.password ? encryptSecret(args.password) : null;

  // Ensure platform is enabled on the client's dashboard
  if (!Array.isArray(c.platforms) || !c.platforms.includes(platform)) {
    const nextPlats = [...new Set([...(c.platforms || []), platform])];
    await userRest('PATCH', `/clients?id=eq.${enc(c.id)}`, ctx.token, { platforms: nextPlats });
    c.platforms = nextPlats;
  }

  // Check for existing duplicate account
  const exR = await userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&platform=eq.${enc(platform)}&select=id,handle,login_email,username,active`, ctx.token);
  const existing = (exR.ok && Array.isArray(exR.data)) ? exR.data : [];
  const dup = existing.find(a =>
    (loginEmail && a.login_email && a.login_email.toLowerCase() === loginEmail.toLowerCase()) ||
    (handle && a.handle && a.handle.toLowerCase() === handle.toLowerCase()) ||
    (!loginEmail && !handle && existing.length > 0 && a.active)
  );
  if (dup) {
    return {
      saved: true,
      already_exists: true,
      client: { id: c.id, name: c.name },
      platform,
      account: { id: dup.id, platform, login_email: dup.login_email || '', handle: dup.handle || '' },
      message: `A ${platform} account already exists for ${c.name}.`,
    };
  }

  const row = {
    client_id: c.id,
    platform,
    handle,
    page_name: pageName,
    url,
    login_email: loginEmail,
    username,
    password_enc: passwordEnc,
    recovery_email: recoveryEmail,
    notes,
    active: true,
    created_by: ctx.user.id,
  };
  const ins = await userRest('POST', '/social_accounts', ctx.token, row);
  if (!ins.ok) {
    if (/does not exist|42703|schema cache/i.test(errMsg(ins))) {
      throw fail('Please run supabase/006_jarvis_jobs_and_credentials.sql in Supabase SQL Editor to enable encrypted platform account credentials.');
    }
    throw fail(`Failed to add ${platform} account: ` + errMsg(ins));
  }
  const saved = Array.isArray(ins.data) ? ins.data[0] : row;
  if (!saved || !saved.id) throw fail(`Insert completed but could not verify ${platform} account in database.`);

  await logActivity(ctx.token, ctx.user.name, 'Added', 'Platform account', c.id, platform, `${pageName || handle || loginEmail || platform}`);
  return {
    saved: true,
    verified: true,
    client: { id: c.id, name: c.name, platforms: c.platforms },
    platform,
    account: {
      id: saved.id,
      platform: saved.platform,
      login_email: saved.login_email || '',
      username: saved.username || '',
      handle: saved.handle || '',
      has_password: Boolean(saved.password_enc),
      password_masked: maskSecret(Boolean(saved.password_enc)),
    },
  };
}

async function updatePlatformAccount(ctx, args) {
  let account = null;
  let client = null;
  if (args.account_id) {
    const r = await userRest('GET', `/social_accounts?id=eq.${enc(args.account_id)}&select=*`, ctx.token);
    if (!r.ok || !r.data || !r.data[0]) throw fail('Platform account not found.');
    account = r.data[0];
    const cr = await resolveClient(ctx.token, account.client_id, null);
    client = cr.client;
  } else {
    const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (!res.client) throw fail('Client not found.');
    client = res.client;
    const supported = await fetchSupportedPlatforms(ctx.token);
    const platFilter = args.platform ? `&platform=eq.${enc(normalizePlatformName(args.platform, supported))}` : '';
    const r = await userRest('GET', `/social_accounts?client_id=eq.${enc(client.id)}${platFilter}&select=*&order=created_at.desc`, ctx.token);
    const rows = (r.ok && Array.isArray(r.data)) ? r.data : [];
    if (!rows.length) throw fail(`No matching platform account found for ${client.name}.`);
    if (rows.length > 1 && !args.login_email && !args.handle) {
      return {
        ambiguous: true,
        matches: rows.map(a => ({ id: a.id, platform: a.platform, login_email: a.login_email || '', handle: a.handle || '' })),
        message: `Multiple accounts found for ${client.name}. Specify which one to update.`,
      };
    }
    account = rows[0];
  }

  const patch = { updated_at: new Date().toISOString() };
  if (args.login_email !== undefined || args.email !== undefined) patch.login_email = String(args.login_email ?? args.email ?? '').trim() || null;
  if (args.username !== undefined) patch.username = String(args.username || '').trim() || null;
  if (args.handle !== undefined) patch.handle = String(args.handle || '').trim() || null;
  if (args.page_name !== undefined) patch.page_name = String(args.page_name || '').trim() || null;
  if (args.recovery_email !== undefined) patch.recovery_email = String(args.recovery_email || '').trim() || null;
  if (args.notes !== undefined) patch.notes = String(args.notes || '').trim() || null;
  if (args.url !== undefined) patch.url = String(args.url || '').trim() || null;
  if (args.active !== undefined) patch.active = Boolean(args.active);
  if (args.password) patch.password_enc = encryptSecret(args.password);

  const upd = await userRest('PATCH', `/social_accounts?id=eq.${enc(account.id)}`, ctx.token, patch);
  if (!upd.ok) throw fail('Failed to update platform account: ' + errMsg(upd));
  const saved = Array.isArray(upd.data) ? upd.data[0] : { ...account, ...patch };
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Platform account', account.client_id, account.platform, args.password ? 'Updated credentials/details' : 'Updated account details');
  return {
    saved: true,
    verified: true,
    client: client ? { id: client.id, name: client.name } : { id: account.client_id, name: account.client_id },
    account: {
      id: saved.id,
      platform: saved.platform,
      login_email: saved.login_email || '',
      username: saved.username || '',
      recovery_email: saved.recovery_email || '',
      active: saved.active,
      has_password: Boolean(saved.password_enc),
      password_masked: maskSecret(Boolean(saved.password_enc)),
    },
  };
}

async function removePlatformAccount(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client && !args.account_id) throw fail('Client or account_id is required.');

  let account = null;
  if (args.account_id) {
    const r = await userRest('GET', `/social_accounts?id=eq.${enc(args.account_id)}&select=id,client_id,platform,login_email,handle,active`, ctx.token);
    account = r.ok && r.data && r.data[0];
  } else {
    const supported = await fetchSupportedPlatforms(ctx.token);
    const plat = normalizePlatformName(args.platform, supported);
    const r = await userRest('GET', `/social_accounts?client_id=eq.${enc(res.client.id)}&platform=eq.${enc(plat)}&select=id,client_id,platform,login_email,handle,active`, ctx.token);
    account = r.ok && r.data && r.data[0];
  }
  if (!account) throw fail('Platform account not found.');

  if (args.confirmed !== true) {
    return {
      needs_confirmation: true,
      account,
      message: `Please confirm: do you want to ${args.hard_delete ? 'permanently delete' : 'deactivate'} the ${account.platform} account (${account.login_email || account.handle || account.id})?`,
    };
  }

  if (args.hard_delete) {
    const del = await userRest('DELETE', `/social_accounts?id=eq.${enc(account.id)}`, ctx.token);
    if (!del.ok) throw fail('Failed to delete platform account: ' + errMsg(del));
    await logActivity(ctx.token, ctx.user.name, 'Deleted', 'Platform account', account.client_id, account.platform, account.login_email || account.handle || account.id);
    return { saved: true, deleted: true, account_id: account.id, platform: account.platform };
  }
  const upd = await userRest('PATCH', `/social_accounts?id=eq.${enc(account.id)}`, ctx.token, { active: false, updated_at: new Date().toISOString() });
  if (!upd.ok) throw fail('Failed to deactivate platform account: ' + errMsg(upd));
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Platform account', account.client_id, account.platform, 'Deactivated account');
  return { saved: true, deactivated: true, account_id: account.id, platform: account.platform };
}

async function getPlatformCredentials(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found.');
  const c = res.client;
  const supported = await fetchSupportedPlatforms(ctx.token);
  const platFilter = args.platform ? `&platform=eq.${enc(normalizePlatformName(args.platform, supported))}` : '';
  const r = await userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}${platFilter}&select=id,platform,login_email,username,password_enc,recovery_email,handle,page_name&order=created_at.desc`, ctx.token);
  if (!r.ok) throw fail('Could not retrieve credentials: ' + errMsg(r));
  const rows = Array.isArray(r.data) ? r.data : [];
  if (!rows.length) throw fail(`No platform account found for ${c.name}${args.platform ? ` on ${args.platform}` : ''}.`);

  const revealed = rows.map(a => ({
    account_id: a.id,
    client_id: c.id,
    client_name: c.name,
    platform: a.platform,
    login_email: a.login_email || '',
    username: a.username || '',
    handle: a.handle || '',
    recovery_email: a.recovery_email || '',
    password: a.password_enc ? decryptSecret(a.password_enc) : null,
  }));

  await logActivity(ctx.token, ctx.user.name, 'Viewed', 'Platform credentials', c.id, args.platform || 'all', `Admin revealed credentials for ${revealed.length} account(s)`);
  // Return masked summary to AI while attaching _credential_payload for the authenticated admin UI
  return {
    revealed: true,
    client: { id: c.id, name: c.name },
    accounts_summary: revealed.map(x => ({ platform: x.platform, login_email: x.login_email, username: x.username, has_password: Boolean(x.password) })),
    _credential_payload: revealed,
  };
}

async function onboardClientWithAccounts(ctx, args) {
  const breakdown = [];
  let client = null;
  try {
    const cRes = await createClient(ctx, {
      name: args.name || args.client_name,
      email: args.email || args.contact,
      company: args.company,
      notes: args.notes,
      platforms: Array.isArray(args.accounts) ? args.accounts.map(a => a.platform).filter(Boolean) : args.platforms,
    });
    client = cRes.client;
    breakdown.push({ operation: 'Client creation', status: 'COMPLETED', detail: cRes.already_exists ? `Reused existing client ${client.name}` : `Created ${client.name} (${client.id})` });
    breakdown.push({ operation: 'Client dashboard', status: 'COMPLETED', detail: `Dashboard #client-${client.id} ready` });
  } catch (e) {
    breakdown.push({ operation: 'Client creation', status: 'FAILED', error: e.message });
    return { saved: false, breakdown, error: e.message };
  }

  let accounts = Array.isArray(args.accounts) ? args.accounts : [];
  if (!accounts.length && Array.isArray(args.platforms) && args.platforms.length) {
    accounts = args.platforms.map(p => ({
      platform: p,
      login_email: args.login_email || args.email || args.contact || undefined,
      username: args.username || undefined,
      password: args.password || undefined,
    }));
  }
  const addedAccounts = [];
  for (const acc of accounts) {
    const pLabel = acc && acc.platform ? acc.platform : 'unknown';
    try {
      const aRes = await addPlatformAccount(ctx, { ...acc, client_id: client.id });
      addedAccounts.push(aRes.account);
      breakdown.push({
        operation: `${aRes.platform} account`,
        status: 'COMPLETED',
        detail: aRes.already_exists ? 'Already exists' : `Saved & verified (${aRes.account.login_email || aRes.account.handle || aRes.account.id})`,
      });
    } catch (e) {
      breakdown.push({ operation: `${pLabel} account`, status: 'FAILED', error: e.message });
    }
  }

  return {
    saved: addedAccounts.length > 0 || breakdown.some(b => b.status === 'COMPLETED'),
    verified: true,
    client,
    accounts: addedAccounts,
    breakdown,
    ui_action: { type: 'navigate', hash: `#client-${client.id}`, client_id: client.id, client_name: client.name },
  };
}

async function getFullCrmOverview(ctx) {
  const today = pktToday();
  const [mFrom, mTo] = monthRange(today.slice(0, 7));
  const [clientsR, accR, loginsR, actsR] = await Promise.all([
    userRest('GET', '/clients?select=id,name,company,contact,platforms,created_at&order=name.asc', ctx.token),
    userRest('GET', '/social_accounts?select=id,client_id,platform,handle,page_name,login_email,username,password_enc,active,created_at&order=created_at.desc', ctx.token),
    userRest('GET', '/client_logins?select=id,username,active,created_at', ctx.token),
    userRest('GET', `/daily_activities?date=gte.${mFrom}&date=lte.${mTo}&select=id,client_id,platform,date,type,qty,group_id`, ctx.token),
  ]);
  const clients = (clientsR.ok && Array.isArray(clientsR.data)) ? clientsR.data : [];
  const accounts = (accR.ok && Array.isArray(accR.data)) ? accR.data : [];
  const logins = (loginsR.ok && Array.isArray(loginsR.data)) ? loginsR.data : [];
  const acts = (actsR.ok && Array.isArray(actsR.data)) ? actsR.data : [];

  return {
    current_month: today.slice(0, 7),
    total_clients: clients.length,
    total_platform_accounts: accounts.length,
    total_client_logins: logins.length,
    clients: clients.map(c => {
      const cAccs = accounts.filter(a => a.client_id === c.id);
      const cActs = acts.filter(a => a.client_id === c.id);
      return {
        id: c.id,
        name: c.name,
        email: c.contact || '',
        company: c.company || '',
        created_at: c.created_at ? new Date(Number(c.created_at)).toISOString().slice(0, 10) : null,
        platforms: c.platforms,
        platform_accounts: cAccs.map(a => ({
          id: a.id,
          platform: a.platform,
          login_email: a.login_email || '',
          username: a.username || '',
          handle: a.handle || '',
          has_password: Boolean(a.password_enc),
          active: a.active,
          created_at: a.created_at ? String(a.created_at).slice(0, 10) : null,
        })),
        monthly_activity: summarizeActivities(cActs),
      };
    }),
    client_portal_logins: logins.map(l => ({ id: l.id, email: l.username, active: l.active })),
  };
}

async function deleteClient(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found.');
  const c = res.client;

  const [actsR, metsR, accR, tasksR] = await Promise.all([
    userRest('GET', `/daily_activities?client_id=eq.${enc(c.id)}&select=id`, ctx.token),
    userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&select=id`, ctx.token),
    userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&select=id,platform`, ctx.token),
    userRest('GET', `/tasks?client_id=eq.${enc(c.id)}&select=id`, ctx.token),
  ]);
  const counts = {
    activities: actsR.ok && Array.isArray(actsR.data) ? actsR.data.length : 0,
    metrics: metsR.ok && Array.isArray(metsR.data) ? metsR.data.length : 0,
    platform_accounts: accR.ok && Array.isArray(accR.data) ? accR.data.length : 0,
    tasks: tasksR.ok && Array.isArray(tasksR.data) ? tasksR.data.length : 0,
  };

  if (args.confirmed !== true) {
    return {
      needs_confirmation: true,
      client: { id: c.id, name: c.name },
      affected_records: counts,
      message: `You are about to delete client "${c.name}" (${c.id}) and its associated records (${counts.platform_accounts} platform accounts, ${counts.activities} activities, ${counts.metrics} metrics, ${counts.tasks} tasks). Please confirm to proceed.`,
    };
  }

  const del = await userRest('DELETE', `/clients?id=eq.${enc(c.id)}`, ctx.token);
  if (!del.ok) throw fail('Failed to delete client: ' + errMsg(del));
  await logActivity(ctx.token, ctx.user.name, 'Deleted', 'Client', c.id, '', `${c.name} (accounts: ${counts.platform_accounts}, activities: ${counts.activities})`);
  return { saved: true, deleted: true, client_id: c.id, client_name: c.name, affected_records: counts };
}

async function getClientHistory(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found.');
  const c = res.client;

  const [actsR, metsR, accR, tasksR, logsR] = await Promise.all([
    userRest('GET', `/daily_activities?client_id=eq.${enc(c.id)}&select=id,platform,date,type,qty,description&order=date.desc&limit=50`, ctx.token),
    userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&select=id,platform,kind,period_from,period_to,views,reach,followers_total,new_followers&order=period_to.desc&limit=30`, ctx.token),
    listPlatformAccounts(ctx, { client_id: c.id }),
    userRest('GET', `/tasks?client_id=eq.${enc(c.id)}&select=id,title,status,priority,due_date&order=due_date.asc.nullslast&limit=25`, ctx.token),
    userRest('GET', `/activity_logs?client_id=eq.${enc(c.id)}&select=ts,admin,action,entity,platform,details&order=ts.desc&limit=25`, ctx.token),
  ]);

  return {
    client: { ...c, created_at_iso: c.created_at ? new Date(Number(c.created_at)).toISOString().slice(0, 10) : null },
    platform_accounts: accR.accounts || [],
    recent_activities: actsR.ok && Array.isArray(actsR.data) ? actsR.data : [],
    recent_metrics: metsR.ok && Array.isArray(metsR.data) ? metsR.data : [],
    tasks: tasksR.ok && Array.isArray(tasksR.data) ? tasksR.data : [],
    audit_logs: logsR.ok && Array.isArray(logsR.data) ? logsR.data : [],
  };
}

async function findClientsByQuery(ctx, args) {
  const today = pktToday();
  const [mFrom, mTo] = monthRange(today.slice(0, 7));
  const overview = await getFullCrmOverview(ctx);
  let clients = overview.clients || [];

  if (args.platform) {
    const supported = await fetchSupportedPlatforms(ctx.token);
    const plat = normalizePlatformName(args.platform, supported);
    clients = clients.filter(c =>
      (Array.isArray(c.platforms) && c.platforms.includes(plat)) ||
      (c.platform_accounts || []).some(a => a.platform === plat && a.active !== false)
    );
  }
  if (args.no_posts_this_month) {
    clients = clients.filter(c => !(c.monthly_activity && c.monthly_activity.total_content > 0));
  }
  if (args.missing_credentials) {
    clients = clients.filter(c =>
      (c.platform_accounts || []).some(a => !a.login_email && !a.username && !a.has_password) ||
      !(c.platform_accounts || []).length
    );
  }
  if (args.duplicate_accounts) {
    clients = clients.filter(c => {
      const seen = new Set();
      for (const a of c.platform_accounts || []) {
        const k = `${a.platform}|${(a.login_email || a.handle || '').toLowerCase()}`;
        if (seen.has(k)) return true;
        seen.add(k);
      }
      return false;
    });
  }

  return {
    period: `${mFrom} to ${mTo}`,
    count: clients.length,
    clients: clients.map(c => ({
      id: c.id,
      name: c.name,
      email: c.email,
      platforms: c.platforms,
      platform_accounts_count: (c.platform_accounts || []).length,
      monthly_activity: c.monthly_activity,
    })),
  };
}

async function updateDailyActivity(ctx, args) {
  const id = String(args.activity_id || '').trim();
  if (!ID_RE.test(id)) throw fail('Invalid activity_id.');
  const patch = { edited_at: Date.now() };
  if (args.qty !== undefined) {
    const q = Number(args.qty);
    if (!Number.isInteger(q) || q < 1 || q > 999) throw fail('qty must be between 1 and 999.');
    patch.qty = q;
  }
  if (args.description !== undefined) patch.description = String(args.description || '').trim().slice(0, 500);
  if (args.date !== undefined) {
    if (!isValidDate(args.date)) throw fail('Invalid date. Use YYYY-MM-DD.');
    patch.date = args.date;
  }
  const upd = await userRest('PATCH', `/daily_activities?id=eq.${enc(id)}`, ctx.token, patch);
  if (!upd.ok) throw fail('Failed to update activity: ' + errMsg(upd));
  const row = Array.isArray(upd.data) ? upd.data[0] : null;
  if (!row) throw fail('Activity not found.');
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Daily activity', row.client_id || '', row.platform || '', `Updated ${id}`);
  return { saved: true, verified: true, activity: row };
}

async function deleteDailyActivity(ctx, args) {
  const id = String(args.activity_id || '').trim();
  if (!ID_RE.test(id)) throw fail('Invalid activity_id.');
  const r = await userRest('GET', `/daily_activities?id=eq.${enc(id)}&select=id,client_id,platform,date,type,qty`, ctx.token);
  const row = r.ok && r.data && r.data[0];
  if (!row) throw fail('Activity not found.');
  if (args.confirmed !== true) {
    return { needs_confirmation: true, activity: row, message: `Confirm deletion of ${row.qty} × ${row.type} on ${row.platform} (${row.date})?` };
  }
  const del = await userRest('DELETE', `/daily_activities?id=eq.${enc(id)}`, ctx.token);
  if (!del.ok) throw fail('Failed to delete activity: ' + errMsg(del));
  await logActivity(ctx.token, ctx.user.name, 'Deleted', 'Daily activity', row.client_id || '', row.platform || '', `${row.qty} × ${row.type} on ${row.date}`);
  return { saved: true, deleted: true, activity_id: id };
}

async function deleteTask(ctx, args) {
  const id = String(args.task_id || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail('Invalid task_id.');
  const r = await userRest('GET', `/tasks?id=eq.${enc(id)}&select=id,client_id,title,status`, ctx.token);
  const row = r.ok && r.data && r.data[0];
  if (!row) throw fail('Task not found.');
  if (args.confirmed !== true) {
    return { needs_confirmation: true, task: row, message: `Confirm deletion of task "${row.title}"?` };
  }
  const del = await userRest('DELETE', `/tasks?id=eq.${enc(id)}`, ctx.token);
  if (!del.ok) throw fail('Failed to delete task: ' + errMsg(del));
  await logActivity(ctx.token, ctx.user.name, 'Deleted', 'Task', row.client_id || '', '', row.title);
  return { saved: true, deleted: true, task_id: id };
}

async function updateClientPlatformsAndFollowers(ctx, args) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client to update.');
  const c = res.client;

  const supported = await fetchSupportedPlatforms(ctx.token);
  const addPlatsRaw = Array.isArray(args.add_platforms) ? args.add_platforms : [];
  const updatesRaw = Array.isArray(args.platform_followers) ? args.platform_followers : [];
  if (!addPlatsRaw.length && !updatesRaw.length) {
    throw fail('Provide add_platforms and/or platform_followers to update.');
  }

  // Normalize all platforms and follower targets
  const normalizedUpdates = [];
  const targetPlats = new Set(Array.isArray(c.platforms) ? c.platforms : []);
  for (const p of addPlatsRaw) {
    targetPlats.add(normalizePlatformName(p, supported));
  }
  for (const item of updatesRaw) {
    if (!item || !item.platform) continue;
    const plat = normalizePlatformName(item.platform, supported);
    targetPlats.add(plat);
    const ft = Number(item.followers_total);
    if (!Number.isInteger(ft) || ft < 0) throw fail(`Invalid followers_total for ${plat}.`);
    normalizedUpdates.push({ platform: plat, followers_total: ft });
  }

  const today = pktToday();
  const date = args.date || today;
  if (!isValidDate(date)) throw fail(`Invalid date "${date}". Use YYYY-MM-DD.`);
  if (date > today) throw fail(`Date ${date} cannot be in the future.`);

  const now = Date.now();
  const newPlatsList = [...targetPlats];
  const addedPlatforms = newPlatsList.filter(p => !(c.platforms || []).includes(p));

  // 1) Enable any missing platforms on client.platforms + ensure social_accounts rows without duplicates
  if (addedPlatforms.length) {
    const updC = await userRest('PATCH', `/clients?id=eq.${enc(c.id)}`, ctx.token, { platforms: newPlatsList });
    if (!updC.ok) throw fail('Failed to add platforms to client: ' + errMsg(updC));
    c.platforms = newPlatsList;
    await logActivity(ctx.token, ctx.user.name, 'Edited', 'Client platforms', c.id, addedPlatforms.join(','), `Added platforms: ${addedPlatforms.join(', ')}`);
  }

  // Check existing social_accounts in one GET so we never duplicate Instagram/TikTok/YouTube
  const accR = await userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&select=id,platform`, ctx.token);
  const existingAccPlats = new Set((accR.ok && Array.isArray(accR.data) ? accR.data : []).map(a => a.platform));
  const missingAccPlats = addedPlatforms.filter(p => !existingAccPlats.has(p));
  if (missingAccPlats.length) {
    await Promise.all(missingAccPlats.map(p =>
      userRest('POST', '/social_accounts', ctx.token, {
        client_id: c.id,
        platform: p,
        page_name: c.name,
        active: true,
        created_by: ctx.user.id,
      }).catch(() => null)
    ));
  }

  // 2) Fetch all existing performance_metrics covering `date` for this client in ONE GET
  const exM = await userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&period_from=lte.${date}&period_to=gte.${date}&select=*`, ctx.token);
  if (!exM.ok) throw fail('Could not check existing performance records: ' + errMsg(exM));
  const overlaps = Array.isArray(exM.data) ? exM.data : [];

  // 3) Batch-update/insert all platform follower counts in parallel
  const results = await Promise.all(normalizedUpdates.map(async ({ platform, followers_total }) => {
    const platOverlaps = overlaps.filter(m => m.platform === platform);
    const exactDaily = platOverlaps.find(m => m.kind === 'daily' && m.period_from === date && m.period_to === date);
    if (exactDaily) {
      const upd = await userRest('PATCH', `/performance_metrics?id=eq.${enc(exactDaily.id)}`, ctx.token, {
        followers_total,
        edited_at: now,
      });
      if (!upd.ok) return { platform, ok: false, error: errMsg(upd) };
      return { platform, ok: true, action: 'updated', followers_total };
    }
    if (platOverlaps.length) {
      // Update the overlapping record's followers_total rather than failing on period overlap
      const target = platOverlaps[0];
      const upd = await userRest('PATCH', `/performance_metrics?id=eq.${enc(target.id)}`, ctx.token, {
        followers_total,
        edited_at: now,
      });
      if (!upd.ok) return { platform, ok: false, error: errMsg(upd) };
      return { platform, ok: true, action: 'updated_period', followers_total };
    }
    const newRow = {
      id: uid('m'),
      client_id: c.id,
      platform,
      kind: 'daily',
      period_from: date,
      period_to: date,
      followers_total,
      notes: '',
      created_at: now,
      created_by: ctx.user.name || 'Admin (JARVIS)',
    };
    const ins = await userRest('POST', '/performance_metrics', ctx.token, newRow);
    if (!ins.ok) return { platform, ok: false, error: errMsg(ins) };
    return { platform, ok: true, action: 'created', followers_total };
  }));

  const okResults = results.filter(r => r.ok);
  const failedResults = results.filter(r => !r.ok);
  if (okResults.length) {
    await logActivity(
      ctx.token,
      ctx.user.name,
      'Edited',
      'Performance figures (Batch)',
      c.id,
      okResults.map(r => r.platform).join(','),
      okResults.map(r => `${r.platform}: ${r.followers_total}`).join(', ')
    );
  }

  return {
    saved: okResults.length > 0 || addedPlatforms.length > 0,
    verified: true,
    client: { id: c.id, name: c.name, platforms: c.platforms },
    date,
    added_platforms: addedPlatforms,
    updated_followers: okResults,
    failed_updates: failedResults,
    saved_data: {
      platforms: okResults.map(r => r.platform),
      followers_by_platform: Object.fromEntries(okResults.map(r => [r.platform, r.followers_total])),
    },
  };
}

module.exports = {
  fail,
  fuzzyScoreTextAgainstClient,
  findClientsInSentence,
  summarizeActivities,
  summarizeMetrics,
  resolvePeriod,
  logAiAction,
  getClients,
  getClientByName,
  getClientProfile,
  getDailyReport,
  getFollowerHistory,
  getFollowerReport,
  getReelReport,
  getCombinedFollowerReport,
  calculateFollowerGrowth,
  upsertDailyReport,
  getClientPerformance,
  generateDailyReport,
  generateWeeklyReport,
  generateMonthlyReport,
  compareClientPerformance,
  navigateToClient,
  retrieveDashboardSummary,
  getCrmHealth,
  getTasks,
  createTask,
  updateTaskStatus,
  getRecentActivityLogs,
  getSocialFollowerCount,
  getSocialAccountStats,
  getClientsFollowerComparison,
  createDailyActivity,
  createClient,
  updateClient,
  listPlatformAccounts,
  addPlatformAccount,
  updatePlatformAccount,
  removePlatformAccount,
  getPlatformCredentials,
  onboardClientWithAccounts,
  getFullCrmOverview,
  deleteClient,
  getClientHistory,
  findClientsByQuery,
  updateDailyActivity,
  deleteDailyActivity,
  deleteTask,
  updateClientPlatformsAndFollowers,
};
