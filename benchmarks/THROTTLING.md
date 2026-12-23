# Milestone 4 — movement preview comparison and decision

## What changed

The browser updates the local card and its arrows for every pointer move. Only outgoing `drag.preview` messages pass through `PreviewThrottle`. Suppressing a preview before transmission saves the sender's upload and all of the server's corresponding fan-out. Debouncing until the pointer stops would leave observers without progress during continuous movement.

A grant during a live drag sends the latest position immediately. The next permitted send is based on the monotonic time of the actual send. Early timer callbacks recheck the deadline. While waiting, a single timer retains the newest point without postponing that deadline. Returning to the last transmitted position needs no repeat. Zero disables the time limit.

Releasing discards the timer and sends the exact final position immediately. A release before the grant sends only the drop on approval. Each drag gets a new throttle. Cancellation, ownership loss, deletion, snapshot replacement, disconnect and disposal clear its state. No changes were made to the protocol, server lease, non-movement operations or room boundaries.

## Reproduction

Use the dependencies and compatible Playwright browsers described in [the 4A baseline](BASELINE.md). Run these jobs separately. No dev server is needed.

```sh
npm run bench:compare
npm run bench:browser:compare
```

The default controlled run takes about five minutes. To shorten a smoke test, set `TRIALS=1 SECONDS_PER_TRIAL=1 WARMUP_SECONDS=0.25`. The browser comparison accepts `TRIALS`, `STEPS` and optionally `ENGINE`. The browser job builds each variant in a temporary directory and removes it after use. The regular build uses the 33 ms production default. Results include per-trial JSON in the ignored `benchmarks/results/` directory.

`npm run bench:server` retains the raw generator for server checks. It does not measure client throttling. `npm run bench:browser` measures only the default setting.

## How to read the measurements

The controlled run uses actual loopback WebSockets, the normal room handler and one production throttle per simulated owner. Each scenario uses three fresh-room trials per interval, 0.5 seconds of warm-up and two seconds of measurement per trial. The throttle resets after warm-up. The first measured input sends immediately. All owners follow the same deterministic 4A path on independent components. The input schedule uses the target rate regardless of interval, skips missed slots and measures elapsed time. Input and send rates are per owner. Counts and bytes sum the three trials.

The latest generated point supplies the final drop even if it never became a preview. Each trial checks every participant's commit for every drag. Suppressed inputs equal generated minus sent. Expected deliveries equal sent times (room size minus one). A delivery missing after all commits is a failure. Payload bytes include preview JSON only, excluding WebSocket framing, transport overhead, setup and drops.

Latency runs from actual transmission to the observer callback using the drag UUID and unique x coordinate, with y, component and recipient checks. It excludes waiting inside the throttle. The observer gap is the time between consecutive received previews for the same observer and drag. It measures update cadence, not input age. Mean and nearest-rank p95 pool individual samples within a scenario, excluding intervals across trials. Reductions use 100 × (1 − sent / corresponding 0 ms sent), measured in this run. Small differences in generated inputs can affect this ratio.

The browser runs use the production frontend with the interval set at build time. Each engine and interval uses one discarded warm-up and three fresh two-context trials. Each trial waits for the grant and moves 240 × 80 canvas units in 120 Playwright steps. Pressed pointer moves are counted in the page. Playwright observes frames in both directions. Totals and reductions include the initial grant preview. Preview Hz excludes the initial preview because movement timing starts after the grant. Observer gaps include the first grant-to-movement gap and use Playwright callback times, which can include automation overhead.

## Controlled results

Measured 2026-12-22 on Apple M5, Darwin 27.3.0 arm64, Node v26.15.1. The application baseline was `dabbda4`. All 120 measured trials passed the final-position check. All times in the last two columns are mean / p95 in milliseconds.

