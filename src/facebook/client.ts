import type {
  FacebookSession,
  SearchParams,
  SearchResult,
  MarketplaceListingDetail,
  MessageSellerResult,
} from "./types.js";
import {
  extractBrowserCookies,
  cookiesToHeader,
  getCookieValue,
  type Browser,
  type BrowserSetting,
} from "./auth.js";
import {
  MARKETPLACE_SEARCH_DOC_ID,
  MARKETPLACE_SEARCH_QUERY_NAME,
  MARKETPLACE_SEARCH_PAGINATION_DOC_ID,
  LOCATION_SEARCH_DOC_ID,
  LISTING_DETAIL_DOC_ID,
  MESSAGE_SELLER_DOC_ID,
  buildSearchVariables,
  buildMessageSellerVariables,
  buildSearchPaginationVariables,
  buildLocationSearchVariables,
} from "./queries.js";
import { parseSearchResponse, parseListingDetailFromPage } from "./parser.js";
import { RateLimiter } from "../utils/rate-limit.js";

const MAX_SEARCH_REQUESTS = 4;
const GRAPHQL_URL = "https://www.facebook.com/api/graphql/";
// The search page serves the session tokens and preloads the current search
// query, so its doc_id can be read from the HTML.
const MARKETPLACE_URL = "https://www.facebook.com/marketplace/search/?query=bike";

const NAVIGATION_HEADERS: Record<string, string> = {
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "Upgrade-Insecure-Requests": "1",
};

// Send headers that match the browser the cookies came from, so the session
// looks consistent to Facebook.
const BROWSER_HEADERS: Record<Browser, Record<string, string>> = {
  chrome: {
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
    "Accept-Language": "en-US,en;q=0.9",
    "sec-ch-ua": '"Chromium";v="146", "Google Chrome";v="146", "Not?A_Brand";v="99"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"macOS"',
    ...NAVIGATION_HEADERS,
  },
  firefox: {
    "User-Agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0",
    "Accept-Language": "en-US,en;q=0.5",
    ...NAVIGATION_HEADERS,
  },
};

export class FacebookClient {
  private session: FacebookSession | null = null;
  private rateLimiter: RateLimiter;
  private reqCounter = 0;
  private mutationCounter = 0;
  private browser: BrowserSetting;
  private chromeProfile: string;
  private firefoxProfile: string | undefined;
  private activeBrowser: Browser = "chrome";

  constructor(
    options: {
      maxRequestsPerMinute?: number;
      browser?: BrowserSetting;
      chromeProfile?: string;
      firefoxProfile?: string;
    } = {}
  ) {
    this.rateLimiter = new RateLimiter(options.maxRequestsPerMinute ?? 3);
    this.browser = options.browser ?? "auto";
    this.chromeProfile = options.chromeProfile ?? "Default";
    this.firefoxProfile = options.firefoxProfile;
  }

  private get headers(): Record<string, string> {
    return BROWSER_HEADERS[this.activeBrowser];
  }

  private get browserName(): string {
    return this.activeBrowser === "chrome" ? "Chrome" : "Firefox";
  }

  async ensureSession(): Promise<FacebookSession> {
    if (this.session) return this.session;
    return this.initSession();
  }

  async initSession(): Promise<FacebookSession> {
    const { browser, cookies } = extractBrowserCookies(
      this.browser,
      "facebook.com",
      { chrome: this.chromeProfile, firefox: this.firefoxProfile }
    );
    this.activeBrowser = browser;

    if (cookies.length === 0) {
      throw new Error(
        `No Facebook cookies found in ${this.browserName}. Make sure you're logged into Facebook in ${this.browserName}.`
      );
    }

    const userId = getCookieValue(cookies, "c_user");
    if (!userId) {
      throw new Error(
        `No c_user cookie found. Make sure you're logged into Facebook in ${this.browserName}.`
      );
    }

    const cookieHeader = cookiesToHeader(cookies);

    // Fetch marketplace page to extract tokens
    const tokens = await this.extractTokens(cookieHeader);

    this.session = {
      cookies,
      cookieHeader,
      userId,
      ...tokens,
    };

    return this.session;
  }

