// Configuração do PM2 (gerenciador de processos Node)
// pm2 start ecosystem.config.js  |  pm2 logs mini-n8n  |  pm2 restart mini-n8n
module.exports = {
  apps: [
    {
      name: 'mini-n8n',
      script: 'src/server.js',
      cwd: __dirname,
      instances: 1,
      autorestart: true,
      max_memory_restart: '500M',
      env: { NODE_ENV: 'production' },
    },
  ],
};