| Room | Owners | Target Hz | ms | Input Hz | Sent Hz | Inputs | Suppressed | Sent | Saved | Expected / received | In / out bytes | Latency | Gap |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 60 | 0 | 59.98 | 59.98 | 360 | 0 | 360 | 0.0% | 360 / 360 | 51477 / 51477 | 0.414 / 0.659 | 16.67 / 17.67 |
| 2 | 1 | 60 | 16 | 59.97 | 59.97 | 360 | 0 | 360 | 0.0% | 360 / 360 | 51477 / 51477 | 0.301 / 0.421 | 16.72 / 17.48 |
| 2 | 1 | 60 | 33 | 59.98 | 29.49 | 360 | 183 | 177 | 50.8% | 177 / 177 | 25244 / 25244 | 0.439 / 0.930 | 34.04 / 35.21 |
| 2 | 1 | 60 | 50 | 59.98 | 19.99 | 360 | 240 | 120 | 66.7% | 120 / 120 | 17165 / 17165 | 0.337 / 0.491 | 51.12 / 52.10 |
| 2 | 1 | 120 | 0 | 119.95 | 119.95 | 720 | 0 | 720 | 0.0% | 720 / 720 | 103740 / 103740 | 0.268 / 0.388 | 8.34 / 9.32 |
| 2 | 1 | 120 | 16 | 119.94 | 60.30 | 720 | 358 | 362 | 49.7% | 362 / 362 | 52064 / 52064 | 0.318 / 0.499 | 16.67 / 17.45 |
| 2 | 1 | 120 | 33 | 119.97 | 29.99 | 720 | 540 | 180 | 75.0% | 180 / 180 | 25786 / 25786 | 0.428 / 0.616 | 33.67 / 34.60 |
| 2 | 1 | 120 | 50 | 119.97 | 19.99 | 720 | 600 | 120 | 83.3% | 120 / 120 | 17240 / 17240 | 0.456 / 0.590 | 50.91 / 52.12 |
| 5 | 1 | 60 | 0 | 59.98 | 59.98 | 360 | 0 | 360 | 0.0% | 1440 / 1440 | 51477 / 205908 | 0.459 / 0.725 | 16.67 / 17.75 |
| 5 | 1 | 60 | 16 | 59.97 | 58.97 | 360 | 6 | 354 | 1.7% | 1416 / 1416 | 50626 / 202504 | 0.513 / 0.788 | 17.01 / 17.90 |
| 5 | 1 | 60 | 33 | 59.98 | 29.49 | 360 | 183 | 177 | 50.8% | 708 / 708 | 25183 / 100732 | 0.564 / 0.854 | 34.17 / 35.24 |
| 5 | 1 | 60 | 50 | 59.99 | 20.00 | 360 | 240 | 120 | 66.7% | 480 / 480 | 17152 / 68608 | 0.601 / 0.921 | 51.07 / 52.18 |
| 5 | 1 | 120 | 0 | 119.95 | 119.95 | 720 | 0 | 720 | 0.0% | 2880 / 2880 | 103740 / 414960 | 0.304 / 0.482 | 8.34 / 9.39 |
| 5 | 1 | 120 | 16 | 119.96 | 60.15 | 720 | 359 | 361 | 49.9% | 1444 / 1444 | 51926 / 207704 | 0.440 / 0.630 | 16.67 / 17.59 |
| 5 | 1 | 120 | 33 | 119.79 | 29.99 | 719 | 539 | 180 | 75.0% | 720 / 720 | 25876 / 103504 | 0.490 / 0.637 | 33.81 / 34.71 |
| 5 | 1 | 120 | 50 | 119.80 | 19.99 | 719 | 599 | 120 | 83.3% | 480 / 480 | 17249 / 68996 | 0.481 / 0.652 | 50.77 / 51.78 |
| 10 | 1 | 60 | 0 | 59.97 | 59.97 | 360 | 0 | 360 | 0.0% | 3240 / 3240 | 51477 / 463293 | 0.531 / 0.780 | 16.67 / 17.80 |
| 10 | 1 | 60 | 16 | 60.00 | 58.66 | 360 | 8 | 352 | 2.2% | 3168 / 3168 | 50311 / 452799 | 0.563 / 0.844 | 17.13 / 17.98 |
| 10 | 1 | 60 | 33 | 59.99 | 29.49 | 360 | 183 | 177 | 50.8% | 1593 / 1593 | 25234 / 227106 | 0.576 / 0.872 | 34.17 / 35.07 |
| 10 | 1 | 60 | 50 | 59.98 | 19.83 | 360 | 241 | 119 | 66.9% | 1071 / 1071 | 17013 / 153117 | 0.617 / 0.884 | 51.28 / 52.23 |
| 10 | 1 | 120 | 0 | 119.95 | 119.95 | 720 | 0 | 720 | 0.0% | 6480 / 6480 | 103740 / 933660 | 0.420 / 0.648 | 8.34 / 9.51 |
| 10 | 1 | 120 | 16 | 119.77 | 60.13 | 719 | 358 | 361 | 49.9% | 3249 / 3249 | 51899 / 467091 | 0.534 / 0.741 | 16.71 / 17.59 |
| 10 | 1 | 120 | 33 | 119.96 | 29.99 | 720 | 540 | 180 | 75.0% | 1620 / 1620 | 25841 / 232569 | 0.636 / 0.828 | 33.76 / 34.74 |
| 10 | 1 | 120 | 50 | 119.96 | 19.99 | 720 | 600 | 120 | 83.3% | 1080 / 1080 | 17247 / 155223 | 0.622 / 0.818 | 50.91 / 51.94 |
| 25 | 1 | 60 | 0 | 59.98 | 59.98 | 360 | 0 | 360 | 0.0% | 8640 / 8640 | 51477 / 1235448 | 0.914 / 1.361 | 16.68 / 17.58 |
| 25 | 1 | 60 | 16 | 59.97 | 59.47 | 360 | 3 | 357 | 0.8% | 8568 / 8568 | 51049 / 1225176 | 0.927 / 1.429 | 16.86 / 17.94 |
| 25 | 1 | 60 | 33 | 59.99 | 29.50 | 360 | 183 | 177 | 50.8% | 4248 / 4248 | 25182 / 604368 | 0.922 / 1.464 | 34.13 / 35.24 |
| 25 | 1 | 60 | 50 | 59.97 | 19.99 | 360 | 240 | 120 | 66.7% | 2880 / 2880 | 17152 / 411648 | 1.173 / 2.005 | 51.15 / 52.90 |
| 25 | 1 | 120 | 0 | 119.92 | 119.92 | 720 | 0 | 720 | 0.0% | 17280 / 17280 | 103740 / 2489760 | 1.008 / 1.986 | 8.33 / 10.42 |
| 25 | 1 | 120 | 16 | 119.94 | 59.64 | 720 | 362 | 358 | 50.3% | 8592 / 8592 | 51498 / 1235952 | 0.975 / 1.530 | 16.82 / 17.82 |
| 25 | 1 | 120 | 33 | 119.97 | 29.66 | 720 | 542 | 178 | 75.3% | 4272 / 4272 | 25571 / 613704 | 1.170 / 1.993 | 33.87 / 35.17 |
| 25 | 1 | 120 | 50 | 119.95 | 19.99 | 720 | 600 | 120 | 83.3% | 2880 / 2880 | 17281 / 414744 | 1.129 / 1.848 | 50.76 / 52.05 |
| 10 | 3 | 60 | 0 | 59.98 | 59.98 | 1080 | 0 | 1080 | 0.0% | 9720 / 9720 | 154905 / 1394145 | 1.235 / 2.794 | 16.66 / 18.62 |
| 10 | 3 | 60 | 16 | 59.98 | 59.37 | 1080 | 11 | 1069 | 1.0% | 9621 / 9621 | 153339 / 1380051 | 0.800 / 1.313 | 16.85 / 17.98 |
| 10 | 3 | 60 | 33 | 59.99 | 29.49 | 1080 | 549 | 531 | 50.8% | 4779 / 4779 | 76002 / 684018 | 1.016 / 1.826 | 34.11 / 35.51 |
| 10 | 3 | 60 | 50 | 59.98 | 19.99 | 1080 | 720 | 360 | 66.7% | 3240 / 3240 | 51615 / 464535 | 1.010 / 2.017 | 51.06 / 52.34 |
| 10 | 3 | 120 | 0 | 119.96 | 119.96 | 2160 | 0 | 2160 | 0.0% | 19440 / 19440 | 312150 / 2809350 | 0.706 / 1.132 | 8.33 / 9.34 |
| 10 | 3 | 120 | 16 | 119.96 | 59.54 | 2160 | 1088 | 1072 | 50.4% | 9648 / 9648 | 154717 / 1392453 | 0.709 / 1.144 | 16.86 / 17.80 |
| 10 | 3 | 120 | 33 | 119.97 | 29.83 | 2160 | 1623 | 537 | 75.1% | 4833 / 4833 | 77464 / 697176 | 0.776 / 1.261 | 33.89 / 34.87 |
| 10 | 3 | 120 | 50 | 119.97 | 20.00 | 2160 | 1800 | 360 | 83.3% | 3240 / 3240 | 51953 / 467577 | 0.905 / 1.398 | 50.87 / 51.91 |

