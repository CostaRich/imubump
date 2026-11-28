# TODO — deferred

Each item says what reopens it.

- [ ] TD-22 Position or speed input from a host robot (odometry, GPS), to plot roughness against where it was. Reopens when there's a robot to read it from.
- [ ] TD-23 OTA firmware update with rollback. Reopens when a unit is mounted where USB can't reach.
- [ ] TD-24 NVS and flash encryption for stored WiFi credentials. Reopens when units leave the owner's hands.
- [ ] TD-25 Accelerometer calibration (bias, scale, cross-axis) and a recalibration schedule. Reopens when numbers are compared across units.
- [ ] TD-26 Thermal and environmental limits (enclosure, heat near motors, outdoor use). Reopens before such a mounting.
- [ ] TD-27 Rate limiting beyond the two-stream cap. Reopens when a non-browser client (script, dashboard) starts polling.
- [ ] TD-4 Per-device AP password derived from the MAC, printed on serial at boot and shown in the README as how to find it. The constant is kept only as a build flag override. Superseded 2026-11-28 by TD-31: the access point's BSSID comes from the same MAC and is broadcast, so a MAC-derived password can be computed by anyone in range. Does not reopen; closes with TD-31.
