# TODO — critical

- [ ] TD-2 Subscribe the IMU and HTTP tasks to the task watchdog (`esp_task_wdt_add`), and feed it in their loops, so a hung task reboots the board instead of going quiet. Check by blocking a task on purpose in a test build.
- [ ] TD-8 Show health in `/status` and on the page: last reset reason, and a count of samples a stream skipped because its reader fell behind the ring.
- [ ] TD-6 Page reconnect backs off from 0.5 s to 5 s while the board is unreachable, and resets once it's live.
- [ ] TD-7 Re-anchor the page's wall clock from `/status` every 30 s instead of once per connection, so bump times stay within 0.1 s over hours.
- [ ] TD-12 Pin the PlatformIO platform to the version known to build and run (currently unpinned `espressif32`).
- [ ] TD-13 README privacy note: the sensor picks up voice-band vibration, so saved sessions can contain it.
- [ ] TD-10 Soak test script (`tools/soak.sh`): 1 h with two streams and periodic `/csv?s=90` pulls. Fails if uptime resets, if the stream has sequence gaps, or if overflow or I2C counters rise.
