import { readFileSync } from 'node:fs';
import { pgStore } from './store.js';

const { pool } = pgStore();
await pool.query(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
console.log('app_keys, key_spend, key_charges, proxy_requests: ready');
await pool.end();
