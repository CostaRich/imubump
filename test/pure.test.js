// Extracts the PURE section of web/index.html and tests it in node.
const fs = require('fs'), assert = require('assert');
const html = fs.readFileSync(__dirname + '/../web/index.html', 'utf8');
const pure = html.split('// ==PURE-BEGIN==')[1].split('// ==PURE-END==')[0];
const M = new Function(pure + '; return {makeParser, makeProcessor, makeDemo, makeFFT, MAGIC, makeSeqMap, rangeMinMax, specMax, makeYScale, logTicks, sessionSegments, encodeSession, decodeSession, sessionSpan, replaySteps, eventsCsv, samplesCsv, listItems, missingSamples, bandEdges, windowFeatures, BLK, HOP, NBIN};')();

// 1. Parser: build a frame exactly as the firmware does (LE header, BE samples), split it across chunks.
function frame(seq, samples) {
  const count = samples.length / 6, b = Buffer.alloc(16 + count * 12);
  b.writeUInt16LE(0x4249, 0); b.writeUInt16LE(count, 2); b.writeUInt32LE(seq, 4);
  b.writeUInt16LE(3, 8); b.writeUInt16LE(7, 10); b.writeInt8(-61, 12); b.writeUInt8(1, 13); b.writeUInt16LE(1000, 14);
  samples.forEach((v, i) => b.writeInt16BE(v, 16 + i * 2));
  return b;
}
const got = [];
const push = M.makeParser((st, s, n) => got.push({ st, s: Array.from(s), n }));
const f1 = frame(100, [2048, -2048, 0, 328, -328, 32767]), f2 = frame(101, []);
const all = Buffer.concat([Buffer.from([1, 2, 3]), f1, f2]);              // junk prefix tests resync
for (let i = 0; i < all.length; i += 5) push(new Uint8Array(all.subarray(i, i + 5)));
assert.strictEqual(got.length, 2);
assert.deepStrictEqual(got[0].s, [2048, -2048, 0, 328, -328, 32767]);
assert.deepStrictEqual(got[0].st, { seq: 100, ovf: 3, i2c: 7, rssi: -61, imu: true, rate: 1000 });
assert.strictEqual(got[1].n, 0);
console.log('parser ok');

// 2. FFT: a pure 125 Hz tone lands in bin 16 of a 128-point FFT at 1 kHz.
const fft = M.makeFFT(128), re = new Float32Array(128), im = new Float32Array(128);
for (let i = 0; i < 128; i++) re[i] = Math.sin(2 * Math.PI * 125 * i / 1000);
fft(re, im);
let best = 0; for (let b = 1; b < 64; b++) if (re[b] ** 2 + im[b] ** 2 > re[best] ** 2 + im[best] ** 2) best = b;
assert.strictEqual(best, 16); console.log('fft ok');

// 3. Smooth motion + gravity must not trigger; a bump must, exactly once.
const evs = [], P = M.makeProcessor(60000, e => evs.push(e)); P.thr = 0.3;
for (let s = 0; s < 5000; s++) {
  const t = s / 1000, bump = s >= 3000 ? 1.5 * Math.exp(-(s - 3000) / 15) * Math.sin(2 * Math.PI * 140 * (s - 3000) / 1000) : 0;
  P.add(s, 0.15 * Math.sin(2 * Math.PI * 0.25 * t) + bump, bump * 0.5, 1 + bump * 0.3, 0, 0, 0);
}
assert.strictEqual(evs.length, 1, 'events: ' + JSON.stringify(evs));
assert.ok(evs[0].start >= 3000 && evs[0].start < 3010, 'start ' + evs[0].start);
let preMax = 0; for (let s = 500; s < 3000; s++) preMax = Math.max(preMax, P.vib[s]);
console.log('detection ok: smooth-motion vib max', preMax.toFixed(4), 'g; bump peak', evs[0].peak.toFixed(2), 'g at', evs[0].peakSeq, ', duration', evs[0].end - evs[0].start + 1, 'ms');

// 4. Spectrogram: bump energy should peak near 140 Hz (bin ~18).
const col = Math.floor(3040 / 32) % P.ncol, spec = Array.from(P.spec.subarray(col * 64, col * 64 + 64));
const pk = spec.indexOf(Math.max(...spec.slice(2)));
assert.ok(pk >= 16 && pk <= 20, 'spectrogram peak bin ' + pk); console.log('spectrogram ok: peak bin', pk, '=', (pk * 1000 / 128).toFixed(0), 'Hz');

