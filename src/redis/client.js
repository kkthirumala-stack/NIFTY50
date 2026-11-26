'use strict';

const { createClient } = require('redis');

let client = null;
let connecting = null;

async function getRedisClient() {
  if (client) return client;
  if (connecting) return connecting;
  const instance = createClient({
    url: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
    // Fail fast: one quick retry, then give up so callers fall back to memory.
    retryStrategy: (times) => (times > 1 ? null : 50),
    maxRetriesPerRequest: 1
  });
  instance.on('error', (err) => {
    // Surface but do not crash: services degrade gracefully when Redis is down.
    console.warn('redis client error:', err.message);
  });
  await instance.connect();
  client = instance;
  connecting = null;
  return client;
}

function isRedisConfigured() {
  return Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
}

async function getClientOrNull() {
  try {
    if (isRedisConfigured()) return await getRedisClient();
  } catch (e) {
    console.warn('redis unavailable, running without cache');
  }
  return null;
}

module.exports = { getRedisClient, getClientOrNull, isRedisConfigured };
