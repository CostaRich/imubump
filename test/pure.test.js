// Extracts the PURE section of web/index.html and tests it in node.
const fs = require('fs'), assert = require('assert');
const html = fs.readFileSync(__dirname + '/../web/index.html', 'utf8');
const pure = html.split('// ==PURE-BEGIN==')[1].split('// ==PURE-END==')[0];
const M = new Function(pure + '; return {makeParser, makeProcessor, makeDemo, makeFFT, MAGIC, makeSeqMap, rangeMinMax, specMax, makeYScale, logTicks, sessionSegments, encodeSession, decodeSession, sessionSpan, replaySteps, eventsCsv, samplesCsv, listItems, missingSamples, bandEdges, windowFeatures, BLK, HOP, NBIN, makeAttitude, parseMount, magBody, magCalibrate, parseMagCal, bearingOf, AXIS_ROTS, MAG_UT, DEMO_FIELD, DEMO_MAG_OFF, qnorm, qmul, qconj, qrot, qaxis, qFromTo, eulerDeg, makeRef, attitudeView, buildMesh, makeCamera, projectMesh, hull2d, meshShadow};')();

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
assert.deepStrictEqual(got[0].st, { seq: 100, ovf: 3, i2c: 7, rssi: -61, imu: true, mag: false, ver: 0, rate: 1000 });
assert.strictEqual(got[1].n, 0);
// version 1 (TD-36): 18-byte records with the magnetometer; an unknown version stops the parser with a callback
function frameV(ver, flagsLow, seq, recs) {
  const nv = ver === 1 ? 9 : 6, count = recs.length / nv, b = Buffer.alloc(16 + count * nv * 2);
  b.writeUInt16LE(0x4249, 0); b.writeUInt16LE(count, 2); b.writeUInt32LE(seq, 4); b.writeUInt8(flagsLow | (ver << 4), 13); b.writeUInt16LE(1125, 14);
  recs.forEach((v, i) => b.writeInt16BE(v, 16 + i * 2));
  return b;
}
const got1 = [], bad = [];
const push1 = M.makeParser((st, s, n, m) => got1.push({ st, s: Array.from(s), n, m: m && Array.from(m) }), v => bad.push(v));
const v1 = frameV(1, 3, 200, [1, 2, 3, 4, 5, 6, 100, -200, 300, 7, 8, 9, 10, 11, 12, -1, -2, -3]);
const all1 = Buffer.concat([v1, frameV(0, 1, 202, [1, 2, 3, 4, 5, 6]), frameV(7, 1, 203, [1, 2, 3, 4, 5, 6]), v1]);
for (let i = 0; i < all1.length; i += 7) push1(new Uint8Array(all1.subarray(i, i + 7)));
assert.strictEqual(got1.length, 2, 'frames before the unknown version only');
assert.deepStrictEqual(got1[0].s, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
assert.deepStrictEqual(got1[0].m, [100, -200, 300, -1, -2, -3]);
assert.ok(got1[0].st.mag && got1[0].st.imu && got1[0].st.ver === 1);
assert.strictEqual(got1[1].m, null); assert.deepStrictEqual(bad, [7]);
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

// 16. Attitude (orientation from accel + gyro).
const D2R = Math.PI / 180, near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, what + ': ' + a.toFixed(2) + ' want ' + b);
const rollG = r => [0, Math.sin(r * D2R), Math.cos(r * D2R)];          // gravity in the body after rolling r degrees
const pitchG = p => [Math.sin(p * D2R), 0, Math.cos(p * D2R)];        // after pitching nose up p degrees
function runAtt(A, n, acc, gyr) { for (let i = 0; i < n; i++) { const a = acc(i), g = gyr(i); A.update(a[0], a[1], a[2], g[0], g[1], g[2], 1 / 1125); } }
// conventions: euler of plain rotations
near(M.eulerDeg(M.qaxis([1, 0, 0], 20 * D2R)).roll, 20, 1e-9, 'roll about +x');
near(M.eulerDeg(M.qaxis([0, 1, 0], -20 * D2R)).pitch, 20, 1e-9, 'nose up is about -y');
near(M.eulerDeg(M.qaxis([0, 0, 1], 20 * D2R)).yaw, 20, 1e-9, 'yaw left about +z');
const qf = M.qFromTo([0, 0, 1], [0, 0, -1]), fl = M.qrot(qf, [0, 0, 1]);
assert.ok(Math.abs(fl[2] + 1) < 1e-9, 'qFromTo handles opposite vectors');
// starts from gravity: a board resting rolled 30 degrees reads as rolled 30 degrees at once
let A = M.makeAttitude(); runAtt(A, 1, () => rollG(30), () => [0, 0, 0]);
near(M.eulerDeg(A.q).roll, 30, 0.01, 'initial roll from gravity');
A = M.makeAttitude(); runAtt(A, 1, () => pitchG(25), () => [0, 0, 0]);
near(M.eulerDeg(A.q).pitch, 25, 0.01, 'initial pitch from gravity');
// accel correction pulls tilt the right way: start level, then gravity says rolled 30 with no gyro
A = M.makeAttitude(); runAtt(A, 10, () => rollG(0), () => [0, 0, 0]); runAtt(A, 6 * 1125, () => rollG(30), () => [0, 0, 0]);
near(M.eulerDeg(A.q).roll, 30, 0.5, 'tilt converges to gravity');
// gyro and accel agree: roll at 45 deg/s for 1 s with matching gravity ends at 45, heading unchanged
A = M.makeAttitude(); runAtt(A, 1125, i => rollG(45 * i / 1125), () => [45, 0, 0]);
let eu = M.eulerDeg(A.q); near(eu.roll, 45, 1.5, 'roll by gyro'); near(eu.yaw, 0, 0.5, 'no heading change');   // roll: the accel low-pass lags ~30 ms, ~1 deg at 45 deg/s
// a turn about the vertical: 90 deg/s for 1 s
A = M.makeAttitude(); runAtt(A, 1125, () => rollG(0), () => [0, 0, 90]);
near(M.eulerDeg(A.q).yaw, 90, 0.3, 'yaw by gyro');
// gyro bias is learned while still, then heading stops drifting
A = M.makeAttitude(); runAtt(A, 8 * 1125, () => rollG(0), () => [0.5, -0.4, 3]);
near(A.bias[2], 3, 0.1, 'bias z learned'); near(A.bias[0], 0.5, 0.05, 'bias x learned');
const y0 = M.eulerDeg(A.q).yaw; runAtt(A, 10 * 1125, () => rollG(0), () => [0.5, -0.4, 3]);
near(M.eulerDeg(A.q).yaw - y0, 0, 1, 'heading steady after bias learned');
// a steady 20 deg/s turn is not mistaken for bias
A = M.makeAttitude(); runAtt(A, 5 * 1125, () => rollG(0), () => [0, 0, 20]); near(A.bias[2], 0, 1e-9, 'fast turn not learned as bias');
// sustained |a| far from 1 g (here 1.58 g, pointing 35 deg off) is not trusted: the level estimate holds
A = M.makeAttitude(); runAtt(A, 10, () => rollG(0), () => [0, 0, 0]); runAtt(A, 5 * 1125, () => [0, 0.9, 1.3], () => [0, 0, 0]);
near(M.eulerDeg(A.q).roll, 0, 1, 'untrusted accel ignored');   // the low-pass crosses the trusted band for ~0.1 s on the way up
// a bad first sample (free fall, or a zero read) does not set the starting orientation
A = M.makeAttitude(); runAtt(A, 1, () => [0, 0, 0], () => [0, 0, 0]); assert.strictEqual(A.ready, false, 'not ready on |a| = 0');
runAtt(A, 1, () => rollG(10), () => [0, 0, 0]); assert.strictEqual(A.ready, true); near(M.eulerDeg(A.q).roll, 10, 0.01, 'starts from the first good sample');
// hard vibration (1.5 g at 140 Hz) on a level board does not tip the estimate
A = M.makeAttitude(); runAtt(A, 5 * 1125, i => { const b = 1.5 * Math.sin(2 * Math.PI * 140 * i / 1125); return [b, 0.6 * b, 1 + 0.4 * b]; }, () => [0, 0, 0]);
eu = M.eulerDeg(A.q); near(eu.roll, 0, 3, 'roll under vibration'); near(eu.pitch, 0, 3, 'pitch under vibration');
// a non-finite reading does not leave the orientation NaN for good
A = M.makeAttitude(); runAtt(A, 100, () => rollG(10), () => [0, 0, 0]);
A.update(NaN, 0, 1, 0, 0, 0, 1 / 1125); A.update(0, 0, 1, 1e400, 0, 0, 1 / 1125);
assert.ok(A.q.every(Number.isFinite) && A.heals >= 1, 'healed: ' + A.q);
runAtt(A, 1125, () => rollG(10), () => [0, 0, 0]); near(M.eulerDeg(A.q).roll, 10, 1, 'back on track after a bad sample');
console.log('attitude filter ok');

