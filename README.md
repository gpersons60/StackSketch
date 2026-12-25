# StackSketch

A collaborative architecture whiteboard. Rooms support independent Server, Database, Client and Queue components. New rooms start with one Server. Use the bottom toolbar to add components. Only the creator gets a selected name field after server acceptance. Type to replace the default or press Escape to keep it. Names wrap to two lines before truncation.

## Edit component labels

Double-click a name to edit it. Press Enter or click elsewhere inside StackSketch to save a valid label. Switching tabs or applications and minimising the window preserve the draft. The editor listens for in-app clicks because input blur can also occur when the window loses focus. Escape discards the draft. Labels start with the component type and must contain 1–40 Unicode code points after trimming. Hover over a truncated name to see it in full. Drag using the icon or the rest of the card.

If another participant saves first, the accepted rename immediately shows a warning with their latest label. Your draft and caret stay in place. Press Enter to replace that name or Escape to keep it. Clicking elsewhere leaves a conflict unresolved. Confirmation uses the displayed revision so another intervening rename can still be rejected. Deleting the component closes its editor, discards its draft and briefly notifies the editor.

## Connect components

Choose **Connect**, click a source and then a destination. Review From and To, swap direction if needed, and optionally enter a label such as HTTP or SQL. Press Enter or **Create** to send one request. Escape or **Cancel** discards the local draft. If either endpoint disappears the form closes.

Double-click an arrow or its label to edit it. Connection labels use the same revision checks and 40-character limit as names. Save an empty label to clear it.

## Delete a component or connection

Select a card or arrow and choose its delete action, or press Delete or Backspace outside an input. Review the item and confirm or cancel. Component confirmations show the live number of connections to be removed. The server checks that count again and refuses deletion during a drag.

## Run locally

Use Node.js 24 and npm. From the extracted stacksketch directory run these commands.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173 in your browser. Copy the room link into another tab. Opening the base URL again creates an independent room. The server only listens on your own computer.

## Verify

- Run `npm test` for WebSocket integration and quick-drop tests. Run `npm run build` to type-check and bundle the frontend.
- With the dev server running, run `npm run browser` in another terminal. Set CHROME_PATH to the Chrome or Chromium executable if it differs from /usr/bin/chromium. On macOS with Chrome installed, use `CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run browser`.
- With the corresponding Playwright engines installed, run `ENGINE=firefox npm run browser` and `ENGINE=webkit npm run browser`. Check Safari separately for long-label contrast and window switching.
- Drag different components simultaneously in two windows. Close one mid-drag and drop the other. Reload to verify that only the finished move was saved. A separate room should see neither edit.

## Connection recovery — Milestone 5 complete

The header shows **Connecting…** during initial room entry, the participant count after synchronisation, and **Reconnecting…** during recovery. The last confirmed diagram stays visible but editing is disabled until a fresh room snapshot arrives. Opening a socket alone does not enable edits or reset retries.

Each session owns one socket attempt and at most one retry timer. A 10-second client deadline covers the handshake and wait for the first snapshot. The server still allows five seconds for a join request after connection. A join timeout uses retryable close code 1013. Permanent protocol, data and policy rejections (1002, 1003, 1007–1010) show **Connection rejected** and stop retries. Resolve the cause and reload to try again. Closing the session also stops retries.

After a temporary failure the retry base doubles from 1 to 2, 4, 8, 16 and then 30 seconds. Equal jitter samples between half and all of the capped base. This spreads clients across the retry window while avoiding near-zero delays during sustained outages. The first wait is 0.5–1 second and subsequent waits at the cap are 15–30 seconds. Only a room snapshot resets this sequence. Browser scheduling can delay timers further.

On disconnect the client discards queued previews, drag ownership, selections, connection creation and deletion prompts. It ignores obsolete socket callbacks and sends no queued edits on rejoin. The new snapshot replaces the graph, including committed positions, current drags, connections, labels and revisions.

Label drafts remain read-only in the current tab while disconnected. After rejoining, deleted items lose their drafts. A pending save that matches the snapshot is treated as accepted. Other drafts remain editable. A revision change raises the existing conflict warning and requires Enter to replace the accepted value. Reloading loses local drafts.

