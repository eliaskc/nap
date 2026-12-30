# Nap roadmap

Nap is a private host for the things you and your agents make. This file lists
only open ideas. Remove an item when it ships.

## Soon

- A real profile editor for display name and username.
- Zip uploads.
- Clearer upload validation messages, for example about the root `index.html`.
- Polish for the replace/update confirmation.
- Better empty and ghost tile interactions.
- A "new site plops into the atlas" animation, driven by polling.
- A pan/zoom atlas with a bounded rubber-band sling-back.
- Better mobile and tablet layouts.

## Later

- Realtime for the dashboard. Collections and multiplayer channels are already live.
- Native game servers, such as a game engine's dedicated server, as a channel's host. Channel
  servers only run JavaScript over WebSockets. The likely route is a Cloudflare Container per
  room behind a Durable Object. Open: containers take no UDP through the Worker, so packets need
  a bridge or WebRTC through TURN (untested), and images are fixed when Nap deploys.
- An Access-authenticated remote MCP server for agents without a shell.
- Search, filter, and sort across sites.
- Lightweight usage analytics.
- An optional protection model for load-bearing tools, with open access as
  the default.