// 17. Reference ("level here") and forward choice.
const qTilted = M.qmul(M.qaxis([0, 0, 1], 0.7), M.qmul(M.qaxis([1, 0, 0], 0.3), M.qaxis([0, 1, 0], -0.2)));   // board mounted crooked
let rf = M.makeRef(qTilted, 0), v0 = M.eulerDeg(M.attitudeView(qTilted, rf));
for (const k of ['roll', 'pitch', 'yaw']) near(v0[k], 0, 1e-6, 'level at the reference: ' + k);
// tipping the board's front down from there shows as nose down
let qn = M.qmul(M.qmul(qTilted, M.qconj(rf.tilt)), M.qmul(M.qaxis([0, 1, 0], 15 * D2R), rf.tilt));
near(M.eulerDeg(M.attitudeView(qn, rf)).pitch, -15, 1e-6, 'front down reads nose down');
// flat board whose front is its +y side: with one quarter turn, rolling about body x reads as pitch, not roll
const q0 = M.qaxis([0, 0, 1], 0.4); rf = M.makeRef(q0, 1);
const vq = M.eulerDeg(M.attitudeView(M.qmul(q0, M.qaxis([1, 0, 0], 20 * D2R)), rf));
near(Math.abs(vq.pitch), 20, 1e-6, 'turned: body x roll is model pitch'); near(vq.roll, 0, 1e-6, 'turned: no model roll');
// a saved up vector gives the same reference as one made in place
const refS = M.makeRef(qTilted, 0, M.makeRef(qTilted, 0).up.slice());
near(M.eulerDeg(M.attitudeView(qTilted, refS)).roll, 0, 1e-6, 'saved reference');
assert.deepStrictEqual(M.parseMount('{"up":[0,0.2,0.98],"turn":5}'), { up: [0, 0.2, 0.98], turn: 1 });
assert.deepStrictEqual(M.parseMount('{"up":[0,0,1],"turn":-1}'), { up: [0, 0, 1], turn: 3 });
for (const bad of [null, '', 'not json', 'null', '{}', '{"up":[0,0]}', '{"up":[0,0,"1"]}', '{"up":[0,0,0.05]}', '{"up":[0,0,1e999]}'])
  assert.strictEqual(M.parseMount(bad), null, 'rejects ' + bad);
