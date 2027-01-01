// Allowlisted CRM tool declarations & dispatcher for JARVIS.
// JARVIS NEVER accesses Supabase directly: every tool routes through the
// authoritative CRM Data Service layer (api/_crm_service.js) using the
// authenticated user's JWT, enforcing RLS, permissions, and CRM validation.
const crm = require('./_crm_service');

const TOOL_HANDLERS = {
  get_clients: (args, ctx) => crm.getClients(ctx),
  get_client_by_name: (args, ctx) => crm.getClientByName(ctx, args),
  search_customers: (args, ctx) => crm.getClientByName(ctx, { name: args.query || args.name || '' }),
  get_client_profile: (args, ctx) => crm.getClientProfile(ctx, args),
  get_social_follower_count: (args, ctx) => crm.getSocialFollowerCount(ctx, args),
  get_social_account_stats: (args, ctx) => crm.getSocialAccountStats(ctx, args),
  get_clients_follower_comparison: (args, ctx) => crm.getClientsFollowerComparison(ctx, args),
  create_daily_activity: (args, ctx) => crm.createDailyActivity(ctx, args),
  get_daily_activities: (args, ctx) => crm.getDailyReport(ctx, args),
  get_daily_report: (args, ctx) => crm.getDailyReport(ctx, args),
  get_follower_history: (args, ctx) => crm.getFollowerHistory(ctx, args),
  get_follower_report: (args, ctx) => crm.getFollowerReport(ctx, args),
  get_reel_report: (args, ctx) => crm.getReelReport(ctx, args),
  get_combined_follower_report: (args, ctx) => crm.getCombinedFollowerReport(ctx, args),
  create_daily_report: (args, ctx) => crm.upsertDailyReport(ctx, args, 'create'),
  update_daily_report: (args, ctx) => crm.upsertDailyReport(ctx, args, 'update'),
  calculate_follower_growth: (args, ctx) => crm.calculateFollowerGrowth(ctx, args),
  get_client_performance: (args, ctx) => crm.getClientPerformance(ctx, args),
  generate_daily_report: (args, ctx) => crm.generateDailyReport(ctx, args),
  generate_weekly_report: (args, ctx) => crm.generateWeeklyReport(ctx, args),
  generate_monthly_report: (args, ctx) => crm.generateMonthlyReport(ctx, args),
  compare_client_performance: (args, ctx) => crm.compareClientPerformance(ctx, args),
  navigate_to_client: (args, ctx) => crm.navigateToClient(ctx, args),
  retrieve_dashboard_summary: (args, ctx) => crm.retrieveDashboardSummary(ctx, args),
  get_crm_health: (args, ctx) => crm.getCrmHealth(ctx),
  get_tasks: (args, ctx) => crm.getTasks(ctx, args),
  create_task: (args, ctx) => crm.createTask(ctx, args),
  update_task_status: (args, ctx) => crm.updateTaskStatus(ctx, args),
  get_recent_activity_logs: (args, ctx) => crm.getRecentActivityLogs(ctx, args),
  create_client: (args, ctx) => crm.createClient(ctx, args),
  update_client: (args, ctx) => crm.updateClient(ctx, args),
  list_platform_accounts: (args, ctx) => crm.listPlatformAccounts(ctx, args),
  add_platform_account: (args, ctx) => crm.addPlatformAccount(ctx, args),
  update_platform_account: (args, ctx) => crm.updatePlatformAccount(ctx, args),
  remove_platform_account: (args, ctx) => crm.removePlatformAccount(ctx, args),
  get_platform_credentials: (args, ctx) => crm.getPlatformCredentials(ctx, args),
  onboard_client_with_accounts: (args, ctx) => crm.onboardClientWithAccounts(ctx, args),
  get_full_crm_overview: (args, ctx) => crm.getFullCrmOverview(ctx),
  delete_client: (args, ctx) => crm.deleteClient(ctx, args),
  get_client_history: (args, ctx) => crm.getClientHistory(ctx, args),
  find_clients_by_query: (args, ctx) => crm.findClientsByQuery(ctx, args),
  update_daily_activity: (args, ctx) => crm.updateDailyActivity(ctx, args),
  delete_daily_activity: (args, ctx) => crm.deleteDailyActivity(ctx, args),
  delete_task: (args, ctx) => crm.deleteTask(ctx, args),
  update_client_platforms_and_followers: (args, ctx) => crm.updateClientPlatformsAndFollowers(ctx, args),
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
        from: { type: 'STRING', description: 'Optional YYYY-MM-DD start date.' },
        to: { type: 'STRING', description: 'Optional YYYY-MM-DD end date.' },
        limit: { type: 'INTEGER' },
      },
    },
  },
  {
    name: 'get_follower_report',
    description: 'Calculate platform-wise and overall follower growth or loss (starting count, ending count, total gained, total lost, net change) for a client over a year or custom date range using real CRM records only. Clearly reports missing platforms/snapshots instead of guessing.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
        year: { type: 'STRING', description: 'Optional 4-digit year (e.g. 2026).' },
        period: { type: 'STRING', description: 'year, month, last_month, week, last_week, all_time.' },
        from: { type: 'STRING', description: 'Optional YYYY-MM-DD start date.' },
        to: { type: 'STRING', description: 'Optional YYYY-MM-DD end date.' },
      },
    },
  },
  {
    name: 'get_reel_report',
    description: 'Retrieve reel upload records (count, dates, platforms, descriptions, URLs) for a client and join them with exact daily performance_metrics follower changes without double-counting shared days or confusing account growth with reel-attributed growth.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
        year: { type: 'STRING', description: 'Optional 4-digit year (e.g. 2026).' },
        period: { type: 'STRING' },
        from: { type: 'STRING' },
        to: { type: 'STRING' },
      },
    },
  },
  {
    name: 'get_combined_follower_report',
    description: 'Calculate combined follower growth/loss across all clients in the CRM over a year or custom date range with per-client breakdowns and no double-counting.',
    parameters: {
      type: 'OBJECT',
      properties: {
        year: { type: 'STRING', description: 'Optional 4-digit year (e.g. 2026).' },
        period: { type: 'STRING' },
        from: { type: 'STRING' },
        to: { type: 'STRING' },
      },
    },
  },
  {
    name: 'calculate_follower_growth',
    description: 'Calculate follower growth or decrease from previous total followers to new total followers. If new_total_followers is omitted, compares the two latest recorded snapshots in the CRM.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        new_total_followers: { type: 'INTEGER', description: 'Optional new current total follower count if stated by the user.' },
        previous_followers: { type: 'INTEGER', description: 'Optional previous total follower count if stated by the user.' },
        platform: { type: 'STRING' },
      },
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
    description: 'Get recorded content and performance metrics (including daily breakdown, highest views day, and follower summary) for a client or all clients over a period (today, yesterday, week, last_7_days, last_week, month, last_month, year, all_time, or custom from/to).',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        period: { type: 'STRING', description: 'today, yesterday, week, last_7_days, last_30_days, last_week, last_monday_to_next_sunday, month, last_month, year, all_time, or custom.' },
        platform: { type: 'STRING', description: 'Optional platform filter (e.g., instagram, facebook, tiktok, youtube).' },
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
    description: 'Compare this month with last month, or this week with last week, for a client or all clients using real database records only.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
        period: { type: 'STRING', description: 'month (default) or week.' },
        month: { type: 'STRING', description: 'Target month YYYY-MM (compared against previous month).' },
        date: { type: 'STRING', description: 'Reference YYYY-MM-DD date for weekly comparison.' },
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
    description: 'Run live health checks on CRM backend, database latency, today activity counts, pending tasks, active client logins, and recent failed AI operations.',
  },
  {
    name: 'get_tasks',
    description: 'List CRM tasks and reminders filtered by status (pending, open, in_progress, done, cancelled), timeframe (overdue, today, this_week, next_week, this_month, next_month), due date range, or client.',
    parameters: {
      type: 'OBJECT',
      properties: {
        status: { type: 'STRING', description: 'pending, open, in_progress, done, cancelled, or all.' },
        timeframe: { type: 'STRING', description: 'overdue, today, this_week, next_week, this_month, or next_month.' },
        due_from: { type: 'STRING', description: 'Optional YYYY-MM-DD start due date.' },
        due_to: { type: 'STRING', description: 'Optional YYYY-MM-DD end due date.' },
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
    name: 'get_clients_follower_comparison',
    description: 'Retrieve current total followers, previous calendar month end total followers, current calendar month end total followers, and net followers gained for one or multiple clients in a single fast CRM call.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_names: { type: 'ARRAY', items: { type: 'STRING' }, description: 'List of client names to compare/retrieve.' },
        client_ids: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Optional list of client IDs.' },
      },
    },
  },
  {
    name: 'create_daily_activity',
    description: 'Create and verify a daily activity record (post, reel, story, video, etc.) for a client through the CRM backend.',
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
  {
    name: 'create_client',
    description: 'Create a new client in the CRM (checks for duplicates first, creates client dashboard, and verifies DB record).',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Client full name.' },
        email: { type: 'STRING', description: 'Client email or contact.' },
        company: { type: 'STRING' },
        notes: { type: 'STRING' },
        platforms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Enabled platforms (facebook, instagram, youtube, tiktok, linkedin, x, other).' },
      },
      required: ['name'],
    },
  },
  {
    name: 'update_client',
    description: 'Update an existing client name, email/contact, company, notes, or enabled platforms.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        new_name: { type: 'STRING' },
        email: { type: 'STRING' },
        company: { type: 'STRING' },
        notes: { type: 'STRING' },
        platforms: { type: 'ARRAY', items: { type: 'STRING' } },
      },
    },
  },
  {
    name: 'list_platform_accounts',
    description: 'List all platform accounts belonging to a client (or all clients), showing login emails, usernames, active status, and whether credentials are stored or missing.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        all_clients: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'add_platform_account',
    description: 'Add a new platform account (Facebook, Instagram, YouTube, TikTok, LinkedIn, X, Google, etc.) to an existing client with encrypted password storage.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
        login_email: { type: 'STRING' },
        username: { type: 'STRING' },
        password: { type: 'STRING' },
        recovery_email: { type: 'STRING' },
        handle: { type: 'STRING' },
        page_name: { type: 'STRING' },
        url: { type: 'STRING' },
        notes: { type: 'STRING' },
      },
      required: ['platform'],
    },
  },
  {
    name: 'update_platform_account',
    description: 'Update an existing platform account login email, username, password, recovery email, handle, notes, or active status.',
    parameters: {
      type: 'OBJECT',
      properties: {
        account_id: { type: 'STRING' },
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
        login_email: { type: 'STRING' },
        username: { type: 'STRING' },
        password: { type: 'STRING' },
        recovery_email: { type: 'STRING' },
        handle: { type: 'STRING' },
        page_name: { type: 'STRING' },
        url: { type: 'STRING' },
        notes: { type: 'STRING' },
        active: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'remove_platform_account',
    description: 'Deactivate or delete a platform account. Always confirm with the user first (confirmed: true).',
    parameters: {
      type: 'OBJECT',
      properties: {
        account_id: { type: 'STRING' },
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        platform: { type: 'STRING' },
        hard_delete: { type: 'BOOLEAN' },
        confirmed: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'get_platform_credentials',
    description: 'Securely retrieve authorized login credentials (email, username, decrypted password) for a client platform account to display to the authenticated admin.',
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
    name: 'onboard_client_with_accounts',
    description: 'Create a new client (or reuse existing), create their dashboard, and add multiple platform accounts with encrypted credentials in one verified workflow.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING' },
        email: { type: 'STRING' },
        password: { type: 'STRING', description: 'Optional shared password if applying to all requested platforms.' },
        platforms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Optional list of platform names if accounts array is not provided.' },
        company: { type: 'STRING' },
        notes: { type: 'STRING' },
        accounts: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              platform: { type: 'STRING' },
              login_email: { type: 'STRING' },
              username: { type: 'STRING' },
              password: { type: 'STRING' },
              recovery_email: { type: 'STRING' },
              handle: { type: 'STRING' },
              notes: { type: 'STRING' },
            },
          },
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_full_crm_overview',
    description: 'Retrieve a complete overview of all clients, their creation dates, all platform accounts, client portal logins, and current month activities in one fast call.',
  },
  {
    name: 'delete_client',
    description: 'Delete a client profile and its associated records. Always confirm with the user first (confirmed: true) after listing affected record counts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        confirmed: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'get_client_history',
    description: 'Retrieve complete history for a client: creation date, platform accounts, recent activities, metrics, tasks, and audit logs.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
      },
    },
  },
  {
    name: 'find_clients_by_query',
    description: 'Search/filter clients by platform (e.g. tiktok), clients with no posts this month, clients with missing account credentials, or duplicate accounts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        platform: { type: 'STRING' },
        no_posts_this_month: { type: 'BOOLEAN' },
        missing_credentials: { type: 'BOOLEAN' },
        duplicate_accounts: { type: 'BOOLEAN' },
      },
    },
  },
  {
    name: 'update_daily_activity',
    description: 'Update an existing daily activity record quantity, description, or date.',
    parameters: {
      type: 'OBJECT',
      properties: {
        activity_id: { type: 'STRING' },
        qty: { type: 'INTEGER' },
        description: { type: 'STRING' },
        date: { type: 'STRING' },
      },
      required: ['activity_id'],
    },
  },
  {
    name: 'delete_daily_activity',
    description: 'Delete a daily activity record. Requires confirmed: true.',
    parameters: {
      type: 'OBJECT',
      properties: {
        activity_id: { type: 'STRING' },
        confirmed: { type: 'BOOLEAN' },
      },
      required: ['activity_id'],
    },
  },
  {
    name: 'delete_task',
    description: 'Delete a CRM task. Requires confirmed: true.',
    parameters: {
      type: 'OBJECT',
      properties: {
        task_id: { type: 'STRING' },
        confirmed: { type: 'BOOLEAN' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'update_client_platforms_and_followers',
    description: 'Fast batch CRM operation: find a client, add any missing platforms (without duplicating existing ones), and update follower counts for multiple platforms in a single parallel database call.',
    parameters: {
      type: 'OBJECT',
      properties: {
        client_id: { type: 'STRING' },
        client_name: { type: 'STRING' },
        date: { type: 'STRING', description: 'Optional YYYY-MM-DD (defaults to today PKT).' },
        add_platforms: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Platforms to add if missing (e.g. ["facebook"]).' },
        platform_followers: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              platform: { type: 'STRING' },
              followers_total: { type: 'INTEGER' },
            },
            required: ['platform', 'followers_total'],
          },
          description: 'List of {platform, followers_total} to save in parallel.',
        },
      },
    },
  },
];

