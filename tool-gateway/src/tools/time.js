export const timeTool = {
  name: 'time_now',
  description: 'Return current date and time for a timezone.',
  riskLevel: 'L0',
  requiresConfirmation: false,
  parameters: {
    type: 'object',
    properties: {
      timezone: { type: 'string', description: 'IANA timezone, for example Asia/Shanghai.' },
    },
  },
  async execute(args = {}, context = {}) {
    const timezone = args.timezone || context.config?.timezone || 'Asia/Shanghai';
    const now = new Date();
    return {
      iso: now.toISOString(),
      timezone,
      local: new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone,
        dateStyle: 'full',
        timeStyle: 'medium',
      }).format(now),
      unix_ms: now.getTime(),
    };
  },
};
