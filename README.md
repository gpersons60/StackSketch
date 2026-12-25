# StackSketch

[Open the live demo](https://stacksketch-production.up.railway.app/) · [View the benchmarks](benchmarks/THROTTLING.md) · [Run locally](#development)

StackSketch is a real-time architecture whiteboard. Share a room link to sketch how clients, servers, queues and databases communicate. Teammates can move different components at the same time and label the connections between them.

**Built with** TypeScript, React, React Flow, Node.js, WebSockets (`ws`) and Vite. The live demo runs on Railway.

## Try it in two windows

1. Open the demo, click **Copy link** and paste the full link into another window. Both windows should show **2 online**. Opening the base URL creates a separate room.
2. Add a database. Choose **Connect**, select the server and then the database, and label the connection `SQL`.
3. Drag the database in one window and watch the arrow follow it in the other.
4. To try a conflicting edit, start renaming the same component in both windows. Save one name first. The other window shows the accepted name and keeps your draft.

Anyone with the room link can edit. Use sample data only. Rooms live in memory and disappear after 30 minutes empty or when the process stops.

## How collaboration works

| Situation | Server and client behaviour |
| --- | --- |
| A participant joins | The server sends a full room snapshot. Subsequent edits travel as individual events. |
| Two people grab the same component | The server grants the first request temporary ownership. Other components remain available. |
| Two people rename the same item | The server checks the label revision on save. A stale save returns the current label so the author can resolve the conflict. |
| A participant disconnects | The client pauses editing, retries with exponential backoff and jitter, and replaces local state with a fresh snapshot before resuming. |

### Reducing WebSocket traffic during drags

Local movement follows every pointer event. The client sends the first preview immediately after the server grants ownership, then keeps only the latest pending position. Releasing the pointer cancels any queued preview and sends the exact final position.

In [local browser benchmarks](benchmarks/THROTTLING.md) at roughly 60 moves per second, a **33 ms** preview interval reduced preview message counts by **49.3% in Firefox** and **50.4% in Chromium** relative to the number of input moves. The 95th percentile gap between updates stayed below 37 ms in both browsers. At 50 ms, the gap exceeded 51 ms. These measurements cover local message delivery and exclude internet latency and rendering time.

## Development

Use Node.js 24.24.0 (pinned in `.node-version`) and npm. From the repository root run

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173/>. The development server runs Vite middleware and listens on loopback only.

## Testing

- Run `npm test` for room, drag preview, recovery and production server tests. Run `npm run build` to type-check and bundle the frontend.
- With the dev server running, run `npm run browser` in another terminal. Set CHROME_PATH to the Chrome or Chromium executable if it differs from /usr/bin/chromium. On macOS with Chrome installed, use `CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run browser`.
- With the corresponding Playwright engines installed, run `ENGINE=firefox npm run browser` and `ENGINE=webkit npm run browser`. Check Safari separately for long-label contrast and window switching.
- Drag different components simultaneously in two windows. Close one mid-drag and drop the other. Reload to verify that only the finished move was saved. A separate room should see neither edit.

## WebSocket benchmarks

- `npm run bench:server` runs the original raw WebSocket workload. It bypasses the client throttle.
- `npm run bench:compare` runs the same room matrix through the production preview throttle at 0, 16, 33 and 50 ms.
- `npm run bench:browser` builds and measures the default interval in Chromium. `npm run bench:browser:compare` builds all four variants and measures Firefox followed by Chromium. Set `ENGINE=firefox` or `ENGINE=chromium` to run one engine.

Run jobs separately. Each uses isolated local servers and writes ignored JSON under `benchmarks/results/`. See the [baseline](benchmarks/BASELINE.md) and [interval comparison](benchmarks/THROTTLING.md) for setup, results and limitations.

## Deployment

The [Railway demo](https://stacksketch-production.up.railway.app/) serves the frontend and WebSockets from one Node.js process. The [health endpoint](https://stacksketch-production.up.railway.app/health) returns `ok`. Keep one replica because each process owns its room state.

The frontend derives `/socket` from the page origin. HTTP uses WS and HTTPS uses WSS. Room IDs stay in the URL fragment and are sent through the join message.

### Test production locally

```sh
npm ci --include=dev
npm run build
PORT=10000 npm start
```

Open <http://127.0.0.1:10000/>. Check `curl -i http://127.0.0.1:10000/health` for HTTP 200 and `ok`. In another terminal run `STACKSKETCH_URL=http://127.0.0.1:10000 ENGINE=firefox npm run browser` with the corresponding Playwright browser installed. Production listens on all interfaces (`0.0.0.0`) and defaults to port 10000. Use loopback for local testing.

The build type-checks the project and emits a Vite manifest. At startup `production.ts` reads the HTML and its manifest-listed JS and CSS into memory before listening. Only these exact URLs and `/health` are served. HTML must revalidate, hashed files cache for a year, and unknown paths return 404. New asset types or dynamic chunks will need explicit serving support.

[Node's built-in TypeScript support](https://nodejs.org/docs/latest-v24.x/api/typescript.html) runs the server's erasable TypeScript directly. Keep `production.ts`, `rooms.ts`, `src/protocol.ts`, package files, runtime dependencies and the complete `dist/` including `.vite/manifest.json` together. The production entry point uses Node built-ins and `ws`. Vite, TypeScript and tsx are development/build tools only. SIGTERM and SIGINT stop new connections, close WebSockets and allow five seconds before forcing remaining connections closed.

### Public demo limits

- Production checks the browser Origin against the request host and port. When the `RENDER` environment variable is set, the check also requires HTTPS. Missing or mismatched origins receive 403. This helps prevent cross-site browser access. Non-browser clients can forge an origin. Anyone with a room link can edit the diagram. Do not enter sensitive data.
- The process admits up to 100 WebSockets including pending joins, 50 retained rooms and 32 participants per room. These caps bound socket, room and broadcast costs while accommodating the 25-person benchmark scenario. Excess upgrades receive 503. Room and participant capacity failures close with retryable code 1013.
- Each room allows 100 components including the initial server and 200 directed connections. This bounds snapshots, placement work and graph state. Further creates are ignored at capacity without a UI warning. Clients can delete items to free space.
- The existing 2 KiB inbound message limit, validation, heartbeat and ownership checks remain in place. A client more than 1 MiB behind on outbound data is disconnected before the next send to limit buffering. These are demo guardrails, not authentication or comprehensive abuse protection.
- Keep one instance. Room state is private to its process. Empty rooms expire after 30 minutes. Restarting, redeploying or spinning down loses **all** rooms. Reconnection reloads whatever state still exists.

<details>
<summary>Alternative deployment on Render</summary>

### Manual Render setup

Select **New → Web Service** in Render, connect GitHub and select the StackSketch repository. Use a single [Render web service](https://render.com/docs/web-services) with these settings.

| Setting | Value |
|---|---|
| Name | `stacksketch` or an available unique name |
| Branch | `main` |
| Root directory | Leave blank (repository root) |
| Runtime | Node (native Node.js) |
| Instance type | Free, one instance |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Environment | Set `NODE_ENV=production`. Leave `PORT` and `RENDER` to Render. Leave `NODE_VERSION` unset so [the version file](https://render.com/docs/node-version) applies. No secrets required. |
| Health check path | `/health` |
| Auto-Deploy | [On Commit](https://render.com/docs/deploys) for the linked GitHub branch |

No separate static site, database, disk or additional service is needed. When ready to deploy, create the service and check the build and startup logs. Open the assigned HTTPS URL, verify [health](https://render.com/docs/health-checks) and check the browser Network panel for a [secure WebSocket](https://render.com/docs/websocket) at `/socket`. Copy the complete hash link into a second window and test a shared move, rename and reconnect.

</details>

## Implementation details

<details>
<summary>Graph state, connection routing and edit validation</summary>

React Flow handles the viewport. The client converts pointer events to canvas coordinates. Each tab has one WebSocket connection. Node.js and ws route events only to peers in the same room. Each room holds a map keyed by server-generated component UUIDs. The toolbar requests placement near the viewport center in canvas coordinates. The server searches outward for space clear of committed positions and previews. On crowded or zoomed-in canvases, pan or zoom out to find new components. Manual moves can overlap.

Each room is a directed graph. Separate maps store components and connections by server-generated UUID. A connection references a source and target in the same room. The server rejects missing endpoints, self-links and repeated ordered pairs. The reverse direction is independent. A creation request carries the last connection deletion version seen by its client. The server checks that version against the last deletion of this pair to reject delayed creates without blocking other pairs.

Removing a connection leaves both endpoints intact. Removing a component also removes all incident connections in one operation. Clients apply the same cleanup on the component deletion event. The client intersects each path with the card boundaries using local preview positions. Reverse arrows use separate lanes. React Flow handles zoom and pan without transmitting geometry. Labels are placed in connection UUID order. Each tries the midpoint first, then staggered positions and offsets to avoid cards and earlier labels with a small gap. Estimated widths keep movement independent of DOM measurements. Crowded diagrams may still have crossings or overlaps. Placement and Fit View reserve room for the bottom toolbar.

Each component and connection starts at label revision zero. Drafts stay in the browser. A save sends the proposed label and the revision captured when editing began. The server validates the label and compares revisions before applying the change. Only a changed label advances the revision and triggers a room-wide rename event. A stale save returns the accepted label and revision only to the sender. This prevents silent overwrites without locking a component while someone types. Movement and edits to other components leave the revision alone.

A room snapshot includes all components, connections, labels, label revisions, committed positions and active drags. Creation, deletion and drag events update individual components thereafter. The first valid requester gets temporary ownership of that component. Each drag has its own ID and idle timer. The server rejects deletion during a drag and ignores stale drops. The server relays previews and commits the final drop separately so unfinished gestures can be cancelled. A client that disconnects pauses editing and rejoins with a new snapshot.

</details>

<details>
<summary>Connection recovery and interrupted edits</summary>

The header shows **Connecting…** during initial room entry, the participant count after synchronisation, and **Reconnecting…** during recovery. The last confirmed diagram stays visible but editing is disabled until a fresh room snapshot arrives. Opening a socket alone does not enable edits or reset retries.

Each session owns one socket attempt and at most one retry timer. A 10-second client deadline covers the handshake and wait for the first snapshot. The server still allows five seconds for a join request after connection. A join timeout uses retryable close code 1013. Permanent protocol, data and policy rejections (1002, 1003, 1007–1010) show **Connection rejected** and stop retries. Resolve the cause and reload to try again. Closing the session also stops retries.

After a temporary failure the retry base doubles from 1 to 2, 4, 8, 16 and then 30 seconds. Equal jitter samples between half and all of the capped base. This spreads clients across the retry window while avoiding near-zero delays during sustained outages. The first wait is 0.5–1 second and subsequent waits at the cap are 15–30 seconds. Only a room snapshot resets this sequence. Browser scheduling can delay timers further.

On disconnect the client discards queued previews, drag ownership, selections, connection creation and deletion prompts. It ignores obsolete socket callbacks and sends no queued edits on rejoin. The new snapshot replaces the graph, including committed positions, current drags, connections, labels and revisions.

Label drafts remain read-only in the current tab while disconnected. After rejoining, deleted items lose their drafts. A pending save that matches the snapshot is treated as accepted. Other drafts remain editable. A revision change raises the existing conflict warning and requires Enter to replace the accepted value. Reloading loses local drafts.

The server retains its 15-second heartbeat and drag lease. Silent network failures can take time to detect, and an interrupted operation may already have reached the server. There is no offline editing or durable storage. A server restart or room expiry starts a fresh diagram.

</details>

<details>
<summary>Editing controls</summary>

### Edit component labels

Double-click a name to edit it. Press Enter or click elsewhere inside StackSketch to save a valid label. Switching tabs or applications and minimising the window preserve the draft. The editor listens for in-app clicks because input blur can also occur when the window loses focus. Escape discards the draft. Labels start with the component type and must contain 1–40 Unicode code points after trimming. Hover over a truncated name to see it in full. Drag using the icon or the rest of the card.

If another participant saves first, the accepted rename immediately shows a warning with their latest label. Your draft and caret stay in place. Press Enter to replace that name or Escape to keep it. Clicking elsewhere leaves a conflict unresolved. Confirmation uses the displayed revision so another intervening rename can still be rejected. Deleting the component closes its editor, discards its draft and briefly notifies the editor.

### Connect components

Choose **Connect**, click a source and then a destination. Review From and To, swap direction if needed, and optionally enter a label such as HTTP or SQL. Press Enter or **Create** to send one request. Escape or **Cancel** discards the local draft. If either endpoint disappears the form closes.

Double-click an arrow or its label to edit it. Connection labels use the same revision checks and 40-character limit as names. Save an empty label to clear it.

### Delete a component or connection

Select a card or arrow and choose its delete action, or press Delete or Backspace outside an input. Review the item and confirm or cancel. Component confirmations show the live number of connections to be removed. The server checks that count again and refuses deletion during a drag.

</details>
