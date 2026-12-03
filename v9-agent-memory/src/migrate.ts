import { readFileSync } from 'node:fs';
import { pgStore } from './store.js';

// Run once as the database owner (CREATE EXTENSION needs it); the service itself connects as a normal role
const { pool } = pgStore();
await pool.query(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
console.log('memories (row-level security on), memory_tenants, forget_log: ready');
await pool.end();
