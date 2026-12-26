// Allowlisted, RLS-enforced CRM tools for the Gemini AI Assistant.
// Every database read/write uses the authenticated admin's Supabase JWT (userRest),
// so Row Level Security is always enforced and arbitrary SQL is impossible.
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
  // default: monthly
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

// Dynamic metric aggregation: ONLY includes metrics that actually have recorded values (never fabricates or zeroes missing metrics).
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
  // Token-overlap scoring fallback (e.g. "Mentors Global Institution" -> "Mentors Global Institute")
  const words = q.split(/\s+/).filter(w => w.length >= 2 && !['the', 'and', 'for', 'inc', 'ltd', 'pvt', 'llc', 'page', 'account'].includes(w));
  if (words.length) {
    const scored = all.map(c => {
      const hay = (c.name + ' ' + (c.company || '')).toLowerCase();
      let score = 0;
      for (const w of words) {
        if (hay.includes(w)) score += 2;
        else if (w.length >= 5 && hay.includes(w.slice(0, 5))) score += 1; // handles Institution vs Institute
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
  // Prefer instagram if enabled, else first platform
  return avail.includes('instagram') ? 'instagram' : avail[0];
}

async function logActivity(token, adminName, action, entity, clientId, platform, details) {
  try {
    await userRest('POST', '/activity_logs', token, {
      id: uid('l'),
      ts: Date.now(),
      admin: adminName || 'Admin (AI)',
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
      user_id: userId || null,
      action: String(action).slice(0, 80),
      client_id: clientId && ID_RE.test(clientId) ? clientId : null,
      status,
      input_json: input || null,
      output_json: output || null,
      error_text: errorText ? String(errorText).slice(0, 500) : null,
    });
  } catch (e) { /* table may not be migrated yet — non-fatal */ }
}

// =====================================================================
// TOOL IMPLEMENTATIONS
// =====================================================================

async function get_clients(args, ctx) {
  const clients = await fetchClients(ctx.token);
  return {
    count: clients.length,
    clients: clients.map(c => ({ id: c.id, name: c.name, company: c.company || '', platforms: c.platforms })),
  };
}

async function get_client_by_name(args, ctx) {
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

async function get_client_profile(args, ctx) {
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

async function get_daily_report(args, ctx) {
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

async function get_follower_history(args, ctx) {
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

async function calculate_follower_growth(args, ctx) {
  const res = await resolveClient(ctx.token, args.client_id || ctx.activeClientId, args.client_name);
  if (res.ambiguous) return { ambiguous: true, matches: res.matches };
  if (!res.client) throw fail('Client not found. Specify which client.');
  const c = res.client;
  const newTotal = Number(args.new_total_followers);
  if (!Number.isInteger(newTotal) || newTotal < 0) {
    throw fail('new_total_followers must be a non-negative whole number.');
  }

  let prevTotal = null;
  let prevSource = 'provided';
  if (args.previous_followers !== null && args.previous_followers !== undefined && args.previous_followers !== '') {
    const p = Number(args.previous_followers);
    if (!Number.isInteger(p) || p < 0) throw fail('previous_followers must be a non-negative whole number.');
    prevTotal = p;
  } else {
    const hist = await get_follower_history({ client_id: c.id, platform: args.platform, limit: 10 }, ctx);
    if (hist.latest_total_followers !== null) {
      prevTotal = hist.latest_total_followers;
      prevSource = `database (${hist.latest_snapshot_date})`;
    }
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

async function upsertDailyReport(args, ctx, mode) {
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

  // Collect content items (only what the user provided)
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

  // Collect performance metrics (ONLY what the user provided — never fabricate or insert zeroes)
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

  // If followers_total was provided AND previous_followers was provided (or auto-calc requested) without new_followers:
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

  // 1) Save content activities if provided
  if (contentItems.length) {
    // Idempotency guard: avoid duplicate identical activity within 60 seconds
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
          created_by: ctx.user.name || 'Admin (AI)',
        });
      }
    }
    if (rows.length) {
      const ins = await userRest('POST', '/daily_activities', ctx.token, rows);
      if (!ins.ok) throw fail('Failed to save daily activity: ' + errMsg(ins));
      savedActivities.push(...rows);
      for (const r of rows) {
        await logActivity(ctx.token, ctx.user.name, 'Added', 'Daily activity (AI)', c.id, r.platform, `${r.qty} × ${r.type} on ${date}`);
      }
    }
  }

  // 2) Save or merge daily performance metrics if provided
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
      await logActivity(ctx.token, ctx.user.name, 'Edited', 'Performance figures (AI)', c.id, primaryPlatform, `${date}: ${Object.keys(metricPatch).join(', ')}`);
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
        created_by: ctx.user.name || 'Admin (AI)',
      };
      const insM = await userRest('POST', '/performance_metrics', ctx.token, newRow);
      if (!insM.ok) {
        if (metricPatch.new_followers < 0 && /check|constraint/i.test(errMsg(insM))) {
          throw fail('Database rejected negative new_followers. Run supabase/005_ai_assistant_and_follower_deltas.sql in Supabase SQL Editor first.');
        }
        throw fail('Failed to save performance metrics: ' + errMsg(insM));
      }
      savedMetric = Array.isArray(insM.data) ? insM.data[0] : newRow;
      await logActivity(ctx.token, ctx.user.name, 'Added', 'Performance figures (AI)', c.id, primaryPlatform, `${date}: ${Object.keys(metricPatch).join(', ')}`);
    }
  }

  // Return ONLY the fields actually saved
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

async function create_daily_report(args, ctx) {
  return upsertDailyReport(args, ctx, 'create');
}

async function update_daily_report(args, ctx) {
  return upsertDailyReport(args, ctx, 'update');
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

  const report = {
    report_type: periodType,
    period_label: label,
    from,
    to,
    scope: client ? 'client' : 'all_clients',
    ...(client ? { client: { id: client.id, name: client.name, platforms: client.platforms } } : { total_clients: clients.length }),
    recorded_content: content,
    recorded_metrics: metrics,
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

async function get_client_performance(args, ctx) {
  const r = resolvePeriod(args.period || 'month', args.date, args.month, args.from, args.to);
  return buildDynamicReportData(ctx.token, {
    clientId: args.client_id || (!args.client_name && !args.all_clients ? ctx.activeClientId : null),
    clientName: args.client_name,
    from: r.from,
    to: r.to,
    label: r.label,
    periodType: args.period || 'custom',
  });
}

async function generate_daily_report(args, ctx) {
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

async function generate_weekly_report(args, ctx) {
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

async function generate_monthly_report(args, ctx) {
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

async function compare_client_performance(args, ctx) {
  const today = pktToday();
  const curYM = (args.month && /^\d{4}-\d{2}$/.test(args.month)) ? args.month : today.slice(0, 7);
  const prevYM = prevMonthYM(curYM);
  const [cFrom, cTo] = monthRange(curYM);
  const [pFrom, pTo] = monthRange(prevYM);

  const clientId = args.all_clients ? null : (args.client_id || (!args.client_name ? ctx.activeClientId : null));
  const [cur, prev] = await Promise.all([
    buildDynamicReportData(ctx.token, { clientId, clientName: args.all_clients ? null : args.client_name, from: cFrom, to: cTo, label: curYM, periodType: 'monthly' }),
    buildDynamicReportData(ctx.token, { clientId, clientName: args.all_clients ? null : args.client_name, from: pFrom, to: pTo, label: prevYM, periodType: 'monthly' }),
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
    current_period: { label: curYM, content: cur.recorded_content, metrics: cur.recorded_metrics },
    previous_period: { label: prevYM, content: prev.recorded_content, metrics: prev.recorded_metrics },
    changes,
  };
}

async function navigate_to_client(args, ctx) {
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

async function retrieve_dashboard_summary(args, ctx) {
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

async function get_crm_health(args, ctx) {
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

async function get_tasks(args, ctx) {
  const status = String(args.status || 'pending').toLowerCase();
  let filter = '';
  if (status === 'pending') filter += '&status=in.(open,in_progress)';
  else if (['open', 'in_progress', 'done', 'cancelled'].includes(status)) filter += `&status=eq.${status}`;
  let client = null;
  if (args.client_id || args.client_name) {
    const res = await resolveClient(ctx.token, args.client_id, args.client_name);
    if (res.ambiguous) return { ambiguous: true, matches: res.matches };
    if (res.client) { client = res.client; filter += `&client_id=eq.${enc(client.id)}`; }
  }
  const r = await userRest('GET', `/tasks?select=id,client_id,platform,title,details,due_date,status,priority,created_at${filter}&order=due_date.asc.nullslast&limit=30`, ctx.token);
  if (!r.ok) throw fail('Could not read tasks: ' + errMsg(r));
  const rows = Array.isArray(r.data) ? r.data : [];
  return {
    count: rows.length,
    status_filter: status,
    ...(client ? { client: { id: client.id, name: client.name } } : {}),
    tasks: rows.map(t => ({
      id: t.id,
      client_id: t.client_id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      due_date: t.due_date || null,
    })),
  };
}

async function create_task(args, ctx) {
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
  await logActivity(ctx.token, ctx.user.name, 'Added', 'Task (JARVIS)', client ? client.id : '', row.platform || '', title);
  return { saved: true, task: saved, ...(client ? { client: { id: client.id, name: client.name } } : {}) };
}

async function update_task_status(args, ctx) {
  const id = String(args.task_id || '').trim();
  const status = String(args.status || '').toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail('Invalid task_id.');
  if (!['open', 'in_progress', 'done', 'cancelled'].includes(status)) throw fail('Status must be open, in_progress, done, or cancelled.');
  const upd = await userRest('PATCH', `/tasks?id=eq.${enc(id)}`, ctx.token, { status });
  if (!upd.ok) throw fail('Failed to update task: ' + errMsg(upd));
  const row = Array.isArray(upd.data) ? upd.data[0] : null;
  if (!row) throw fail('Task not found.');
  await logActivity(ctx.token, ctx.user.name, 'Edited', 'Task (JARVIS)', row.client_id || '', '', `${row.title} -> ${status}`);
  return { saved: true, task: { id: row.id, title: row.title, status: row.status } };
}

async function get_recent_activity_logs(args, ctx) {
  const limit = Math.min(25, Math.max(1, Number(args.limit) || 10));
  const r = await userRest('GET', `/activity_logs?select=id,ts,admin,action,entity,client_id,platform,details&order=ts.desc&limit=${limit}`, ctx.token);
  if (!r.ok) throw fail('Could not load activity logs: ' + errMsg(r));
  return { count: (r.data || []).length, logs: r.data || [] };
}

async function get_social_follower_count(args, ctx) {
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

async function get_social_account_stats(args, ctx) {
  const fol = await get_social_follower_count(args, ctx);
  if (fol.ambiguous) return fol;
  const prof = await get_client_profile({ client_id: fol.client.id }, ctx);
  return {
    ...fol,
    current_month: prof.current_month,
    content_this_month: prof.content_this_month,
    performance_this_month: prof.performance_this_month,
  };
}

async function create_daily_activity(args, ctx) {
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
    created_by: ctx.user.name || 'Admin (JARVIS)',
  };

  const ins = await userRest('POST', '/daily_activities', ctx.token, row);
  if (!ins.ok) throw fail('Failed to save daily activity: ' + errMsg(ins));

  // Explicit database verification read: confirm the saved record actually exists in Supabase
  const check = await userRest('GET', `/daily_activities?id=eq.${enc(id)}&select=id,client_id,platform,date,type,qty`, ctx.token);
  const verifiedRow = check.ok && Array.isArray(check.data) ? check.data[0] : null;
  if (!verifiedRow) throw fail('Insert completed but verification read could not confirm the row in daily_activities.');

  await logActivity(ctx.token, ctx.user.name, 'Added', 'Daily activity (JARVIS)', c.id, platform, `${qty} × ${type} on ${date}`);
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

async function get_daily_activities(args, ctx) {
  return get_daily_report(args, ctx);
}

async function search_customers(args, ctx) {
  return get_client_by_name({ name: args.query || args.name || '' }, ctx);
}

const TOOL_HANDLERS = {
  get_clients,
  get_client_by_name,
  search_customers,
  get_client_profile,
  get_social_follower_count,
  get_social_account_stats,
  create_daily_activity,
  get_daily_activities,
  get_daily_report,
  get_follower_history,
  create_daily_report,
  update_daily_report,
  calculate_follower_growth,
  get_client_performance,
  generate_daily_report,
  generate_weekly_report,
  generate_monthly_report,
  compare_client_performance,
  navigate_to_client,
  retrieve_dashboard_summary,
  get_crm_health,
  get_tasks,
  create_task,
  update_task_status,
  get_recent_activity_logs,
};

const TOOL_DECLARATIONS = [
  {
    name: 'get_clients',
    description: 'List all clients in the CRM with their IDs, names, companies, and enabled social media platforms.',
  },
  {
    name: 'get_client_by_name',
    description: 'Search for a client by name or company name. Returns exact match or ambiguous matches list.',
    parameters: {
      type: 'OBJECT',
      properties: { name: { type: 'STRING', description: 'Client name or partial name to search for.' } },
      required: ['name'],
    },
  },
  {
    name: 'get_client_profile',
    description: 'Get a client profile, platforms, current month content/metrics summary, and latest follower snapshots.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING', description: 'Client ID if known.' },
        client_name: { type: 'STRING', description: 'Client name if client_id is not known.' },
      },
    },
  },
  {
    name: 'get_daily_report',
    description: 'Retrieve saved daily activities and performance metrics for a specific date (defaults to today in Pakistan Standard Time).',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        date: { type: 'STRING', description: 'YYYY-MM-DD date. Defaults to today (PKT).' },
      },
    },
  },
  {
    name: 'get_follower_history',
    description: 'Retrieve historical follower total snapshots and follower gains/losses for a client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING', description: 'Optional platform: facebook, instagram, tiktok, youtube, linkedin, x, other.' },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'calculate_follower_growth',
    description: 'Calculate follower growth or decrease from previous total followers to new total followers. Uses previous_followers if given or fetches the latest database snapshot.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        new_total_followers: { type: 'INTEGER', description: 'The new current total follower count.' },
        previous_followers: { type: 'INTEGER', description: 'Optional previous total follower count if stated by the user.' },
        platform: { type: 'STRING' },
      },
      required: ['new_total_followers'],
    },
  },
  {
    name: 'create_daily_report',
    description: 'Save a new daily report entry for a client (content published like reels/posts/stories/videos and/or performance metrics like views, reach, new_followers, followers_total). Only pass fields explicitly provided by the user; never invent or pass zeroes for unmentioned metrics.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        date: { type: 'STRING', description: 'YYYY-MM-DD date. Defaults to today (PKT).' },
        platform: { type: 'STRING', description: 'Optional platform name.' },
        platforms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Optional list of platforms for multi-platform content.' },
        reels: { type: 'INTEGER', description: 'Number of reels published.' },
        posts: { type: 'INTEGER', description: 'Number of image posts published.' },
        carousels: { type: 'INTEGER', description: 'Number of carousel posts published.' },
        stories: { type: 'INTEGER', description: 'Number of stories published.' },
        shorts: { type: 'INTEGER', description: 'Number of short videos / YouTube Shorts published.' },
        videos: { type: 'INTEGER', description: 'Number of long videos published.' },
        lives: { type: 'INTEGER', description: 'Number of live streams.' },
        views: { type: 'INTEGER', description: 'Views count if recorded.' },
        reach: { type: 'INTEGER', description: 'Reach count if recorded.' },
        new_followers: { type: 'INTEGER', description: 'Net new followers gained (or negative if decreased).' },
        followers_total: { type: 'INTEGER', description: 'Current total follower count snapshot.' },
        previous_followers: { type: 'INTEGER', description: 'Optional previous follower count to auto-calculate new_followers.' },
        likes: { type: 'INTEGER' },
        comments: { type: 'INTEGER' },
        shares: { type: 'INTEGER' },
        engagement_rate: { type: 'NUMBER' },
        description: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
    },
  },
  {
    name: 'update_daily_report',
    description: 'Update an existing daily report for a client on a date, merging only the newly provided metrics or adding content without overwriting other fields.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        date: { type: 'STRING' },
        platform: { type: 'STRING' },
        reels: { type: 'INTEGER' },
        posts: { type: 'INTEGER' },
        carousels: { type: 'INTEGER' },
        stories: { type: 'INTEGER' },
        shorts: { type: 'INTEGER' },
        videos: { type: 'INTEGER' },
        views: { type: 'INTEGER' },
        reach: { type: 'INTEGER' },
        new_followers: { type: 'INTEGER' },
        followers_total: { type: 'INTEGER' },
        previous_followers: { type: 'INTEGER' },
        likes: { type: 'INTEGER' },
        comments: { type: 'INTEGER' },
        shares: { type: 'INTEGER' },
        engagement_rate: { type: 'NUMBER' },
        description: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
    },
  },
  {
    name: 'get_client_performance',
    description: 'Get recorded content and performance metrics for a client or all clients over a period (today, week, last_7_days, month, last_month, year, or custom from/to).',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        period: { type: 'STRING', description: 'today, yesterday, week, last_7_days, last_week, month, last_month, year, or custom.' },
        date: { type: 'STRING' },
        month: { type: 'STRING', description: 'YYYY-MM' },
        from: { type: 'STRING', description: 'YYYY-MM-DD' },
        to: { type: 'STRING', description: 'YYYY-MM-DD' },
      },
    },
  },
  {
    name: 'generate_daily_report',
    description: 'Generate a dynamic daily report showing ONLY recorded metrics for a client or all clients.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        date: { type: 'STRING', description: 'YYYY-MM-DD, defaults to today (PKT).' },
      },
    },
  },
  {
    name: 'generate_weekly_report',
    description: 'Generate a dynamic weekly or last-7-days report showing ONLY recorded metrics for a client or all clients.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        date: { type: 'STRING' },
        last_7_days: { type: 'BOOLEAN', description: 'Set true for rolling last 7 days.' },
      },
    },
  },
  {
    name: 'generate_monthly_report',
    description: 'Generate a dynamic monthly report showing ONLY recorded metrics for a client or all clients.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        month: { type: 'STRING', description: 'YYYY-MM, defaults to current month.' },
      },
    },
  },
  {
    name: 'compare_client_performance',
    description: 'Compare this month performance with last month for a client or all clients using real database records only.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        month: { type: 'STRING', description: 'Target month YYYY-MM (compared against previous month).' },
      },
    },
  },
  {
    name: 'navigate_to_client',
    description: 'Open a specific client profile (and optionally a platform page) in the CRM user interface.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
      },
    },
  },
  {
    name: 'retrieve_dashboard_summary',
    description: 'Retrieve overall agency dashboard summary across all clients, including top client by views or follower growth.',
    parameters: {
      type: 'OBJECT',
      properties: {
        period: { type: 'STRING', description: 'today, week, last_7_days, month, last_month, year.' },
        month: { type: 'STRING' },
      },
    },
  },
  {
    name: 'get_crm_health',
    description: 'Run live health checks on Supabase database, latency, today activity counts, pending tasks, active client logins, and recent failed AI operations.',
  },
  {
    name: 'get_tasks',
    description: 'List CRM tasks and reminders from public.tasks filtered by status (pending, open, in_progress, done, cancelled) or client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        status: { type: 'STRING', description: 'pending, open, in_progress, done, cancelled, or all.' },
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
      },
    },
  },
  {
    name: 'create_task',
    description: 'Create a new CRM task or reminder for a client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING', description: 'Short task title.' },
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        due_date: { type: 'STRING', description: 'Optional YYYY-MM-DD due date.' },
        priority: { type: 'STRING', description: 'low, normal, or high.' },
        details: { type: 'STRING' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_task_status',
    description: 'Update the status of an existing CRM task (open, in_progress, done, cancelled).',
    parameters: {
      type: 'OBJECT',
      properties: {
        task_id: { type: 'STRING', description: 'UUID of the task.' },
        status: { type: 'STRING', description: 'open, in_progress, done, or cancelled.' },
      },
      required: ['task_id', 'status'],
    },
  },
  {
    name: 'get_recent_activity_logs',
    description: 'Retrieve recent CRM audit log entries to see what happened recently.',
    parameters: {
      type: 'OBJECT',
      properties: {
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'get_social_follower_count',
    description: 'Retrieve recorded follower counts per platform and last-updated dates for a client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
      },
    },
  },
  {
    name: 'get_social_account_stats',
    description: 'Retrieve social accounts, follower snapshots, and current month stats for a client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
      },
    },
  },
  {
    name: 'create_daily_activity',
    description: 'Create and verify a daily activity record (post, reel, story, video, etc.) for a client in Supabase.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        type: { type: 'STRING', description: 'image (post), carousel, reel, short, long (video), story, live, other.' },
        qty: { type: 'INTEGER' },
        platform: { type: 'STRING' },
        date: { type: 'STRING', description: 'YYYY-MM-DD (defaults to today PKT).' },
        description: { type: 'STRING' },
      },
      required: ['type'],
    },
  },
];

async function executeTool(name, args, ctx) {
  const fn = TOOL_HANDLERS[name];
  if (!fn) {
    await logAiAction(ctx.token, ctx.user.id, name, ctx.activeClientId, 'blocked', args, null, 'Tool not in allowlist');
    throw fail(`Unauthorized or unknown tool: ${name}`);
  }
  const safeArgs = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
  try {
    const result = await fn(safeArgs, ctx);
    const cid = (result && result.client && result.client.id) || safeArgs.client_id || ctx.activeClientId || null;
    await logAiAction(ctx.token, ctx.user.id, name, cid, 'ok', safeArgs, result, null);
    return result;
  } catch (e) {
    const msg = e && e.expected ? e.message : 'Database operation failed.';
    await logAiAction(ctx.token, ctx.user.id, name, safeArgs.client_id || ctx.activeClientId || null, 'error', safeArgs, null, msg);
    throw e;
  }
}

module.exports = {
  TOOL_DECLARATIONS,
  TOOL_HANDLERS,
  executeTool,
  summarizeActivities,
  summarizeMetrics,
  resolvePeriod,
};
