# TODO — critical

- [ ] TD-10 Soak test script (`tools/soak.sh`): 1 h with two streams and periodic `/csv?s=90` pulls. Fails if uptime resets, if the stream has sequence gaps, or if overflow or I2C counters rise.
  - [x] TD-10.1 `tools/soak.js` (node, reuses the page's frame parser; `--streams` for when a viewer holds a slot). 3 min trial passed 2026-11-26.
  - [ ] TD-10.2 A full 1 h soak passes on the committed firmware (design goal G1).
