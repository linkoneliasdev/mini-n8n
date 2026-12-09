require('dotenv').config();

const env = process.env;

function buildPublicUrl() {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, '');
  const proto = env.APP_PROTOCOL || 'http';
  const domain = env.APP_DOMAIN || 'localhost';
  const port = String(env.APP_PORT || env.PORT || 3000);
  const defaultPort = (proto === 'http' && port === '80') || (proto === 'https' && port === '443');
  return `${proto}://${domain}${defaultPort ? '' : ':' + port}`;
}

const config = {
  port: parseInt(env.PORT || '3000', 10),
  host: env.HOST || '0.0.0.0',
  publicUrl: buildPublicUrl(),
  webhookPath: (env.WEBHOOK_PATH || 'webhook').replace(/^\/+|\/+$/g, ''),
  db: env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL }
    : {
        host: env.DB_HOST || 'localhost',
        port: parseInt(env.DB_PORT || '5432', 10),
        user: env.DB_USER || 'postgres',
        password: env.DB_PASSWORD || '',
        database: env.DB_NAME || 'mini_n8n',
      },
  adminUser: env.ADMIN_USER || '',
  adminPassword: env.ADMIN_PASSWORD || '',
  webhookTimeout: parseInt(env.WEBHOOK_TIMEOUT || '30000', 10),
  nodeTimeout: parseInt(env.NODE_TIMEOUT || '20000', 10),
  executionsKeep: parseInt(env.EXECUTIONS_KEEP || '200', 10),
  // fuso usado pelo nó Agendamento (cron) e por $now nas mensagens
  timezone: env.TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
};

config.webhookBase = `${config.publicUrl}/${config.webhookPath}`;

module.exports = config;
