#!/usr/bin/env node
/**
 * Basic burst load test to verify write-endpoint rate limiting (429 Too Many Requests).
 *
 * Usage:
 *   BASE_URL=https://your-app.onrender.com API_KEY=your-key TOTAL=30 node scripts/load-test.mjs
 *
 * Or locally:
 *   API_KEY=dev-api-key-change-me TOTAL=30 node scripts/load-test.mjs
 */

const baseUrl = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const apiKey = process.env.API_KEY ?? 'dev-api-key-change-me';
const total = Number(process.env.TOTAL ?? 30);
const concurrency = Number(process.env.CONCURRENCY ?? 6);


const payload = {
  customer: {
    name: 'Load Test Customer',
    email: 'loadtest@example.com',
  },
  items: [{ product: 'Test Couture Scarf', quantity: 1, price: 999 }],
  notes: 'Rate limiter verification request',
};

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
  
}

async function sendOne(index) {
  const started = performance.now();
  const res = await fetch(`${baseUrl}/api/v1/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    body: JSON.stringify({ ...payload, notes: `load-test-${index}` }),
  });
  const latencyMs = Math.round(performance.now() - started);
  const body = await res.json().catch(() => null);
  return {
    index,
    status: res.status,
    latencyMs,
    limit: res.headers.get('x-ratelimit-limit'),
    remaining: res.headers.get('x-ratelimit-remaining'),
    retryAfter: res.headers.get('retry-after'),
    body,
  };
}

async function main() {
  console.log(`\nRunning burst load test against ${baseUrl}/api/v1/orders`);
  console.log(`Total requests: ${total} | Concurrency: ${concurrency}\n`);

  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < total) {
      const idx = cursor++;
      results.push(await sendOne(idx));
    }
  }

  const startedAll = performance.now();
  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  const elapsedMs = Math.round(performance.now() - startedAll);

  const counts = {};
  for (const r of results) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
  }

  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const sample429 = results.find((r) => r.status === 429);

  console.log('=== Status Code Summary ===');
  for (const [status, count] of Object.entries(counts).sort()) {
    console.log(`  HTTP ${status}: ${count}`);
  }
  console.log('\n=== Latency & Throughput ===');
  console.log(`  Total time : ${elapsedMs} ms`);
  console.log(`  Throughput : ${((total / elapsedMs) * 1000).toFixed(1)} req/s`);
  console.log(`  p50 latency: ${percentile(latencies, 50)} ms`);
  console.log(`  p95 latency: ${percentile(latencies, 95)} ms`);
  console.log(`  max latency: ${latencies[latencies.length - 1] ?? 0} ms`);

  if (sample429) {
    console.log('\n=== Sample 429 Rate-Limit Response ===');
    console.log(
      `  Headers: X-RateLimit-Limit=${sample429.limit}, X-RateLimit-Remaining=${sample429.remaining}, Retry-After=${sample429.retryAfter}s`,
    );
    console.log(`  Body   : ${JSON.stringify(sample429.body)}`);
  } else {
    console.log('\nNo 429 responses observed. Increase TOTAL above RATE_LIMIT_MAX_WRITES to trigger rate limiting.');
  }
  console.log('');
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
