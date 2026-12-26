# Startup and worker memory

These are local measurements from one Linux x64 cloud machine with Node 24.22.3. Both versions used fresh synthetic data, an ephemeral loopback port and a scripted engine. The comparison used 1.2.0 (`dacae47`) and the 2.0 implementation at `b23f3b1`.

## Opening 1,075 sessions

The fixture has 64 messages per session and 455,822,485 bytes of transcript JSON. Each version opens a new companion four times in one Node process, requesting garbage collection before each open. The first open starts with 1.x files. The benchmark waits for 2.0 to finish importing them before measuring the three subsequent opens. No caches were manually dropped.

| Elapsed from creation | 1.2.0 | 2.0 |
| --- | ---: | ---: |
| First listen | 686 ms | 88 ms |
| First state received in full | 768 ms | 155 ms |
| Subsequent listen, median | 566 ms | 28 ms |
| Subsequent state, median | 613 ms | 51 ms |
| Subsequent state, all three | 676, 613, 564 ms | 80, 51, 50 ms |

Listening includes opening the store and binding the HTTP server. State includes the sidebar and the selected session via `/api/state?session=s1&since=&store=`. The script defers engine warm-up and background work until after the first response. Neither measurement includes browser rendering, SDK installation, complete migration or search indexing. The size of the session list still matters. The server no longer needs to read every transcript before it can listen.

## Concurrent sessions

The script starts 10 active synthetic turns and samples resident set size (RSS) from Linux `/proc` after 1, 5 and 10. Each sample follows a 500 ms wait and collection in the parent. The old version runs the agent fixture inline. The new version launches real host processes with scripted agents.

| Active sessions | 1.2.0 total | 2.0 parent | 2.0 parent and workers |
| ---: | ---: | ---: | ---: |
| 1 | 62 MiB | 75 MiB | 108 MiB |
| 5 | 72 MiB | 76 MiB | 239 MiB |
| 10 | 74 MiB | 78 MiB | 403 MiB |

Process isolation costs memory. The sum can double-count shared pages, and it omits the desktop window and real SDK, CLI, model and tool workloads. The watchdog samples each host's own RSS. It cannot guarantee a machine-wide memory ceiling for all child programs. See [session hosts](session-hosts.md).

## Reproduce

Use separate source directories with the dependencies for each revision. The script imports the companion in the current directory. Keep the 2.0 script available when measuring the old source. It generates and removes its own temporary directory. Allow several GB of free disk for migration and indexing.

```sh
# In the 2.0 source directory
node --expose-gc scripts/measure-companion.mjs
node --expose-gc scripts/measure-companion.mjs --memory

# In an extracted 1.2.0 source archive
node --expose-gc /path/to/2.0/scripts/measure-companion.mjs
node --expose-gc /path/to/2.0/scripts/measure-companion.mjs --memory --inline
```

## Saving one changed message

A separate Linux test with synthetic messages measured nine awaited saves of one session. After the initial save, each iteration appended one character to the last of 20,000 messages with 1,000 ASCII characters each. The median on Bun 1.4.4 fell from 77.74 ms to 3.65 ms. Node 24.22.3 went from 111.56 ms to 3.09 ms. The baseline was 6df7e6e. These single-machine measurements exclude the debounce delay and engine work.

The writer still compares every loaded position to detect nested changes and reordering. It shares unchanged text across snapshots and serializes only changed rows. The snapshots become current after SQLite commits. The behavior tests in `tests/store-incremental.test.mjs` cover a single changed message, in-place tool edits, reordering, restart and transaction rollback.

## End-of-turn file capture

On the same Linux machine, three unchanged turns in a temporary non-Git folder of 5,000 files (4 KiB each) took a median 2,115 ms at the end of the turn on 6df7e6e and 531 ms after the copy optimization, using Bun 1.4.4 and in-memory SQLite. The initial snapshot still copies every included file. At the end of a turn, the companion checks the contents and mode of each file up to 256 KiB before making a second copy. A matching file needs no second copy. Larger files and changed files use the regular capture path. These results depend on the filesystem and concurrent work. They do not measure time spent in the engine.
