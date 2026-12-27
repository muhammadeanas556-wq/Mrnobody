// Authoritative CRM Data Service layer for Mr Nobody Media CRM.
// All CRM reads, writes, calculations, and reports go through this service using the
// authenticated user's Supabase JWT (userRest), so Row Level Security (RLS), user
// permissions, and CRM validation are always enforced. Never uses service-role bypass
// and never executes arbitrary SQL.
const crypto = require('crypto');
const { userRest, errMsg, pktToday, isValidDate, addDays } = require('./_supa');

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
  const p = String(period || 'month').toLowerCase();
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
  const words = q.split(/\s+/).filter(w => w.length >= 2 && !['the', 'and', 'for', 'inc', 'ltd', 'pvt', 'llc', 'page', 'account', 'aur', 'dono', 'ke', 'ka', 'ki', 'hain', 'hai', 'thay', 'tha', 'month', 'followers'].includes(w));
  if (words.length) {
    const scored = all.map(c => {
      const hay = (c.name + ' ' + (c.company || '')).toLowerCase();
      let score = 0;
      for (const w of words) {
        if (hay.includes(w)) score += 2;
        else if (w.length >= 5 && hay.includes(w.slice(0, 5))) score += 1;
      }
      return { c, score };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);
    if (scored.length === 1) return { client: scored[0].c, ambiguous: false, matches: [scored[0].c] };
    if (scored.length > 1 && scored[0].score > scored[1].score) {
      return { client: scored[0].c, ambiguous: false, matches: [scored[0].c] };
    }
    if (scored.length > 1) {
      return { client: null, ambiguous: true, matches: scored.map(x => ({ id: x.c.id, name: x.c.name, company: x.c.company || '', platforms: x.c.platforms })) };
    }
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
  const limit = Math.min(50, Math.max(1, Number(args.limit) || 15));
  const r = await userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}${platFilter}&or=(followers_total.not.is.null,new_followers.not.is.null)&select=id,platform,period_from,period_to,followers_total,new_followers&order=period_to.desc&limit=${limit}`, ctx.token);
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

async function buildDynamicReportData(token, { clientId, clientName, from, to, label, periodType }) {
  let client = null;
  if (clientId || clientName) {
    const res = await resolveClient(token, clientId, clientName);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (!res.client) throw fail('Client not found.');
    client = res.client;
  }
  const cFilter = client ? `&client_id=eq.${enc(client.id)}` : '';
  const [clients, actsR, metsR] = await Promise.all([
    client ? Promise.resolve([client]) : fetchClients(token),
    userRest('GET', `/daily_activities?date=gte.${from}&date=lte.${to}${cFilter}&select=id,client_id,platform,date,type,qty,group_id`, token),
    userRest('GET', `/performance_metrics?period_from=gte.${from}&period_to=lte.${to}${cFilter}&select=*`, token),
  ]);
  if (!actsR.ok) throw fail('Could not load activities: ' + errMsg(actsR));
  if (!metsR.ok) throw fail('Could not load metrics: ' + errMsg(metsR));
  const acts = actsR.data || [];
  const mets = metsR.data || [];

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

  // Beginning & ending follower counts within the period (when snapshots exist)
  const folSnapshots = mets
    .filter(m => m.followers_total !== null && m.followers_total !== undefined && m.followers_total !== '')
    .map(m => ({ date: m.period_to, platform: m.platform, total: Number(m.followers_total) }))
    .filter(x => Number.isFinite(x.total))
    .sort((a, b) => a.date.localeCompare(b.date));
  let followerSummary = null;
  if (folSnapshots.length >= 2) {
    const firstDate = folSnapshots[0].date;
    const lastDate = folSnapshots[folSnapshots.length - 1].date;
    if (firstDate !== lastDate) {
      const beg = folSnapshots[0].total;
      const end = folSnapshots[folSnapshots.length - 1].total;
      followerSummary = {
        beginning_followers: beg,
        beginning_date: firstDate,
        ending_followers: end,
        ending_date: lastDate,
        net_change: end - beg,
      };
    }
  }

  const report = {
    report_type: periodType,
    period_label: label,
    from,
    to,
    scope: client ? 'client' : 'all_clients',
    ...(client ? { client: { id: client.id, name: client.name, platforms: client.platforms } } : { total_clients: clients.length }),
    recorded_content: content,
    recorded_metrics: metrics,
    ...(followerSummary ? { follower_summary: followerSummary } : {}),
    ...(highestViewsDay ? { highest_views_day: highestViewsDay } : {}),
    ...(dailyBreakdown.length ? { daily_breakdown: dailyBreakdown.slice(-31) } : {}),
    has_data: Object.keys(content).length > 0 || Object.keys(metrics).length > 0,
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
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: args.period || 'custom',
  });
  return { ...data, ui_report: { period: 'custom', from: r.from, to: r.to, date: r.to, client_id: data.client ? data.client.id : '' } };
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
  const [folR, accR] = await Promise.all([
    userRest('GET', `/performance_metrics?client_id=eq.${enc(c.id)}&followers_total=not.is.null&select=platform,period_to,followers_total,new_followers&order=period_to.desc&limit=30`, ctx.token),
    userRest('GET', `/social_accounts?client_id=eq.${enc(c.id)}&select=platform,handle,page_name,url,active`, ctx.token),
  ]);
  if (!folR.ok) throw fail('Could not read follower metrics: ' + errMsg(folR));
  const byPlatform = {};
  for (const row of (Array.isArray(folR.data) ? folR.data : [])) {
    if (!(row.platform in byPlatform)) {
      byPlatform[row.platform] = { followers_total: Number(row.followers_total), last_updated: row.period_to };
    }
  }
  const total = Object.values(byPlatform).reduce((s, x) => s + x.followers_total, 0);
  return {
    client: { id: c.id, name: c.name, platforms: c.platforms },
    social_accounts: accR.ok && Array.isArray(accR.data) ? accR.data : [],
    followers_by_platform: byPlatform,
    total_followers: Object.keys(byPlatform).length ? total : null,
    has_recorded_followers: Object.keys(byPlatform).length > 0,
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

module.exports = {
  fail,
  summarizeActivities,
  summarizeMetrics,
  resolvePeriod,
  logAiAction,
  getClients,
  getClientByName,
  getClientProfile,
  getDailyReport,
  getFollowerHistory,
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
};