function redactSensitiveArgs(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactSensitiveArgs);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/password/i.test(k)) out[k] = v ? '[REDACTED]' : null;
    else out[k] = typeof v === 'object' ? redactSensitiveArgs(v) : v;
  }
  return out;
}

async function executeTool(name, args, ctx) {
  const fn = TOOL_HANDLERS[name];
  if (!fn) {
    await crm.logAiAction(ctx.token, ctx.user.id, name, ctx.activeClientId, 'blocked', redactSensitiveArgs(args), null, 'Tool not in allowlist');
    throw crm.fail(`Unauthorized or unknown tool: ${name}`);
  }
  const safeArgs = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
  const logArgs = redactSensitiveArgs(safeArgs);
  try {
    const result = await fn(safeArgs, ctx);
    const cid = (result && result.client && result.client.id) || safeArgs.client_id || ctx.activeClientId || null;
    // Strip _credential_payload before logging to ai_action_logs
    const logResult = result && result._credential_payload ? { ...result, _credential_payload: '[REDACTED]' } : result;
    await crm.logAiAction(ctx.token, ctx.user.id, name, cid, 'ok', logArgs, logResult, null);
    return result;
  } catch (e) {
    const msg = e && e.expected ? e.message : 'CRM operation failed.';
    await crm.logAiAction(ctx.token, ctx.user.id, name, safeArgs.client_id || ctx.activeClientId || null, 'error', logArgs, null, msg);
    throw e;
  }
}

module.exports = {
  TOOL_DECLARATIONS,
  TOOL_HANDLERS,
  executeTool,
  summarizeActivities: crm.summarizeActivities,
  summarizeMetrics: crm.summarizeMetrics,
  resolvePeriod: crm.resolvePeriod,
};
