'use strict';

const { Pool } = require('pg');

let pool = null;
let connected = false;

function getDbPool() {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL ||
    `postgresql://${process.env.PG_USER || 'postgres'}:${process.env.PG_PASSWORD || 'postgres'}@${process.env.PG_HOST || 'localhost'}:${process.env.PG_PORT || '5432'}/${process.env.PG_DATABASE || 'nifty_strategy'}`;
  pool = new Pool({
    connectionString,
    ssl: process.env.PG_SSL === 'true' ? { rejectUnauthorized: false } : false,
    max: Number(process.env.PG_POOL_MAX || 20),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', (err) => {
    console.warn('db pool error:', err.message);
  });
  return pool;
}

async function isDbConfigured() {
  if (connected) return true;
  try {
    const pool = getDbPool();
    const res = await pool.query('SELECT 1');
    connected = true;
    return true;
  } catch {
    connected = false;
    return false;
  }
}

async function getDbOrNull() {
  if (!await isDbConfigured()) return null;
  return getDbPool();
}

module.exports = { getDbPool, isDbConfigured, getDbOrNull };