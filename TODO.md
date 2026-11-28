# imubump — TODO

<!-- next-td: 35 -->

> TD ids are append-only: never delete, rewrite, renumber or merge them. Close with `[x]`, or move to
> `TODO_DEFERRED.md` with a reason. Reordering and moves between tiers are fine.

**Last updated:** 2026-11-28. Seeded from the first design review (`design_goals.md` → Operational
concerns), the first code review's skipped findings, and feature ideas so far. 2026-11-28: a code
read-through added TD-28 to TD-34, pinned the open choices in TD-1.2 to TD-1.6, and replaced TD-4 with TD-31.

## Files

1. **[TODO_CRITICAL.md](TODO_CRITICAL.md)**: robustness gaps that can lose data or hang the board, plus cheap fixes the review found
2. **[TODO_BACKLOG.md](TODO_BACKLOG.md)**: features and cleanups
3. **[TODO_SCRAPS.md](TODO_SCRAPS.md)**: leftover leaf items from mostly-done TDs
4. **[TODO_DEFERRED.md](TODO_DEFERRED.md)**: waiting on a condition, each with its reopen trigger

Completed: `DONE.md`.

## What "done" means

- A page change ships with a test in `test/pure.test.js` for any logic outside the DOM.
- A firmware helper ships in `include/web_util.h` with a host test in `test/native/`.
- Firmware that only runs on hardware is flashed and checked: serial log plus `/status`,
  with no new resets, overflows or I2C errors.
- A firmware item that is coded, host-tested and builds, but has not been flashed (no board to hand),
  stays `[ ]` with `(coded <date>, awaiting flash)` appended. Only a hardware check closes it.
- `pio run` builds with no warnings from `src/`.
- Nothing employer- or site-specific goes into tracked files. That belongs in the gitignored `private/`.
