// Authenticated CRM Application Backend API (/api/crm).
// Exposes the CRM Data Services (api/_crm_service.js) over HTTP using the logged-in
// user's Supabase JWT (RLS-enforced). Used by both the CRM frontend and JARVIS.
const { send, readBody, verifyAdmin, checkRateLimit, clientIp, safeError } = require('./_supa');
const crm = require('./_crm_service');

const ACTIONS = {
  get_clients: ctx => crm.getClients(ctx),
  get_client_by_name: (ctx, args) => crm.getClientByName(ctx, args),
  get_client_profile: (ctx, args) => crm.getClientProfile(ctx, args),
  get_daily_report: (ctx, args) => crm.getDailyReport(ctx, args),
  get_follower_history: (ctx, args) => crm.getFollowerHistory(ctx, args),
  get_follower_report: (ctx, args) => crm.getFollowerReport(ctx, args),
  get_reel_report: (ctx, args) => crm.getReelReport(ctx, args),
  get_combined_follower_report: (ctx, args) => crm.getCombinedFollowerReport(ctx, args),
  calculate_follower_growth: (ctx, args) => crm.calculateFollowerGrowth(ctx, args),
  create_daily_report: (ctx, args) => crm.upsertDailyReport(ctx, args, 'create'),
  update_daily_report: (ctx, args) => crm.upsertDailyReport(ctx, args, 'update'),
  create_daily_activity: (ctx, args) => crm.createDailyActivity(ctx, args),
  get_client_performance: (ctx, args) => crm.getClientPerformance(ctx, args),
  generate_daily_report: (ctx, args) => crm.generateDailyReport(ctx, args),
  generate_weekly_report: (ctx, args) => crm.generateWeeklyReport(ctx, args),
  generate_monthly_report: (ctx, args) => crm.generateMonthlyReport(ctx, args),
  compare_client_performance: (ctx, args) => crm.compareClientPerformance(ctx, args),
  retrieve_dashboard_summary: (ctx, args) => crm.retrieveDashboardSummary(ctx, args),
  get_crm_health: ctx => crm.getCrmHealth(ctx),
  get_tasks: (ctx, args) => crm.getTasks(ctx, args),
  create_task: (ctx, args) => crm.createTask(ctx, args),
  update_task_status: (ctx, args) => crm.updateTaskStatus(ctx, args),
  get_recent_activity_logs: (ctx, args) => crm.getRecentActivityLogs(ctx, args),
  get_social_follower_count: (ctx, args) => crm.getSocialFollowerCount(ctx, args),
  get_social_account_stats: (ctx, args) => crm.getSocialAccountStats(ctx, args),
  get_clients_follower_comparison: (ctx, args) => crm.getClientsFollowerComparison(ctx, args),
  create_client: (ctx, args) => crm.createClient(ctx, args),
  update_client: (ctx, args) => crm.updateClient(ctx, args),
  list_platform_accounts: (ctx, args) => crm.listPlatformAccounts(ctx, args),
  add_platform_account: (ctx, args) => crm.addPlatformAccount(ctx, args),
  update_platform_account: (ctx, args) => crm.updatePlatformAccount(ctx, args),
  remove_platform_account: (ctx, args) => crm.removePlatformAccount(ctx, args),
  get_platform_credentials: (ctx, args) => crm.getPlatformCredentials(ctx, args),
  onboard_client_with_accounts: (ctx, args) => crm.onboardClientWithAccounts(ctx, args),
  get_full_crm_overview: ctx => crm.getFullCrmOverview(ctx),
  delete_client: (ctx, args) => crm.deleteClient(ctx, args),
  get_client_history: (ctx, args) => crm.getClientHistory(ctx, args),
  find_clients_by_query: (ctx, args) => crm.findClientsByQuery(ctx, args),
  update_daily_activity: (ctx, args) => crm.updateDailyActivity(ctx, args),
  delete_daily_activity: (ctx, args) => crm.deleteDailyActivity(ctx, args),
  delete_task: (ctx, args) => crm.deleteTask(ctx, args),
  update_client_platforms_and_followers: (ctx, args) => crm.updateClientPlatformsAndFollowers(ctx, args),
};

module.exports = async (req, res) => {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' }, { Allow: 'POST' });

    const rl = checkRateLimit('crm:' + clientIp(req), 90, 60000);
    if (!rl.ok) return send(res, 429, { error: 'Too many CRM requests.' }, { 'Retry-After': String(rl.retryAfterSec) });

    const authRes = await verifyAdmin(req);
    if (!authRes.ok) return send(res, authRes.status, { error: authRes.error });

    const body = await readBody(req, 128 * 1024);
    const action = String(body.action || '').trim();
    const fn = ACTIONS[action];
    if (!fn) return send(res, 400, { error: `Unknown CRM action: ${action}` });

    const args = (body.args && typeof body.args === 'object' && !Array.isArray(body.args)) ? body.args : {};
    const ctx = {
      user: authRes.user,
      token: authRes.token,
      activeClientId: typeof body.activeClientId === 'string' ? body.activeClientId.trim() : '',
    };

    const result = await fn(ctx, args);
    send(res, 200, { ok: true, action, data: result });
  } catch (e) {
    console.error('[api/crm]', e && e.message);
    if (!res.writableEnded) {
      send(res, e && e.expected ? 400 : (e && e.status ? e.status : 500), {
        error: safeError(e, 'CRM backend operation failed.'),
      });
    }
  }
};
