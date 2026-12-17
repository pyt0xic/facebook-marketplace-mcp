// Known GraphQL doc_ids for Facebook Marketplace.
// These are hashed operation identifiers that Facebook rotates on deploys.
// Run `npm run capture-queries` to discover current values if these break.

// CometMarketplaceSearchContentContainerQuery. The client also reads the live
// value from the search page at session start; this is the fallback.
export const MARKETPLACE_SEARCH_QUERY_NAME =
  "CometMarketplaceSearchContentContainerQuery";
export const MARKETPLACE_SEARCH_DOC_ID = "29067770479589887";
// CometMarketplaceSearchContentPaginationQuery: loads pages after the first.
// Only referenced from Facebook's JS bundles, so it is not read live.
export const MARKETPLACE_SEARCH_PAGINATION_DOC_ID = "41753320430933483";

export const LOCATION_SEARCH_DOC_ID = "5585904654783609";

// CometMarketplaceMessageSellerMutation: what the listing page's "Send seller
// a message" box sends. Only referenced from Facebook's JS bundles, so it is
// not read live. Returns { marketplace_message_seller: { success, thread_id } }.
export const MESSAGE_SELLER_DOC_ID = "28670483512539145";

// Listing detail uses a different approach — we extract the doc_id dynamically
// or fall back to fetching the listing page and parsing embedded data.
export let LISTING_DETAIL_DOC_ID = "";

export function setListingDetailDocId(docId: string) {
  LISTING_DETAIL_DOC_ID = docId;
}

export function buildSearchVariables(params: {
  query: string;
  latitude: number;
  longitude: number;
  radiusKm: number;
  minPrice?: number;
  maxPrice?: number;
  category?: string;
  limit: number;
  cursor?: string;
}) {
  // Mirrors the variables Facebook's web client sends for this query.
  return {
    buyLocation: { latitude: params.latitude, longitude: params.longitude },
    contextual_data: null,
    count: params.limit,
    cursor: params.cursor ?? null,
    params: {
      bqf: {
        callsite: "COMMERCE_MKTPLACE_WWW",
        query: params.query,
      },
      browse_request_params: {
        commerce_enable_local_pickup: true,
        commerce_enable_shipping: true,
        commerce_search_and_rp_available: true,
        commerce_search_and_rp_category_id: params.category
          ? [params.category]
          : [],
        commerce_search_and_rp_condition: null,
        commerce_search_and_rp_ctime_days: null,
        filter_location_latitude: params.latitude,
        filter_location_longitude: params.longitude,
        filter_price_lower_bound: params.minPrice
          ? params.minPrice * 100
          : 0,
        filter_price_upper_bound: params.maxPrice
          ? params.maxPrice * 100
          : 214748364700,
        filter_radius_km: params.radiusKm,
      },
      custom_request_params: {
        browse_context: null,
        contextual_filters: [],
        job_filters: null,
        referral_code: null,
        referral_ui_component: null,
        saved_search_strid: null,
        search_vertical: "C2C",
        seo_url: null,
        serp_landing_settings: { virtual_category_id: "" },
        surface: "SEARCH",
        virtual_contextual_filters: [],
      },
    },
    savedSearchID: null,
    savedSearchQuery: params.query,
    scale: 2,
    shouldDeferNonCritical: false,
    shouldIncludePopularSearches: false,
    topicPageParams: { location_id: "category", url: null },
    __relay_internal__pv__GHLShouldChangeMarketplaceSponsoredDataFieldNamerelayprovider: true,
  };
}

export function buildSearchPaginationVariables(
  params: Parameters<typeof buildSearchVariables>[0] & { cursor: string }
) {
  const full = buildSearchVariables(params);
  return {
    count: full.count,
    cursor: params.cursor,
    params: full.params,
    scale: full.scale,
    __relay_internal__pv__GHLShouldChangeMarketplaceSponsoredDataFieldNamerelayprovider: true,
  };
}

export function buildLocationSearchVariables(query: string) {
  return {
    params: {
      caller: "MARKETPLACE",
      page_category: ["CITY", "SUBCITY", "NEIGHBORHOOD"],
      query,
    },
  };
}

export function buildMessageSellerVariables(params: {
  listingId: string;
  message: string;
  actorId: string;
  clientMutationId: string;
}) {
  // Mirrors the input Facebook's useMarketplaceMessageSeller hook sends from
  // a listing page. Optional fields are left null, as the web client does
  // when they are unknown. actor_id and client_mutation_id are added to every
  // mutation by Facebook's network layer; without them the request is
  // rejected with noncoercible_variable_value.
  return {
    input: {
      actor_id: params.actorId,
      client_mutation_id: params.clientMutationId,
      attribution_id_v2: null,
      eligible_to_create_collab_thread: false,
      is_customized_message: true,
      listing_id: params.listingId,
      message: params.message,
      referral_code: null,
      referral_surface: null,
      surface: "product_details",
      tracking: null,
      ui_component: null,
    },
  };
}