The server retains its 15-second heartbeat and drag lease. Silent network failures can take time to detect, and an interrupted operation may already have reached the server. There is no offline editing or durable storage. A server restart or room expiry starts a fresh diagram.

## WebSocket benchmarks

- `npm run bench:server` runs the original raw WebSocket workload. It bypasses the client throttle.
- `npm run bench:compare` runs the same room matrix through the production preview throttle at 0, 16, 33 and 50 ms.
- `npm run bench:browser` builds and measures the default interval in Chromium. `npm run bench:browser:compare` builds all four variants and measures Firefox followed by Chromium. Set `ENGINE=firefox` or `ENGINE=chromium` to run one engine.

Run jobs separately. Each uses isolated local servers and writes ignored JSON under `benchmarks/results/`. See the [4A baseline](benchmarks/BASELINE.md) and [4B comparison and 4C decision](benchmarks/THROTTLING.md) for setup, results and limitations.

## Decisions and progress

React Flow handles the viewport. The client converts pointer events to canvas coordinates. Each tab has one WebSocket connection. Node.js and ws route events only to peers in the same room. Each room holds a map keyed by server-generated component UUIDs. The toolbar requests placement near the viewport center in canvas coordinates. The server searches outward for space clear of committed positions and previews. On crowded or zoomed-in canvases, pan or zoom out to find new components. Manual moves can overlap.

Each room is a directed graph. Separate maps store components and connections by server-generated UUID. A connection references a source and target in the same room. The server rejects missing endpoints, self-links and repeated ordered pairs. The reverse direction is independent. A creation request carries the last connection deletion version seen by its client. The server checks that version against the last deletion of this pair to reject delayed creates without blocking other pairs.

Removing a connection leaves both endpoints intact. Removing a component also removes all incident connections in one operation. Clients apply the same cleanup on the component deletion event. The client intersects each path with the card boundaries using local preview positions. Reverse arrows use separate lanes. React Flow handles zoom and pan without transmitting geometry. Labels are placed in connection UUID order. Each tries the midpoint first, then staggered positions and offsets to avoid cards and earlier labels with a small gap. Estimated widths keep movement independent of DOM measurements. Crowded diagrams may still have crossings or overlaps. Placement and Fit View reserve room for the bottom toolbar.

Each component and connection starts at label revision zero. Drafts stay in the browser. A save sends the proposed label and the revision captured when editing began. The server validates the label and compares revisions before applying the change. Only a changed label advances the revision and triggers a room-wide rename event. A stale save returns the accepted label and revision only to the sender. This prevents silent overwrites without locking a component while someone types. Movement and edits to other components leave the revision alone.

A room snapshot includes all components, connections, labels, label revisions, committed positions and active drags. Creation, deletion and drag events update individual components thereafter. The first valid requester gets temporary ownership of that component. Each drag has its own ID and idle timer. The server rejects deletion during a drag and ignores stale drops. The server relays previews and commits the final drop separately so unfinished gestures can be cancelled. A client that disconnects pauses editing and rejoins with a new snapshot.

Only local development is supported. Guests have generated names. No accounts, database or deployment. Rooms expire 30 minutes after the last participant leaves or when the process stops. Idle grabs expire after 15 seconds. The build produces frontend assets only.

## Milestone 4 complete

**The production default is 33 ms between movement previews.** Local dragging follows every pointer move. Once ownership is granted, the first preview goes out immediately. The client keeps only the latest pending position. Release cancels any queued preview and sends the exact drop as soon as ownership is available.

At roughly 60 moves per second, 33 ms cut preview counts by 49.3% in Firefox and 50.4% in Chromium. The 16 ms interval saved only 0.3–3.0%. The 50 ms interval saved 66.1–66.9% but pushed the 95th percentile gap between observer updates above 51 ms, compared with under 37 ms at 33 ms. Delivery latency measures how quickly a sent preview arrives. Update gaps measure how often observers receive fresh positions.

Informal local Firefox testing found no noticeable loss of movement smoothness at 33 ms. See the [4C decision](benchmarks/THROTTLING.md#milestone-4c-decision) for the evidence and limitations. Alternative intervals remain available in benchmark builds only.

Live cursors remain future work.