// 5. Demo generator produces in-range data and periodic bumps.
let seed = 12345; const lcg = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;   // repeatable
const gen = M.makeDemo(lcg), d = gen(10000), P2 = M.makeProcessor(60000);
let n2 = 0; P2.addFrame = P2.addFrame; P2.thr = 0.3;
P2.addFrame({ seq: 0 }, d, 10000);
assert.ok(P2.events.length >= 1, 'demo bumps ' + P2.events.length); console.log('demo ok:', P2.events.length, 'bumps in 10 s');

// 6. Gap in seq is counted.
const P3 = M.makeProcessor(1000); P3.add(0, 0, 0, 1, 0, 0, 0); P3.add(5, 0, 0, 1, 0, 0, 0); assert.strictEqual(P3.gaps, 1); console.log('gap ok');

// 7. Event metrics. A 20 ms half-sine of amplitude A on x gives a velocity change of 2*A*T/pi (in g*s).
function pulseRun(A, opts) {
  const evs = [], P = M.makeProcessor(20000, e => evs.push(e)); P.thr = 0.1;
  const T = 0.02, n = Math.round(T * 1125);
  for (let s = 0; s < 6000; s++) {
    let x = 0;
    if (s >= 3000 && s < 3000 + n) x = A * Math.sin(Math.PI * (s - 3000) / n);
    if (opts && opts.ring && s >= 3000) x += A * Math.exp(-(s - 3000) / 30) * Math.sin(2 * Math.PI * 140 * (s - 3000) / 1125);
    P.add(s, x, 0, 1, 0, 0, 0);
  }
  return evs;
}
const e1 = pulseRun(1)[0], e2 = pulseRun(2)[0], want = 2 * 1 * 0.02 / Math.PI * 9.80665;
assert.ok(e1 && e2, 'pulse detected');
assert.ok(Math.abs(e1.dv - want) / want < 0.1, 'dv ' + e1.dv + ' want ' + want);
assert.ok(Math.abs(e2.dv / e1.dv - 2) < 0.05, 'dv scales linearly');
assert.ok(Math.abs(e2.energy / e1.energy - 4) < 0.2, 'energy scales with A^2: ' + e2.energy / e1.energy);
const er = pulseRun(1.5, { ring: true })[0];
assert.ok(Math.abs(er.freq - 140) < 10, 'ringing bump freq ' + er.freq);
console.log('event metrics ok: dv', (e1.dv * 1000).toFixed(1), 'mm/s (expect', (want * 1000).toFixed(1) + '), E', (e1.energy * 1000).toFixed(2), 'g2ms, ring freq', er.freq.toFixed(0), 'Hz');

// 8. Block-summary min/max matches brute force, including after the ring wraps.
function fillRandom(P, n, seed) {
  let r = seed; const rnd = () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5;
  for (let s = 0; s < n; s++) P.add(s, rnd(), rnd() * 2, 1 + rnd(), rnd() * 100, rnd() * 50, rnd());
}
const PW = M.makeProcessor(M.BLK * 40); fillRandom(PW, M.BLK * 40 * 2.5 + 77, 7);
for (let t = 0; t < 300; t++) {
  const lo = PW.oldest() - 500, span = PW.latest + 600 - lo;
  const a = lo + Math.floor(Math.random() * span), b = a + 1 + Math.floor(Math.random() * M.BLK * 12), k = t % 7;
  const got = M.rangeMinMax(PW, k, a, b);
  let mn = Infinity, mx = -Infinity;
  for (let s = Math.max(a, PW.oldest()); s < Math.min(b, PW.latest + 1); s++) { const v = PW.val(k, s); mn = Math.min(mn, v); mx = Math.max(mx, v); }
  if (mn > mx) assert.strictEqual(got, null); else assert.ok(got && Math.abs(got[0] - mn) < 1e-5 * (1 + Math.abs(mn)) && Math.abs(got[1] - mx) < 1e-5 * (1 + Math.abs(mx)),   // blocks are Float32
    'range ' + a + '..' + b + ' ch ' + k + ' got ' + got + ' want ' + [mn, mx]);
}
console.log('rangeMinMax ok');

