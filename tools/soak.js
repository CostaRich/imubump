#!/usr/bin/env node
// Soak test against a running board: two streams, periodic /status checks, periodic large CSV pulls.
// Fails (exit 1) on a board reset, a sequence gap in either stream, a stream that stops, rising FIFO
// overflow / I2C error / stream-skip counters, or an incomplete CSV. Close other viewers first: the
// board allows two streams, and another page reconnecting can take a slot.
//
//   node tools/soak.js [--host 192.168.4.1] [--minutes 60] [--csv-every 300] [--streams 2]
//
// Uses the page's own frame parser (extracted from web/index.html), so it checks the real wire format.
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const HOST = opt('host', '192.168.4.1'), MINUTES = +opt('minutes', 60), CSV_EVERY = +opt('csv-every', 300) * 1000;
const NSTREAMS = Math.max(1, Math.min(2, +opt('streams', 2)));
const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
const pure = html.split('// ==PURE-BEGIN==')[1].split('// ==PURE-END==')[0];
const { makeParser } = new Function(pure + '; return { makeParser };')();

const base = 'http://' + HOST, failures = [], t0 = Date.now(), end = t0 + MINUTES * 60000;
const ts = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(5) + 's';
const fail = msg => { failures.push(ts() + ' ' + msg); console.log(ts(), 'FAIL', msg); };
const log = (...a) => console.log(ts(), ...a);

async function status() { return (await fetch(base + '/status', { cache: 'no-store', signal: AbortSignal.timeout(5000) })).json(); }

async function stream(name) {
  const S = { name, samples: 0, next: -1, gaps: 0, lastData: Date.now() };
  const parse = makeParser((st, s, count) => {
    if (!count) return;
    if (S.next >= 0 && st.seq !== S.next) { S.gaps++; fail(`${name}: seq gap, expected ${S.next} got ${st.seq}`); }
    S.next = st.seq + count; S.samples += count; S.lastData = Date.now();
  });
  (async () => {
    try {
      const r = await fetch(base + '/stream', { cache: 'no-store' });
      if (!r.ok) { fail(`${name}: HTTP ${r.status}`); return; }
      const rd = r.body.getReader();
      while (Date.now() < end) { const { value, done } = await rd.read(); if (done) break; parse(value); }
      if (Date.now() < end) fail(`${name}: stream closed early`);
      rd.cancel().catch(() => {});
    } catch (e) { if (Date.now() < end) fail(`${name}: ${e.message}`); }
  })();
  return S;
}

async function csv(secs) {
  const r = await fetch(`${base}/csv?s=${secs}`, { cache: 'no-store', signal: AbortSignal.timeout(120000) });
  const text = await r.text(), lines = text.trimEnd().split('\n');
  if (text.includes('# truncated')) fail(`csv ${secs}s truncated after ${lines.length - 1} rows`);
  return lines.length - 1;
}

(async () => {
  const s0 = await status();
  log(`start: uptime ${s0.uptime_s}s, rate ${s0.rate_hz} Hz, reset_reason ${s0.reset_reason}, streams ${s0.streams}`);
  if (s0.streams > 0) log(`note: ${s0.streams} other stream(s) already open; the board allows 2 in total`);
  const streams = [];
  for (let i = 0; i < NSTREAMS; i++) streams.push(await stream('AB'[i]));
  let last = s0, nextCsv = Date.now() + 30000;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, 10000));
    if (Date.now() >= end) break;           // our streams stop reading at `end`; don't judge them after that
    let s;
    try { s = await status(); } catch (e) { fail('status: ' + e.message); continue; }
    if (s.uptime_s < last.uptime_s) fail(`board reset (uptime ${last.uptime_s} -> ${s.uptime_s}, reason ${s.reset_reason})`);
    for (const k of ['fifo_overflows', 'i2c_errors', 'stream_skipped'])
      if (s[k] > last[k]) fail(`${k} rose ${last[k]} -> ${s[k]}`);
    for (const S of streams) if (Date.now() - S.lastData > 5000) fail(`${S.name}: no data for ${((Date.now() - S.lastData) / 1000).toFixed(0)}s`);
    last = s;
    if (Date.now() >= nextCsv) {
      const t = Date.now(), rows = await csv(90).catch(e => { fail('csv: ' + e.message); return 0; });
      log(`csv 90s: ${rows} rows in ${((Date.now() - t) / 1000).toFixed(1)}s`);
      nextCsv = Date.now() + CSV_EVERY;
    }
    log(`uptime ${s.uptime_s}s  ${streams.map(S => S.name + ' ' + S.samples).join('  ')}  streams ${s.streams}  ovf ${s.fifo_overflows}  i2c ${s.i2c_errors}  skipped ${s.stream_skipped}`);
  }
  const rate = streams.map(S => (S.samples / ((Date.now() - t0) / 1000)).toFixed(0));
  console.log(`\n${failures.length ? 'FAILED' : 'PASSED'} after ${MINUTES} min: streams averaged ${rate.join(' / ')} samples/s, ${failures.length} failure(s)`);
  failures.forEach(f => console.log('  ' + f));
  process.exit(failures.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