console.log('attitude reference ok');

// 18. Processor keeps orientation per HOP; after a gap, tilt re-settles and heading is kept.
const PA = M.makeProcessor(20000); PA.thr = 99;
for (let s = 0; s < 3000; s++) { const g = rollG(0); PA.add(s, g[0], g[1], g[2], 0, 0, 90 * (s < 1125 ? 1 : 0)); }
near(M.eulerDeg(PA.attAt(2999)).yaw, 90, 0.5, 'stored orientation');
near(M.eulerDeg(PA.attAt(500)).yaw, 90 * 480 / 1125, 0.5, 'orientation looked up mid-turn');
assert.strictEqual(PA.attAt(5000), null);
assert.strictEqual(PA.attAt(3400), null, 'no orientation inside a gap more than 8 columns from the last stored one');
for (let s = 3500; s < 4700; s++) { const g = rollG(20); PA.add(s, g[0], g[1], g[2], 0, 0, 0); }   // gap, then the board is rolled
eu = M.eulerDeg(PA.attAt(4699)); near(eu.roll, 20, 0.5, 'tilt after gap'); near(eu.yaw, 90, 2, 'heading kept over gap');
console.log('processor attitude ok');

// 19. Mesh and projection.
for (const kind of ['buggy', 'plane']) {
  const mesh = M.buildMesh(kind), cam = M.makeCamera(300, 220, [-3, -2.2, 1.7], [0, 0, -0.1]);
  for (const pt of mesh.parts) for (const f of pt.faces) {
    assert.ok(Math.abs(Math.hypot(...f.n) - 1) < 1e-9, kind + ' unit normal');
    assert.ok((f.c[0] - pt.c[0]) * f.n[0] + (f.c[1] - pt.c[1]) * f.n[1] + (f.c[2] - pt.c[2]) * f.n[2] > 0, kind + ' normal points outward');
    for (const p of f.p) assert.ok(Math.abs((p[0] - f.p[0][0]) * f.n[0] + (p[1] - f.p[0][1]) * f.n[1] + (p[2] - f.p[0][2]) * f.n[2]) < 1e-9, kind + ' planar face');
  }
  const total = mesh.parts.reduce((n, pt) => n + pt.faces.length, 0), vis = M.projectMesh(mesh, [1, 0, 0, 0], cam);
  assert.ok(vis.length > 0.25 * total && vis.length < 0.75 * total, kind + ' back faces culled: ' + vis.length + ' of ' + total);
  for (const v of vis) for (const [x, y] of v.pts) assert.ok(x > 0 && x < 300 && y > 0 && y < 220, kind + ' on screen: ' + x + ',' + y);
  // upside down, the camera sees the underside (the visible set changes)
  const flip = M.projectMesh(mesh, M.qaxis([1, 0, 0], Math.PI), cam), sig = fs => fs.map(f => f.rgb.join() + '@' + f.pts.map(p => p.map(Math.round).join()).join()).sort().join(';');
  assert.ok(flip.length > 0.25 * total, kind + ' flipped still drawn');
  assert.notStrictEqual(sig(flip), sig(vis), kind + ' flipped shows different faces');
  const PE = M.makeProcessor(M.BLK); PE.thr = 99; for (let s = 0; s < 3 * M.BLK; s++) PE.add(s, 0, 0, 1, 0, 0, 0);
  assert.strictEqual(PE.attAt(PE.oldest() - 1), null, 'no orientation for evicted samples');
  const sh = M.meshShadow(mesh, [1, 0, 0, 0]);
  assert.ok(sh.length >= 4 && sh.every(p => p[2] === mesh.ground), kind + ' shadow on the ground');
}
assert.deepStrictEqual(M.hull2d([[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 0.5]]), [[0, 0], [2, 0], [2, 2], [0, 2]]);
console.log('mesh + projection ok');

