# StackSketch

A collaborative architecture whiteboard. This first milestone synchronises one draggable Server component across browser tabs.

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
- Try moving the box in tab one and closing tab two while it is dragging. The last confirmed position should remain. A separate room should never receive that drag.

## Decisions and progress

React Flow handles the viewport. The client converts pointer events to canvas coordinates. Each tab has one WebSocket connection. Node.js and ws route events only to peers in the same room. The first valid requester gets temporary ownership of the box. The server relays previews and commits the final drop separately so unfinished gestures can be cancelled. A client that disconnects pauses editing and rejoins with a new snapshot.

Only local development is supported. Guests have generated names. No accounts, database or deployment. Rooms expire 30 minutes after the last participant leaves or when the process stops. Idle grabs expire after 15 seconds. The build produces frontend assets only.

Next, support creating and moving multiple components independently, then labels, connections and deletion. Defer cursors and measure traffic before deciding on throttling. Keep explanations brief during development and save deeper walkthroughs for interview prep.