## Browser results

All 24 measured browser trials committed (240, 80) in both contexts. Seconds, moves and preview counts sum three trials per row.

| Engine | ms | Seconds | Moves | Input Hz | Preview Hz | Sent / received | Saved | Mean / p95 gap (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| firefox 162.0.1 | 0 | 6.042 | 360 | 59.58 | 59.58 | 363 / 363 | 0.0% | 16.99 / 18.31 |
| firefox 162.0.1 | 16 | 5.997 | 360 | 60.03 | 59.87 | 362 / 362 | 0.3% | 16.81 / 17.94 |
| firefox 162.0.1 | 33 | 5.998 | 360 | 60.02 | 30.18 | 184 / 184 | 49.3% | 33.25 / 34.33 |
| firefox 162.0.1 | 50 | 6.017 | 360 | 59.83 | 19.94 | 123 / 123 | 66.1% | 50.28 / 51.27 |
| chromium 161.0.8219.4 | 0 | 6.012 | 360 | 59.88 | 59.88 | 363 / 363 | 0.0% | 16.77 / 18.73 |
| chromium 161.0.8219.4 | 16 | 6.015 | 360 | 59.85 | 58.02 | 352 / 352 | 3.0% | 17.22 / 18.66 |
| chromium 161.0.8219.4 | 33 | 6.016 | 360 | 59.84 | 29.42 | 180 / 180 | 50.4% | 34.22 / 36.33 |
| chromium 161.0.8219.4 | 50 | 6.003 | 360 | 59.97 | 19.49 | 120 / 120 | 66.9% | 51.40 / 53.59 |

## Findings and limits

Every one of the 155,349 expected controlled deliveries arrived. All browser sends also matched observer counts. A few controlled trials generated fewer inputs than scheduled because the generator skips missed deadlines. The tables distinguish these cases from deliberate suppression and delivery loss.

At 120 Hz in the 25-person room, 33 ms reduced previews from 720 to 178 and outgoing payload from 2,489,760 to 613,704 bytes. Observer p95 gaps increased from 10.42 to 35.17 ms while p95 transmission latency stayed around 2 ms. Measuring transmission latency alone would miss the main cost of throttling.

## Milestone 4C decision

**Milestone 4 is complete. StackSketch uses 33 ms as the production default.** The comparison scripts retain 0, 16, 33 and 50 ms variants without adding a user-facing setting.

At about 60 pointer moves per second, the 16 ms interval was close to the input period. It reduced preview counts by only 0.3% in Firefox and 3.0% in Chromium. At 33 ms the reductions reached 49.3% and 50.4%, with p95 observer gaps of 34.33 and 36.33 ms respectively. Moving to 50 ms saved more traffic (66.1% and 66.9%), but increased those gaps to 51.27 and 53.59 ms. We chose 33 ms to halve browser preview traffic while keeping remote positions updated about 30 times per second.

Delivery latency measures the time from transmission to receipt. The observer update gap measures the time between successive receipts for the same drag. Throttling can increase the gap even when delivery latency stays low because the sender waits between previews.

The tester reported no noticeable degradation in perceived movement smoothness during informal local Firefox testing at 33 ms. This observation supports the choice for that setup. It was not a formal usability study and does not establish how movement feels on other devices or networks.

### Measurement limits

The load generator, room handler and observers share one Node event loop. Results depend on host scheduling, timer granularity, fixed interval order and short sample windows. Loopback excludes WAN delay and real congestion. Playwright does not reproduce device polling, physical mouse input or a person's perception of motion. Browser trials achieved about 60 Hz. Only the controlled generator exercised 120 Hz. Neither gap nor latency measures on-screen paint delay or exact waiting time from input to transmission.
