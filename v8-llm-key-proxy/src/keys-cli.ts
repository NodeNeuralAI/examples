import { randomUUID } from 'node:crypto';
import { newSecret } from './keys.js';
import { pgStore } from './store.js';

// npm run keys -- create support-bot small-model 50 5     (app, models, daily budget USD, hourly alert USD)
// npm run keys -- list
// npm run keys -- suspend|revoke|activate <id>
const [cmd, ...args] = process.argv.slice(2);
const { pool } = pgStore();

if (cmd === 'create') {
  const [app, models, daily, hourly] = args;
  if (!app || !models || !daily || !hourly) throw new Error('usage: create <app> <model,model> <dailyUsd> <hourlyAlertUsd>');
  const { secret, hash } = newSecret();
  const id = `key_${randomUUID().slice(0, 8)}`;
  await pool.query(
    `INSERT INTO app_keys (id, app, hash, models, daily_budget_usd, hourly_alert_usd) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, app, hash, models.split(','), Number(daily), Number(hourly)],
  );
  console.log(`${id} for ${app}. Secret (shown once, put it in the app's secret store):\n${secret}`);
} else if (cmd === 'list') {
  const { rows } = await pool.query(
    `SELECT k.id, k.app, k.status, k.models, k.daily_budget_usd, coalesce(s.spent_usd, 0) AS spent_today
       FROM app_keys k LEFT JOIN key_spend s ON s.key_id = k.id AND s.day = current_date ORDER BY k.app`,
  );
  console.table(rows);
} else if (cmd === 'suspend' || cmd === 'revoke' || cmd === 'activate') {
  const status = cmd === 'activate' ? 'active' : cmd === 'suspend' ? 'suspended' : 'revoked';
  const { rowCount } = await pool.query(`UPDATE app_keys SET status = $2 WHERE id = $1`, [args[0], status]);
  console.log(rowCount ? `${args[0]}: ${status}` : `no key ${args[0]}`);
} else {
  console.log('commands: create, list, suspend, revoke, activate');
}
await pool.end();
