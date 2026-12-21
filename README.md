# StackSketch

A collaborative architecture whiteboard. Rooms support independent Server, Database, Client and Queue components. New rooms start with one Server. Use the bottom toolbar to add components and × to delete them.

## Edit component labels

Double-click a name to edit it. Press Enter or click elsewhere inside StackSketch to save a valid label. Switching tabs or applications and minimising the window preserve the draft. The editor listens for in-app clicks because input blur can also occur when the window loses focus. Escape discards the draft. Labels start with the component type and must contain 1–40 Unicode code points after trimming. Hover over a truncated name to see it in full. Drag using the icon or the rest of the card.

If another participant saves first, the editor keeps your draft and shows the latest accepted name. Press Enter again to replace that name or Escape to keep it. Clicking elsewhere leaves a conflict unresolved. Confirmation uses the displayed revision so another intervening rename can still be rejected. Deleting the component closes its editor, discards its draft and briefly notifies the editor.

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

## Decisions and progress

React Flow handles the viewport. The client converts pointer events to canvas coordinates. Each tab has one WebSocket connection. Node.js and ws route events only to peers in the same room. Each room holds a map keyed by server-generated component UUIDs. The toolbar requests placement near the viewport center in canvas coordinates. The server searches outward for space clear of committed positions and previews. On crowded or zoomed-in canvases, pan or zoom out to find new components. Manual moves can overlap.

Each component starts at label revision zero. Drafts stay in the browser. A save sends the proposed label and the revision captured when editing began. The server validates the label and compares revisions before applying the change. Only a changed label advances the revision and triggers a room-wide rename event. A stale save returns the accepted label and revision only to the sender. This prevents silent overwrites without locking a component while someone types. Movement and edits to other components leave the revision alone.

A room snapshot includes all components, labels, label revisions, committed positions and active drags. Creation, deletion and drag events update individual components thereafter. The first valid requester gets temporary ownership of that component. Each drag has its own ID and idle timer. The server rejects deletion during a drag and ignores stale drops. The server relays previews and commits the final drop separately so unfinished gestures can be cancelled. A client that disconnects pauses editing and rejoins with a new snapshot.

Only local development is supported. Guests have generated names. No accounts, database or deployment. Rooms expire 30 minutes after the last participant leaves or when the process stops. Idle grabs expire after 15 seconds. The build produces frontend assets only.

Milestones 1, 2 and 3A are complete. Component connections remain future work. Defer cursors and measure traffic before deciding on throttling. Keep explanations brief during development and save deeper walkthroughs for interview prep.