// 9. Spectrogram block max matches brute force over columns.
const out = new Uint8Array(M.NBIN), ref = new Uint8Array(M.NBIN);
for (let t = 0; t < 100; t++) {
  const c0 = Math.floor(PW.oldest() / M.HOP) + Math.floor(Math.random() * 1500), c1 = c0 + 1 + Math.floor(Math.random() * 120);
  M.specMax(PW, c0, c1, out); ref.fill(0);
  for (let c = c0; c < c1; c++) { const k = c % PW.ncol; if (PW.colTag[k] === c) for (let q = 0; q < M.NBIN; q++) ref[q] = Math.max(ref[q], PW.spec[k * M.NBIN + q]); }
  assert.deepStrictEqual(Array.from(out), Array.from(ref), 'cols ' + c0 + '..' + c1);
}
console.log('specMax ok');

// 10. Session save/load round trip with a gap reproduces samples, events and marks.
function concat(parts) {
  const bufs = parts.map(p => p instanceof ArrayBuffer ? new Uint8Array(p) : new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
  const outb = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0)); let o = 0;
  for (const b of bufs) { outb.set(b, o); o += b.length; }
  return outb.buffer;
}
const PS = M.makeProcessor(30000); PS.thr = 0.3; PS.setFc(20); PS.anchorWall(0, 1.7e12); PS.marks.push(1234);
seed = 777; const genS = M.makeDemo(lcg), dS = genS(12000);
PS.addFrame({ seq: 0 }, dS.subarray(0, 6000 * 6), 6000);
PS.addFrame({ seq: 6500 }, dS.subarray(6000 * 6), 6000);        // 500-sample gap
assert.deepStrictEqual(M.sessionSegments(PS), [[0, 6000], [6500, 6000]]);
const file = concat(M.encodeSession(PS, { note: 'x' })), dec = M.decodeSession(file);
assert.strictEqual(dec.meta.note, 'x'); assert.strictEqual(M.sessionSpan(dec), 12500);
const PL = M.makeProcessor(M.sessionSpan(dec));
for (const _ of M.replaySteps(dec, PL, 1000)) { /* run to completion */ }
for (const s of [0, 5999, 6500, 12499]) for (let k = 0; k < 6; k++) assert.strictEqual(PL.ch[k][s % PL.cap], PS.ch[k][s % PS.cap]);
assert.strictEqual(PL.gaps, 1); assert.strictEqual(PL.fc, 20); assert.deepStrictEqual(PL.marks, [1234]);
assert.strictEqual(PL.wallOf(1125), PS.wallOf(1125));
assert.deepStrictEqual(PL.events.map(e => [e.start, e.end]), PS.events.map(e => [e.start, e.end]));
assert.ok(PS.events.length >= 1);
const PL2 = M.makeProcessor(M.sessionSpan(dec)); for (const _ of M.replaySteps(dec, PL2, 1000, { thr: 100 })) {}
assert.strictEqual(PL2.events.length, 0, 'threshold override re-detects');
assert.throws(() => M.decodeSession(new ArrayBuffer(4)), /too short/);
assert.throws(() => M.decodeSession(new Uint8Array([1, 2, 3, 4, 1, 0, 0, 0, 0, 0, 0, 0]).buffer), /not an imubump/);
assert.throws(() => M.decodeSession(file.slice(0, file.byteLength - 10)), /truncated/);
console.log('session round trip ok:', file.byteLength, 'bytes for', 12000, 'samples,', PS.events.length, 'bumps');

// 11. Device reboot: seq goes backwards, the page sequence keeps increasing with a one-sample gap.
const SM = M.makeSeqMap(), PR = M.makeProcessor(5000);
PR.addFrame({ seq: SM.frame(100, PR.latest) }, new Int16Array(60), 10);
PR.addFrame({ seq: SM.frame(110, PR.latest) }, new Int16Array(60), 10);
const s3 = SM.frame(0, PR.latest); assert.strictEqual(s3, 121);
PR.addFrame({ seq: s3 }, new Int16Array(60), 10);
assert.strictEqual(PR.latest, 130); assert.strictEqual(PR.gaps, 1); assert.strictEqual(SM.frame(10, PR.latest), 131);
console.log('seq map ok');

// 12. Log scale and ticks; CSV shapes.
const ys = M.makeYScale(0.001, 10, 100, true);
assert.strictEqual(ys(0.001), 100); assert.ok(Math.abs(ys(10)) < 1e-9); assert.ok(Math.abs(ys(0.1) - 50) < 1e-9); assert.strictEqual(ys(0), 100);
assert.deepStrictEqual(M.logTicks(0.01, 1), [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1]);
assert.strictEqual(M.samplesCsv(PS, 100, 110).trim().split('\n').length, 11);
const ec = M.eventsCsv(PS).trim().split('\n');
assert.strictEqual(ec.length, PS.events.length + 1); assert.ok(ec[1].split(',').length === 8 && ec[1].includes('T'));
console.log('scale + csv ok');

