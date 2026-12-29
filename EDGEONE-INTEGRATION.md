# NightBrowse EdgeOne integration contract

The current `index.html` is the NightBrowse frontend. It does not launch Chromium by itself. A server-side EdgeOne Makers Agent/Sandbox integration is still required.

## Frontend configuration

The frontend uses `window.NIGHTBROWSE_API_BASE` if supplied; otherwise it calls same-origin `/api` routes. Configure the API origin only after the backend is deployed. Do not put Agent secrets, Sandbox credentials, or Chromium CDP URLs in browser-side JavaScript.

## Required server endpoints

All endpoints must authenticate the user, validate the session belongs to that user, and use HTTPS.

- `POST /api/session/start`
  - Request: `{ "maxTabs": 3, "fps": 15, "quality": "balanced" }`
  - Response: `{ "sessionId": "...", "websocketUrl": "wss://...", "tabs": [{ "id": "...", "title": "New tab", "url": "" }] }`
  - Create an on-demand Sandbox and launch Chromium. Return only a short-lived, user-scoped stream URL. Never return CDP credentials.

- `POST /api/session/{sessionId}/stop`
  - Request: `{}`
  - Close the browser and Sandbox, then invalidate the session.

- `POST /api/session/{sessionId}/navigate`
  - Request: `{ "tabId": "...", "url": "https://example.org" }`
  - Validate URL schemes and block loopback, private, link-local, metadata, and other non-public destinations. Revalidate redirects and subresources to mitigate SSRF.

- `POST /api/session/{sessionId}/action`
  - Click: `{ "tabId": "...", "action": "click", "x": 0.5, "y": 0.5 }` (normalized coordinates)
  - Scroll: `{ "tabId": "...", "action": "scroll", "deltaY": 400 }`
  - Keyboard: `{ "tabId": "...", "action": "key", "key": "Enter" }`
  - History/reload: `{ "tabId": "...", "action": "back|forward|reload" }`

- `POST /api/session/{sessionId}/tab`
  - Create: `{ "action": "create" }`
  - Select: `{ "action": "select", "tabId": "..." }`
  - Close: `{ "action": "close", "tabId": "..." }`

## WebSocket stream protocol

The WebSocket sends:
- JSON text messages such as `{ "type": "status", "state": "ready" }`.
- Binary JPEG frames for the currently selected tab, targeted at 15 FPS and balanced quality.

Pause frame production when the browser view is hidden or the session is stopped. Only stream the selected tab to conserve quota.

## Resource and safety requirements

- Treat the 15 FPS value as a target, not a guarantee; throttle based on measured CPU, memory, and bandwidth.
- Respect Sandbox lifetime, Agent lifetime, idle timeouts, and published quotas. Do not use artificial keep-alive traffic to evade platform limits.
- Enforce per-user session limits, rate limits, request-size limits, and strict session ownership.
- Do not use the browser for bypassing school/work network restrictions. Only access sites permitted by the network owner.
- Avoid sensitive logins, payments, or private data until the service has been security-reviewed.

## Current implementation status

The frontend UI is implemented. The EdgeOne Agent/Sandbox adapter and these server endpoints are not implemented yet. The site will show a backend connection error until those services are deployed and configured.
