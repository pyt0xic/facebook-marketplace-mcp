import type {
  MarketplaceListing,
  MarketplaceListingDetail,
  SearchResult,
} from "./types.js";

export function parseSearchResponse(data: unknown): SearchResult {
  try {
    const root = data as any;
    const feedUnits =
      root?.data?.marketplace_search?.feed_units ??
      root?.data?.marketplace_search?.feed_units;

    if (!feedUnits) {
      return { listings: [], hasNextPage: false, endCursor: null };
    }

    const edges = feedUnits.edges ?? [];
    const pageInfo = feedUnits.page_info ?? {};

    const listings: MarketplaceListing[] = edges
      .map((edge: any) => {
        const listing = edge?.node?.listing;
        if (!listing) return null;

        return {
          id: listing.id ?? "",
          title: listing.marketplace_listing_title ?? "",
          price:
            listing.listing_price?.formatted_amount ??
            listing.listing_price?.amount ??
            "N/A",
          location:
            listing.location?.reverse_geocode?.city_page?.display_name ??
            listing.location?.reverse_geocode?.city ??
            "Unknown",
          imageUrl: listing.primary_listing_photo?.image?.uri ?? "",
          sellerName: listing.marketplace_listing_seller?.name ?? "Unknown",
          postedDate: listing.creation_time
            ? new Date(listing.creation_time * 1000).toISOString()
            : "",
          url: `https://www.facebook.com/marketplace/item/${listing.id}/`,
          isPending: listing.is_pending ?? false,
        };
      })
      .filter(Boolean) as MarketplaceListing[];

    return {
      listings,
      hasNextPage: pageInfo.has_next_page ?? false,
      endCursor: pageInfo.end_cursor ?? null,
    };
  } catch {
    return { listings: [], hasNextPage: false, endCursor: null };
  }
}

export function parseListingDetailFromPage(
  html: string,
  listingId: string
): MarketplaceListingDetail {
  // Facebook embeds listing data as JSON in script tags.
  // Look for structured data or relay-style data payloads.

  const detail: MarketplaceListingDetail = {
    id: listingId,
    title: "",
    description: "",
    price: "",
    location: "",
    imageUrl: "",
    images: [],
    sellerName: "",
    postedDate: "",
    url: `https://www.facebook.com/marketplace/item/${listingId}/`,
    isPending: false,
    condition: "",
    seller: { name: "", profileUrl: "" },
  };

  // Preferred: the listing data Facebook embeds for its product page queries
  if (fillFromEmbeddedData(html, detail)) {
    return detail;
  }

  // Fallback: meta tags and loose pattern matching
  const titleMatch = html.match(
    /<meta\s+property="og:title"\s+content="([^"]*)"/
  );
  if (titleMatch) detail.title = decodeHtmlEntities(titleMatch[1]);

  const descMatch = html.match(
    /<meta\s+property="og:description"\s+content="([^"]*)"/
  );
  if (descMatch) detail.description = decodeHtmlEntities(descMatch[1]);

  const imageMatch = html.match(
    /<meta\s+property="og:image"\s+content="([^"]*)"/
  );
  if (imageMatch) {
    detail.imageUrl = decodeHtmlEntities(imageMatch[1]);
    detail.images.push(detail.imageUrl);
  }

  // Try to extract price from embedded JSON
  const priceMatch =
    html.match(/"formatted_amount"\s*:\s*"([^"]+)"/) ??
    html.match(/"price"\s*:\s*"([^"]+)"/) ??
    html.match(/\"amount\"\s*:\s*"([^"]+)"/);
  if (priceMatch) detail.price = priceMatch[1];

  // Extract additional images
  const imageRegex = /marketplace_listing_photos.*?"uri"\s*:\s*"([^"]+)"/g;
  let imgMatch;
  while ((imgMatch = imageRegex.exec(html)) !== null) {
    const url = imgMatch[1].replace(/\\\//g, "/");
    if (!detail.images.includes(url)) {
      detail.images.push(url);
    }
  }

  // Extract seller name
  const sellerMatch = html.match(
    /"marketplace_listing_seller"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/
  );
  if (sellerMatch) {
    detail.sellerName = sellerMatch[1];
    detail.seller.name = sellerMatch[1];
  }

  // Extract condition
  const conditionMatch = html.match(
    /"condition_text"\s*:\s*"([^"]+)"/
  ) ?? html.match(/"condition"\s*:\s*"([^"]+)"/);
  if (conditionMatch) detail.condition = conditionMatch[1];

  // Extract location
  const locationMatch = html.match(
    /"location_text"\s*:\s*\{[^}]*"text"\s*:\s*"([^"]+)"/
  ) ?? html.match(/"reverse_geocode_city"\s*:\s*"([^"]+)"/);
  if (locationMatch) detail.location = locationMatch[1];

  return detail;
}

/**
 * The listing page preloads several queries (details, media viewer, ...) as
 * JSON in <script type="application/json"> tags. Each one carries part of the
 * listing under viewer.marketplace_product_details_page.target; merge those.
 * Other listings on the page (similar items) live elsewhere and are ignored.
 */
function fillFromEmbeddedData(
  html: string,
  detail: MarketplaceListingDetail
): boolean {
  const target: Record<string, any> = {};

  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const v of node) collect(v);
      return;
    }
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, any>;
    const page = obj.marketplace_product_details_page;
    if (page?.target && typeof page.target === "object") {
      for (const [k, v] of Object.entries(page.target)) {
        if (target[k] === undefined || target[k] === null) target[k] = v;
      }
    }
    for (const v of Object.values(obj)) collect(v);
  };

  const scriptRegex =
    /<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g;
  for (const m of html.matchAll(scriptRegex)) {
    if (!m[1].includes("marketplace_product_details_page")) continue;
    try {
      collect(JSON.parse(m[1]));
    } catch {
      // skip blocks that are not valid JSON
    }
  }

  const title = target.marketplace_listing_title ?? target.base_marketplace_listing_title;
  if (!title) return false;

  detail.title = title;
  detail.description = target.redacted_description?.text ?? "";

  const price = target.listing_price;
  detail.price =
    price?.formatted_amount_zeros_stripped ??
    price?.formatted_amount ??
    price?.amount ??
    "";

  detail.location =
    target.location_text?.text ??
    target.location?.reverse_geocode?.city_page?.display_name ??
    "";

  const photos: any[] = target.listing_photos ?? [];
  detail.images = photos
    .map((p) => p?.image?.uri)
    .filter((u): u is string => typeof u === "string");
  detail.imageUrl =
    detail.images[0] ?? target.primary_listing_photo?.image?.uri ?? "";

  const seller = target.marketplace_listing_seller;
  if (seller?.name) {
    detail.sellerName = seller.name;
    detail.seller.name = seller.name;
  }
  if (seller?.id) {
    detail.seller.profileUrl = `https://www.facebook.com/marketplace/profile/${seller.id}/`;
  }

  if (typeof target.creation_time === "number") {
    detail.postedDate = new Date(target.creation_time * 1000).toISOString();
  }
  detail.isPending = !!target.is_pending;

  const attributes: any[] = target.attribute_data ?? [];
  const condition = attributes.find((a) => a?.attribute_name === "Condition");
  detail.condition = condition?.label ?? "";

  return true;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'");
}