// 13. Side list merges bumps and marks, newest first.
const PLI = { events: [{ start: 100 }, { start: 500 }], marks: [50, 300, 900] };
assert.deepStrictEqual(M.listItems(PLI).map(i => i.type[0] + i.seq), ['m900', 'b500', 'm300', 'b100', 'm50']);
console.log('list merge ok');

// 14. Lost-sample accounting for the status line.
assert.strictEqual(M.missingSamples(PS), 500); assert.strictEqual(M.missingSamples(PR), 1);
console.log('missing samples ok');

// 15. Baseline features (TD-1.1).
const ed = M.bandEdges(12, 2, 64);
assert.strictEqual(ed[0], 2); assert.strictEqual(ed[ed.length - 1], 64);
for (let i = 1; i < ed.length; i++) assert.ok(ed[i] > ed[i - 1], 'edges strictly increase ' + ed);
assert.ok(ed.length - 1 >= 8, 'at least 8 distinct bands: ' + ed);
const narrow = M.bandEdges(12, 2, 6);            // fewer bins than bands: one-bin bands, never past q1
assert.deepStrictEqual(narrow, [2, 3, 4, 5, 6]);
assert.deepStrictEqual(M.bandEdges(1, 2, 64), [2, 64]);
// gravity on z, a 140 Hz tone in the second half, a gap in the middle
const PF = M.makeProcessor(20000); PF.thr = 99;
for (let s = 0; s < 4000; s++) PF.add(s, 0, 0, 1, 0, 0, 0);
for (let s = 4200; s < 8000; s++) PF.add(s, 0.2 * Math.sin(2 * Math.PI * 140 * s / 1125), 0, 1, 0, 0, 0);
const F = M.windowFeatures(PF, 0, 8000);
assert.ok(F.rows.length > 100, 'rows ' + F.rows.length);
assert.ok(F.rows.every(r => r[0] + F.win <= 4000 || r[0] >= 4200), 'no window spans the gap');
// after the gap there is no spectrogram column until NFFT new samples: first one at seq 4352 (hop-aligned)
assert.ok(F.rows.every(r => r[0] < 4200 || r[0] + F.win > 4352), 'no row from a window with no spectrogram column after the gap');
const quiet = F.rows.find(r => r[0] >= 2000), tone = F.rows.find(r => r[0] >= 6000);
assert.ok(Math.abs(quiet[4] - 1) < 1e-3 && Math.abs(quiet[2]) < 1e-3, 'low-passed accel shows gravity on z');
assert.ok(tone[1] > 50 * quiet[1] + 0.05, 'vibration RMS rises with the tone: ' + quiet[1] + ' -> ' + tone[1]);
const bands = tone.slice(5), peak = bands.indexOf(Math.max(...bands));
assert.ok(F.bandHz[peak] <= 140 && F.bandHz[peak + 1] > 140, 'peak band ' + F.bandHz[peak].toFixed(0) + '-' + F.bandHz[peak + 1].toFixed(0) + ' Hz holds 140 Hz');
console.log('window features ok:', F.rows.length, 'windows,', bands.length, 'bands, tone peak in', F.bandHz[peak].toFixed(0) + '-' + F.bandHz[peak + 1].toFixed(0), 'Hz');
// ring wrap: a small processor that has evicted most of its input gives the same features as a large one
const sigW = s => 0.2 * Math.sin(2 * Math.PI * 140 * s / 1125);
const PFW = M.makeProcessor(4096), PFB = M.makeProcessor(20000); PFW.thr = PFB.thr = 99;
for (let s = 0; s < 12000; s++) { PFW.add(s, sigW(s), 0, 1, 0, 0, 0); PFB.add(s, sigW(s), 0, 1, 0, 0, 0); }
assert.ok(PFW.oldest() > 0, 'small processor wrapped');
const FFW0 = M.windowFeatures(PFW, 0, 12000);
assert.ok(FFW0.rows.length > 10 && FFW0.rows[0][0] >= PFW.oldest(), 'rows start at or after oldest(): ' + FFW0.rows[0][0] + ' vs ' + PFW.oldest());
const FFW = M.windowFeatures(PFW, 9000, 12000), FFB = M.windowFeatures(PFB, 9000, 12000);
assert.strictEqual(FFW.rows.length, FFB.rows.length);
assert.deepStrictEqual(FFW.rows, FFB.rows, 'wrapped and unwrapped features match');
console.log('window features across ring wrap ok:', FFW.rows.length, 'windows');