// 20. Compass (TD-36).
const FIELD_W = [20, 0, -40], FMAG = Math.hypot(...FIELD_W);              // uT in the world: north and down
const matv = (R, v) => [0, 1, 2].map(i => R[i][0] * v[0] + R[i][1] * v[1] + R[i][2] * v[2]);
const transpose = R => [0, 1, 2].map(i => [0, 1, 2].map(j => R[j][i]));
// A board tumbled about all three axes for 30 s; the sensor's axes are S applied to the board's, with soft-iron
// scale k, a hard-iron offset and noise. Log entries are taken every HOP samples, as the processor does.
// Like the real AK09916: a new reading every 10 ms (held between), taken ~5 ms late, with 1 uT of noise
// (uniform +-1.7) on 0.15 uT steps. The first version of the axis check failed on noise like this.
function tumbleLog(S, k, off, secs, axes) {
  let q = [1, 0, 0, 0], r = 99, held = null; const rnd = () => (r = (r * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5, log = [], qs = [];
  for (let s = 0; s < secs * 1125; s++) {
    const t = s / 1125, w = [2.6 * Math.sin(1.4 * t), 2.2 * Math.sin(0.86 * t + 1), 3 * Math.sin(0.62 * t + 2)].map((v, i) => axes[i] ? v : 0);
    qs.push(q);
    if (s % 11 === 0 && s >= 6) {
      const mb = M.qrot(M.qconj(qs[s - 6]), FIELD_W);
      held = matv(S, mb).map((v, i) => Math.round((v * k[i] + off[i] + 3.4 * rnd()) / M.MAG_UT) * M.MAG_UT);
    }
    if (s % M.HOP === 0 && held) log.push({ seq: s, m: held, w: w.map(v => v / D2R) });
    const dq = M.qmul(q, [0, w[0], w[1], w[2]]); q = M.qnorm(q.map((v, i) => v + 0.5 / 1125 * dq[i]));
  }
  return log;
}
for (const S of [[[1, 0, 0], [0, -1, 0], [0, 0, -1]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]]]) {
  const cal = M.magCalibrate(tumbleLog(S, [1.05, 0.97, 1.0], [35, -20, 12], 30, [1, 1, 1]), 1125);
  assert.ok(!cal.error, 'calibrated: ' + cal.error);
  assert.deepStrictEqual(cal.rot, transpose(S), 'axis rotation found');
  [35, -20, 12].forEach((o, i) => near(cal.off[i], o, 1, 'hard-iron offset ' + i));
  near(cal.field, FMAG * (1.05 + 0.97 + 1) / 3, 1, 'field strength');
  near(cal.scale[0] / cal.scale[1], 0.97 / 1.05, 0.03, 'soft-iron scale');
  const ok = M.parseMagCal(JSON.stringify(cal)); assert.ok(ok && ok.field === cal.field, 'calibration survives storage');
}
assert.ok(M.magCalibrate(tumbleLog([[1, 0, 0], [0, 1, 0], [0, 0, 1]], [1, 1, 1], [0, 0, 0], 30, [0, 0, 1]), 1125).error, 'turning about one axis only is refused');
assert.ok(/too few/.test(M.magCalibrate([], 1125).error));
assert.ok(/not the Earth/.test(M.magCalibrate(tumbleLog([[1, 0, 0], [0, -1, 0], [0, 0, -1]], [3.5, 3.5, 3.5], [0, 0, 0], 30, [1, 1, 1]), 1125).error || ''), 'a 156 uT field is refused');
assert.ok(/distorted/.test(M.magCalibrate(tumbleLog([[1, 0, 0], [0, -1, 0], [0, 0, -1]], [1.8, 0.8, 1], [0, 0, 0], 30, [1, 1, 1]), 1125).error || ''), 'badly unequal axes are refused');
for (const bad of [null, 'x', '{}', '{"off":[0,0,0],"scale":[1,1,1],"field":40,"rot":[[1,0,0],[0,1,0],[0,0,-1]]}', '{"off":[0,0],"scale":[1,1,1],"field":40,"rot":[[1,0,0],[0,1,0],[0,0,1]]}'])
  assert.strictEqual(M.parseMagCal(bad), null, 'rejects ' + bad);
assert.strictEqual(M.AXIS_ROTS.length, 24);
// A real 30 s hand tumble on the board. Its magnetometer reads the board's (x, -y, -z). Over one HOP the noise
// hid that (the first version failed here); over the calibration window it is clear.
const TUM = JSON.parse(fs.readFileSync(__dirname + '/fixtures/tumble-cal.json', 'utf8'));
const tumLog = TUM.seq.map((sq, i) => ({ seq: sq, m: TUM.m[i], w: TUM.w[i] }));
const calT = M.magCalibrate(tumLog, TUM.fs);
assert.ok(!calT.error, 'real tumble calibrates: ' + calT.error);
assert.deepStrictEqual(calT.rot, [[1, 0, 0], [0, -1, 0], [0, 0, -1]]);
assert.ok(calT.field > 25 && calT.field < 35 && calT.rms < 0.05, 'real field ' + calT.field + ', fit ' + calT.rms);
assert.ok(/could not match/.test(M.magCalibrate(tumLog, TUM.fs, 0.001).error || ''), 'a one-HOP window cannot tell the axes apart on real data');
console.log('compass calibration ok');
// heading: snaps to the field, follows a turn, ignores a disturbed field
const ID = { off: [0, 0, 0], scale: [1, 1, 1], rot: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], field: FMAG };
const mAtYaw = deg => M.qrot(M.qconj(M.qaxis([0, 0, 1], deg * D2R)), FIELD_W);     // field in board axes, nose deg left of north
A = M.makeAttitude(); runAtt(A, 10, () => rollG(0), () => [0, 0, 0]);
A.magUpdate(mAtYaw(60), 32 / 1125, FMAG); near(M.eulerDeg(A.q).yaw, 60, 0.01, 'heading snaps to the compass');
for (let i = 0; i < 1125; i++) { A.update(0, 0, 1, 0, 0, 90, 1 / 1125); if (i % 32 === 31) A.magUpdate(mAtYaw(60 + 90 * (i + 1) / 1125), 32 / 1125, FMAG); }
near(M.eulerDeg(A.q).yaw, 150, 1, 'heading follows a turn');
const yk = M.eulerDeg(A.q).yaw;
for (let i = 0; i < 200; i++) A.magUpdate(mAtYaw(0).map(v => 2 * v), 32 / 1125, FMAG);
near(M.eulerDeg(A.q).yaw, yk, 1e-9, 'a field twice as strong is ignored');
A.magUpdate(mAtYaw(150), 32 / 1125, FMAG); assert.ok(A.magUsed, 'used again once the field is normal');
const yv = M.eulerDeg(A.q).yaw; A.magUpdate(M.qrot(M.qconj(A.q), [0.5, 0, -FMAG]).map(v => v * FMAG / Math.hypot(0.5, FMAG)), 32 / 1125, FMAG);
assert.ok(!A.magUsed && M.eulerDeg(A.q).yaw === yv, 'a nearly vertical field leaves heading alone');
// gyro drift is pulled out: a 2 deg/s heading error from the gyro settles near the compass, not 60 deg off
A = M.makeAttitude(); runAtt(A, 10, () => rollG(0), () => [0, 0, 0]); A.magUpdate(mAtYaw(0), 32 / 1125, FMAG);
for (let i = 0; i < 30 * 1125; i++) { A.update(0, 0, 1, 0.3, 0.2, 2 + 0.3 * Math.sin(i), 1 / 1125); if (i % 32 === 31) A.magUpdate(mAtYaw(0), 32 / 1125, FMAG); }
near(M.eulerDeg(A.q).yaw, 0, 5, 'compass holds heading against gyro drift');
assert.strictEqual(M.bearingOf(M.qaxis([0, 0, 1], -90 * D2R)), 90, 'nose right of north is east');
assert.strictEqual(M.bearingOf(M.qaxis([0, 0, 1], 30 * D2R)), 330);
console.log('compass heading ok');
// processor: the demo board (sensor axes x,-y,-z with an offset) with the matching calibration reads north throughout
const PD = M.makeProcessor(30000); PD.thr = 99;
PD.magCal = { off: M.DEMO_MAG_OFF, scale: [1, 1, 1], rot: [[1, 0, 0], [0, -1, 0], [0, 0, -1]], field: Math.hypot(...M.DEMO_FIELD) };
seed = 4242; const gD = M.makeDemo(lcg), dD = gD(20000);
PD.addFrame({ seq: 0 }, dD, 20000, dD.mag);
assert.ok(PD.att.magInit, 'compass in use');
for (const s of [5000, 10000, 15000, 19968]) near(M.eulerDeg(PD.attAt(s)).yaw, 0, 3, 'demo heading north at ' + s);
assert.deepStrictEqual(PD.magAt(19968 / M.HOP), Array.from(dD.mag.subarray(19968 * 3, 19968 * 3 + 3)), 'raw reading kept per HOP');
// session round trip with the magnetometer block: replay reproduces the orientation exactly
const fileD = concat(M.encodeSession(PD)), decD = M.decodeSession(fileD);
assert.ok(decD.mag && decD.mag.cols.length === Math.floor(19999 / M.HOP) + 1, 'magnetometer block: ' + (decD.mag && decD.mag.cols.length));
assert.deepStrictEqual(decD.meta.magCal, PD.magCal);
const PDR = M.makeProcessor(M.sessionSpan(decD)); for (const _ of M.replaySteps(decD, PDR, 5000)) {}
for (const s of [3200, 12000, 19968]) assert.deepStrictEqual(PDR.attAt(s), PD.attAt(s), 'replayed orientation at ' + s);
assert.throws(() => M.decodeSession(fileD.slice(0, fileD.byteLength - 4)), /truncated/);
// a bad magnetometer block count or hop is refused
function withMeta(file, patch) {
  const dv = new DataView(file), jl = dv.getUint32(8, true), meta = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 12, jl)));
  patch(meta);
  const j = new TextEncoder().encode(JSON.stringify(meta)), head = new Uint8Array(12); head.set(new Uint8Array(file, 0, 12)); new DataView(head.buffer).setUint32(8, j.length, true);
  return concat([head.buffer, j, new Uint8Array(j.length % 2), new Uint8Array(file, 12 + jl + (jl % 2))]);
}
assert.strictEqual(M.decodeSession(withMeta(fileD, () => {})).mag.cols.length, decD.mag.cols.length, 'patching helper keeps the file valid');
for (const [what, patch] of [['negative count', m => { m.mag.n = -1; }], ['fractional count', m => { m.mag.n = 1.5; }], ['other hop', m => { m.mag.hop = 16; }]])
  assert.throws(() => M.decodeSession(withMeta(fileD, patch)), /magnetometer block|hop/, what + ' refused');
// a file's calibration is checked like a saved one
const decBad = M.decodeSession(fileD); decBad.meta.magCal = { off: [0, 0], scale: 'x' };
const PBad = M.makeProcessor(M.sessionSpan(decBad)); for (const _ of M.replaySteps(decBad, PBad, 1e9)) {}
assert.strictEqual(PBad.magCal, null, 'malformed calibration in a file is ignored');
const fileN = concat(M.encodeSession(PF)); assert.strictEqual(M.decodeSession(fileN).mag, null, 'no block without readings');
console.log('compass processor + session ok');