  private async extractTokens(cookieHeader: string): Promise<{
    fbDtsg: string;
    lsd: string;
    jazoest: string;
    clientRevision: string;
    searchDocId?: string;
  }> {
    await this.rateLimiter.wait();

    const res = await fetch(MARKETPLACE_URL, {
      headers: {
        ...this.headers,
        Cookie: cookieHeader,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      },
      redirect: "follow",
    });

    if (!res.ok) {
      throw new Error(
        `Failed to fetch marketplace page: ${res.status} ${res.statusText}`
      );
    }

    const html = await res.text();

    // Extract fb_dtsg from DTSGInitData or DTSGInitialData
    const dtsgMatch =
      html.match(/"DTSGInitData"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"/) ??
      html.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"/) ??
      html.match(/"dtsg"\s*:\s*\{"token"\s*:\s*"([^"]+)"/);

    if (!dtsgMatch) {
      throw new Error(
        `Failed to extract fb_dtsg token. Session may be expired — try logging into Facebook in ${this.browserName} again.`
      );
    }
    const fbDtsg = dtsgMatch[1];

    // Extract jazoest
    const jazoestMatch = html.match(/jazoest=(\d+)/);
    const jazoest = jazoestMatch ? jazoestMatch[1] : "";

    // Extract lsd
    const lsdMatch = html.match(/"LSD"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"/) ??
      html.match(/name="lsd"\s+value="([^"]+)"/);
    const lsd = lsdMatch ? lsdMatch[1] : "";

    // Extract client revision
    const revMatch = html.match(/"client_revision"\s*:\s*(\d+)/) ??
      html.match(/__spin_r:\s*(\d+)/);
    const clientRevision = revMatch ? revMatch[1] : "1";

    // Find the preloaded search query: "queryID":"<id>",...,"queryName":"<name>"
    let searchDocId: string | undefined;
    const nameIdx = html.indexOf(`"queryName":"${MARKETPLACE_SEARCH_QUERY_NAME}"`);
    if (nameIdx > 0) {
      const before = html.slice(Math.max(0, nameIdx - 5000), nameIdx);
      const ids = [...before.matchAll(/"queryID":"(\d+)"/g)];
      searchDocId = ids.at(-1)?.[1];
    }

    return { fbDtsg, lsd, jazoest, clientRevision, searchDocId };
  }

  private async graphqlRequest(
    docId: string,
    variables: Record<string, unknown>,
    referer = "https://www.facebook.com/marketplace/"
  ): Promise<unknown> {
    const session = await this.ensureSession();
    await this.rateLimiter.wait();

    this.reqCounter++;

    const body = new URLSearchParams({
      fb_dtsg: session.fbDtsg,
      lsd: session.lsd,
      jazoest: session.jazoest,
      doc_id: docId,
      variables: JSON.stringify(variables),
      __a: "1",
      __req: this.reqCounter.toString(36),
      __rev: session.clientRevision,
    });

    const res = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: {
        ...this.headers,
        Cookie: session.cookieHeader,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "*/*",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        Origin: "https://www.facebook.com",
        Referer: referer,
        "X-FB-LSD": session.lsd,
      },
      body: body.toString(),
    });

    if (res.status === 401 || res.status === 403) {
      // Session expired — clear and retry once
      this.session = null;
      throw new Error("Session expired. Re-initializing on next request.");
    }

    if (!res.ok) {
      throw new Error(`GraphQL request failed: ${res.status} ${res.statusText}`);
    }

    let text = await res.text();

    // Strip Facebook's anti-JSONP prefix
    const jsonStart = text.indexOf("{");
    if (jsonStart > 0) {
      text = text.slice(jsonStart);
    }

