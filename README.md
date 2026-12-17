# Facebook Marketplace MCP Server

An MCP server that provides access to Facebook Marketplace via direct GraphQL API calls. No browser automation at runtime — speaks Facebook's internal protocol directly.

## How It Works

Facebook's web client makes all Marketplace requests as `POST /api/graphql/` with a `doc_id` (query hash) and `variables`. This server replays those requests using your existing Facebook session cookies from Chrome or Firefox.

**Think of it like [pypush](https://github.com/JJTech0130/pypush) for iMessage — direct protocol, no browser.**

## Prerequisites

- **macOS** (cookie extraction reads browser data from `~/Library/Application Support`)
- **Google Chrome** or **Firefox** with an active Facebook login
- **Node.js** 20+

## Installation

```bash
git clone <this-repo>
cd facebook-marketplace-mcp
npm install
npm run build
```

## Setup with Claude Code

```bash
claude mcp add facebook-marketplace -- node /path/to/facebook-marketplace-mcp/dist/index.js
```

Or add to your Claude Code config manually:

```json
{
  "mcpServers": {
    "facebook-marketplace": {
      "command": "node",
      "args": ["/path/to/facebook-marketplace-mcp/dist/index.js"],
      "env": {
        "BROWSER": "firefox",
        "FIREFOX_PROFILE": "default-release"
      }
    }
  }
}
```

## Tools

### `search_listings`
Search Marketplace by query, location, and filters.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `query` | string | yes | Search term |
| `latitude` | number | yes | Latitude of search center |
| `longitude` | number | yes | Longitude of search center |
| `radius_km` | number | no | Search radius (default: 50) |
| `min_price` | number | no | Min price in dollars |
| `max_price` | number | no | Max price in dollars |
| `category` | string | no | Category ID |
| `limit` | number | no | Max results (default: 20) |

### `get_listing`
Get full details for a specific listing.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `listing_id` | string | yes | Marketplace listing ID |

### `message_seller`
Send a message to a listing's seller from your account, as the listing page's "Send seller a message" box does. Returns a link to the Messenger conversation. **This sends a real message.**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `listing_id` | string | yes | Marketplace listing ID |
| `message` | string | yes | Message text |

### `make_offer`
Offer the seller a price. Facebook treats offers on local-pickup listings as ordinary messages, so this sends one like "Hi! Would you take $150 for this?". Checkout offers on shipped listings are not supported. **This sends a real message.**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `listing_id` | string | yes | Marketplace listing ID |
| `amount` | number | yes | Offer amount |
| `note` | string | no | Text added after the offer |

### `monitor_search`
Save a search as a monitor to track new listings over time.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | yes | Monitor name |
| `query` | string | yes | Search term |
| `latitude` | number | yes | Search center lat |
| `longitude` | number | yes | Search center lng |
| `radius_km` | number | no | Radius (default: 50) |
| `min_price` | number | no | Min price |
| `max_price` | number | no | Max price |

### `check_monitors`
Check monitors for new listings since last check.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `monitor_name` | string | no | Check specific monitor, or omit for all |

### `list_monitors`
List all saved monitors.

### `delete_monitor`
Delete a saved monitor.

## Configuration

| Env Variable | Default | Description |
|-------------|---------|-------------|
| `BROWSER` | `auto` | `chrome`, `firefox`, or `auto` (tries Chrome, then Firefox, and uses the first one logged into Facebook) |
| `CHROME_PROFILE` | `Default` | Chrome profile directory name |
| `FIREFOX_PROFILE` | Firefox's default profile | Profile name from `profiles.ini` (e.g. `default-release`), profile directory name, or absolute path |

### Browser notes

- **Chrome** cookies are encrypted; the first run triggers a macOS Keychain prompt for "Chrome Safe Storage".
- **Firefox** cookies are stored unencrypted, so no prompt is needed. Session-only cookies are read from Firefox's session store as well. Profile names are listed in `about:profiles`.
- Requests send a User-Agent matching the browser the cookies came from.

## Updating GraphQL Queries

Facebook rotates their `doc_id` values on deploys. The main search query's `doc_id` is read from the Marketplace search page each time a session starts, so it stays current on its own. The pagination and location query IDs are hardcoded in `src/facebook/queries.ts`. If those stop working:

```bash
npm install -D playwright
npx playwright install chromium
npm run capture-queries
```

This opens a browser, navigates Marketplace, and captures current query IDs. Update `src/facebook/queries.ts` with the new values.

## Rate Limiting

The server self-rate-limits to 3 requests/minute with random jitter to avoid detection. This means searches take a few seconds.

## Limitations

- **macOS only** for automatic cookie extraction
- **Requires Chrome or Firefox** with active Facebook session
- **Facebook ToS** — automating Facebook violates their Terms of Service
- **Fragile** — `doc_id` values change on Facebook deploys
- **Rate limited** — aggressive use may trigger CAPTCHAs or account flags
- **Limited write operations** — can message sellers and make offers, but cannot read replies, create listings, or make checkout offers on shipped items
