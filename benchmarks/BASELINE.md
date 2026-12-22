# Milestone 4A — WebSocket movement baseline

Measured 2026-12-21 against application revision `75e170b` on Apple M5, Darwin 27.3.0 arm64, Node v26.15.1. No throttling. These are localhost observations, with no production capacity claim.

## Reproduce

Install from the lockfile with `npm ci`. Run the jobs separately on an otherwise idle machine. Neither needs a running development server.

```sh
npm run bench:server
npm run bench:browser
ENGINE=firefox npm run bench:browser
```

Both scripts print tables and write timestamped JSON under `benchmarks/results/` (ignored by Git). Keep those files for comparisons. Use the same machine, runtime, browser versions and settings for repeat runs. The browser script builds the current frontend and starts Vite preview with the normal room handler. It needs a compatible Playwright browser. Set `CHROME_PATH` for a local Chrome executable or `PLAYWRIGHT_BROWSERS_PATH` for a custom Playwright cache. This run used the cached engines. WebKit is also selectable with `ENGINE=webkit`.

Defaults are three measured trials per case. Override with `TRIALS` for either script. The server accepts `SECONDS_PER_TRIAL` (2) and `WARMUP_SECONDS` (0.5). The browser accepts `STEPS` (120). For example, `TRIALS=5 SECONDS_PER_TRIAL=10 npm run bench:server` extends the sample.

## Server measurements

Each trial uses a fresh room on an isolated loopback HTTP server with the production `attach` handler. Clients wait for snapshots and individual ownership grants. Each owner moves a different card along a 180-unit horizontal sweep with a sinusoidal vertical offset. The three-owner case sends in synchronised batches. Monotonic deadlines skip missed slots. Warm-up uses negative x coordinates and is excluded.

Rates use measured sending time. Counts and bytes sum three trials, about six seconds per row. Actual Hz is per owner. Every preview goes to all other participants, including anyone dragging another card. Expected deliveries equal sent previews multiplied by room size minus one. Deliveries/s counts observer callbacks divided by the sending window, including any deliveries drained before the commits. Each participant must receive every final commit at the sender's last position.

In and out are UTF-8 JSON preview payload bytes sent to the server and received by observers respectively. They exclude joins, grants, commits, heartbeats, WebSocket framing, masking keys, TCP/IP and any TLS overhead. These runs used plain loopback WebSockets.

Latency starts just before client send and ends at observer message callback entry on the same monotonic clock. A drag UUID and unique x coordinate identify each send. The benchmark also checks node, y, recipient identity and duplicate delivery. Mean and nearest-rank p95 pool individual deliveries across trials. They include loopback transport and event-loop scheduling. They exclude UI rendering.

| Room | Owners | Target Hz | Actual Hz | Sent | Expected | Received | Deliveries/s | In B | Out B | Mean ms | p95 ms | Drops |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---|
| 2 | 1 | 60 | 59.982 | 360 | 360 | 360 | 59.982 | 51477 | 51477 | 0.401 | 0.546 | Pass |
| 2 | 1 | 120 | 119.806 | 719 | 719 | 719 | 119.806 | 103585 | 103585 | 0.225 | 0.355 | Pass |
| 5 | 1 | 60 | 59.979 | 360 | 1440 | 1440 | 239.916 | 51477 | 205908 | 0.439 | 0.633 | Pass |
| 5 | 1 | 120 | 119.93 | 720 | 2880 | 2880 | 479.719 | 103740 | 414960 | 0.286 | 0.411 | Pass |
| 10 | 1 | 60 | 59.972 | 360 | 3240 | 3240 | 539.751 | 51477 | 463293 | 0.522 | 0.778 | Pass |
| 10 | 1 | 120 | 119.966 | 720 | 6480 | 6480 | 1079.694 | 103740 | 933660 | 0.432 | 0.634 | Pass |
| 25 | 1 | 60 | 59.985 | 360 | 8640 | 8640 | 1439.633 | 51477 | 1235448 | 0.819 | 1.31 | Pass |
| 25 | 1 | 120 | 119.628 | 718 | 17232 | 17232 | 2871.073 | 103454 | 2482896 | 0.713 | 1.118 | Pass |
| 10 | 3 | 60 | 59.974 | 1080 | 9720 | 9720 | 1619.3 | 154905 | 1394145 | 0.779 | 1.185 | Pass |
| 10 | 3 | 120 | 119.93 | 2160 | 19440 | 19440 | 3238.112 | 312150 | 2809350 | 0.679 | 0.93 | Pass |

All 70,151 expected deliveries arrived. Three target slots were missed across the single-owner 120 Hz trials. The achieved rate captures that difference. With 25 clients, each preview generated 24 deliveries. Three concurrent owners in a 10-person room produced roughly three times the deliveries of one owner at the same frequency.

## Browser measurements

Each headless engine runs one discarded warm-up drag followed by three fresh two-context trials. Playwright waits for ownership, then moves the pointer by (240, 80) at default zoom and releases it. Time spans the movement command through mouse-up, excluding grant and commit waits. A page listener counts pressed-button pointer moves. Playwright observes application WebSocket frames in both contexts. Sent includes the initial preview flushed on grant, before movement. Both commits must match the drag ID and expected coordinates.

| Engine | Trial | Seconds | Moves | Moves/s | Initial | Sent | Received | Final (x, y) |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| chromium 161.0.8219.4 | 1 | 2.007 | 120 | 59.78 | 1 | 121 | 121 | (240, 80) |
| chromium 161.0.8219.4 | 2 | 1.99 | 120 | 60.298 | 1 | 121 | 121 | (240, 80) |
| chromium 161.0.8219.4 | 3 | 2.009 | 120 | 59.744 | 1 | 121 | 121 | (240, 80) |
| firefox 162.0.1 | 1 | 1.995 | 120 | 60.138 | 1 | 121 | 121 | (240, 80) |
| firefox 162.0.1 | 2 | 1.995 | 120 | 60.139 | 1 | 121 | 121 | (240, 80) |
| firefox 162.0.1 | 3 | 2.063 | 120 | 58.177 | 1 | 121 | 121 | (240, 80) |

## Interpretation and next experiment

The browser sent one preview per movement plus one on grant. Playwright steps are synthetic. Engine scheduling, display cadence, automation transport and event coalescing can differ from physical input. More steps may lengthen the drag without increasing frequency. These trials reached about 60 moves/s and do not establish browser behaviour at 120 Hz.

The Node load generator and server share a process and event loop. Tracking, JSON parsing, timer resolution, fixed scenario order, OS load and short trials can bias the results. Several 120 Hz cases had lower latency than 60 Hz cases. The measurements do not establish a cause or a latency benefit from higher send rates. No WAN delay, packet loss, TLS, CPU saturation or rendering latency was measured.

For a future comparison, repeat the unmodified baseline alongside 16, 33 and 50 ms client preview intervals. Compare preview counts, bytes, observer update gaps, perceived smoothness and exact final drops. Test high-rate physical input separately. The raw ws generator bypasses frontend throttling, so use it to compare equivalent server loads and use browser trials to evaluate actual client changes. Keep drag ownership and final drops immediate.