    // Responses can stream extra newline-delimited chunks after the main
    // payload (@defer results with a "path", e.g. ad video data). The first
    // chunk without a path holds the query result.
    const chunks: Array<Record<string, unknown>> = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        chunks.push(JSON.parse(line));
      } catch {
        // ignore malformed trailing chunks
      }
    }
    const main = chunks.find((c) => !("path" in c)) ?? chunks[0];
    if (!main) {
      throw new Error(`Failed to parse GraphQL response: ${text.slice(0, 200)}`);
    }
    return main;
  }

  async searchListings(params: SearchParams): Promise<SearchResult> {
    const session = await this.ensureSession();

    const fetchPage = async (cursor?: string | null) => {
      const data = cursor
        ? await this.graphqlRequest(
            MARKETPLACE_SEARCH_PAGINATION_DOC_ID,
            buildSearchPaginationVariables({ ...params, cursor })
          )
        : await this.graphqlRequest(
            session.searchDocId ?? MARKETPLACE_SEARCH_DOC_ID,
            buildSearchVariables(params)
          );
      return parseSearchResponse(data);
    };

    // Facebook ignores `count` (pages are ~24 items) and some pages come back
    // nearly empty (only ads), so keep paging until we have enough. Capped,
    // since each request counts against the rate limit.
    const seen = new Set<string>();
    const listings: SearchResult["listings"] = [];
    let page = await fetchPage(params.cursor);
    for (let requests = 1; ; requests++) {
      for (const l of page.listings) {
        if (!seen.has(l.id)) {
          seen.add(l.id);
          listings.push(l);
        }
      }
      if (
        listings.length >= params.limit ||
        !page.hasNextPage ||
        !page.endCursor ||
        requests >= MAX_SEARCH_REQUESTS
      ) {
        break;
      }
      page = await fetchPage(page.endCursor);
    }

    return {
      listings: listings.slice(0, params.limit),
      hasNextPage: page.hasNextPage || listings.length > params.limit,
      endCursor: page.endCursor,
    };
  }

  async getListingDetail(listingId: string): Promise<MarketplaceListingDetail> {
    // If we have a doc_id for listing detail, use GraphQL
    if (LISTING_DETAIL_DOC_ID) {
      const data = await this.graphqlRequest(LISTING_DETAIL_DOC_ID, {
        targetId: listingId,
      });
      // Parse response (would need a dedicated parser)
      return data as MarketplaceListingDetail;
    }

    // Fallback: fetch the listing page directly and parse embedded data
    const session = await this.ensureSession();
    await this.rateLimiter.wait();

    const url = `https://www.facebook.com/marketplace/item/${listingId}/`;
    const res = await fetch(url, {
      headers: {
        ...this.headers,
        Cookie: session.cookieHeader,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      },
      redirect: "follow",
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch listing ${listingId}: ${res.status}`);
    }

    const html = await res.text();
    return parseListingDetailFromPage(html, listingId);
  }

  async searchLocation(
    query: string
  ): Promise<Array<{ name: string; latitude: number; longitude: number }>> {
    const variables = buildLocationSearchVariables(query);
    const data = await this.graphqlRequest(LOCATION_SEARCH_DOC_ID, variables);

    try {
      const results = (data as any)?.data?.city_street_search?.street_results?.edges ?? [];
      return results.map((edge: any) => ({
        name: edge.node?.single_line_address ?? edge.node?.subtitle ?? "Unknown",
        latitude: edge.node?.location?.latitude ?? 0,
        longitude: edge.node?.location?.longitude ?? 0,
      }));
    } catch {
      return [];
    }
  }

  /**
   * Send a message to a listing's seller, as the listing page's message box
   * does. Never retried: a retry after an ambiguous failure could send the
   * message twice.
   */
  async messageSeller(
    listingId: string,
    message: string
  ): Promise<MessageSellerResult> {
    const session = await this.ensureSession();
    const data = (await this.graphqlRequest(
      MESSAGE_SELLER_DOC_ID,
      buildMessageSellerVariables({
        listingId,
        message,
        actorId: session.userId,
        clientMutationId: String(++this.mutationCounter),
      }),
      `https://www.facebook.com/marketplace/item/${listingId}/`
    )) as any;

    const errors: any[] = data?.errors ?? [];
    if (errors.length > 0) {
      const e = errors[0];
      const text =
        e?.description ?? e?.summary ?? e?.message ?? JSON.stringify(e);
      throw new Error(`Facebook rejected the message: ${text}`);
    }

    const payload = data?.data?.marketplace_message_seller;
    const threadId = payload?.thread_id;
    if (payload?.success !== true || !threadId) {
      throw new Error(
        "Facebook did not send the message. The listing may not exist, may be sold or removed, or may not accept messages."
      );
    }

    return {
      threadId: String(threadId),
      threadUrl: `https://www.facebook.com/messages/t/${threadId}/`,
    };
  }

  clearSession() {
    this.session = null;
    this.reqCounter = 0;
  }
}
