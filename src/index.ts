#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { FacebookClient } from "./facebook/client.js";
import type { BrowserSetting } from "./facebook/auth.js";
import { searchListingsSchema, createSearchHandler } from "./tools/search.js";
import { getListingSchema, createListingHandler } from "./tools/listing.js";
import {
  searchLocationSchema,
  createLocationHandler,
} from "./tools/location.js";
import {
  messageSellerSchema,
  makeOfferSchema,
  createMessageSellerHandler,
  createMakeOfferHandler,
} from "./tools/message.js";
import {
  monitorSearchSchema,
  checkMonitorsSchema,
  deleteMonitorSchema,
  listMonitorsSchema,
  createMonitorSearchHandler,
  createCheckMonitorsHandler,
  createDeleteMonitorHandler,
  createListMonitorsHandler,
} from "./tools/monitor.js";

const browserEnv = (process.env.BROWSER ?? "auto").toLowerCase();
if (!["auto", "chrome", "firefox"].includes(browserEnv)) {
  console.error(
    `Invalid BROWSER "${process.env.BROWSER}". Use "auto", "chrome", or "firefox".`
  );
  process.exit(1);
}

const client = new FacebookClient({
  maxRequestsPerMinute: 3,
  browser: browserEnv as BrowserSetting,
  chromeProfile: process.env.CHROME_PROFILE ?? "Default",
  firefoxProfile: process.env.FIREFOX_PROFILE || undefined,
});

const server = new McpServer({
  name: "facebook-marketplace",
  version: "1.0.0",
});

// Search listings
server.tool(
  "search_listings",
  "Search Facebook Marketplace listings by query, location, and filters",
  searchListingsSchema,
  createSearchHandler(client)
);

// Get listing details
server.tool(
  "get_listing",
  "Get full details for a specific Facebook Marketplace listing",
  getListingSchema,
  createListingHandler(client)
);

// Search for a location (get coordinates)
server.tool(
  "search_location",
  "Look up a city/town name to get coordinates for use with search_listings",
  searchLocationSchema,
  createLocationHandler(client)
);

// Message a seller. These send real messages from the user's account, so the
// descriptions tell the model to get the user's go-ahead first.
server.tool(
  "message_seller",
  "Send a message to the seller of a Facebook Marketplace listing from the user's account. This sends a real message: only call it after the user has approved the exact text.",
  messageSellerSchema,
  createMessageSellerHandler(client)
);

// Make an offer (sent as a message, as Facebook does for local pickup)
server.tool(
  "make_offer",
  "Send the seller of a Facebook Marketplace listing a price offer, as a message from the user's account (e.g. 'Hi! Would you take $150 for this?'). This sends a real message: only call it after the user has approved the amount.",
  makeOfferSchema,
  createMakeOfferHandler(client)
);

// Save a search monitor
server.tool(
  "monitor_search",
  "Save a search query as a monitor to track new listings over time",
  monitorSearchSchema,
  createMonitorSearchHandler()
);

// Check monitors for new listings
server.tool(
  "check_monitors",
  "Check saved monitors for new listings since last check",
  checkMonitorsSchema,
  createCheckMonitorsHandler(client)
);

// Delete a monitor
server.tool(
  "delete_monitor",
  "Delete a saved search monitor",
  deleteMonitorSchema,
  createDeleteMonitorHandler()
);

// List all monitors
server.tool(
  "list_monitors",
  "List all saved search monitors",
  listMonitorsSchema,
  createListMonitorsHandler()
);

// Start the server
const transport = new StdioServerTransport();
await server.connect(transport);
