import { z } from "zod";
import type { FacebookClient } from "../facebook/client.js";

// Facebook's message box caps messages well above this; keep tool input sane.
const MAX_MESSAGE_LENGTH = 2000;

export const messageSellerSchema = {
  listing_id: z.string().describe("Facebook Marketplace listing ID"),
  message: z
    .string()
    .trim()
    .min(1)
    .max(MAX_MESSAGE_LENGTH)
    .describe(
      "Message to send to the seller (e.g. 'Hi, is this still available?')"
    ),
};

export const makeOfferSchema = {
  listing_id: z.string().describe("Facebook Marketplace listing ID"),
  amount: z
    .number()
    .positive()
    .describe("Offer amount in the listing's currency (e.g. 150)"),
  note: z
    .string()
    .trim()
    .max(MAX_MESSAGE_LENGTH)
    .optional()
    .describe(
      "Optional text added after the offer (e.g. 'I can pick up tomorrow.')"
    ),
};

export function formatOfferMessage(amount: number, note?: string): string {
  const price = Number.isInteger(amount) ? `${amount}` : amount.toFixed(2);
  const offer = `Hi! Would you take $${price} for this?`;
  return note ? `${offer} ${note}` : offer;
}

async function send(client: FacebookClient, listingId: string, message: string) {
  try {
    const result = await client.messageSeller(listingId, message);
    return {
      content: [
        {
          type: "text" as const,
          text: [
            `✅ Message sent to the seller of listing ${listingId}.`,
            "",
            `> ${message}`,
            "",
            `💬 Conversation: ${result.threadUrl}`,
          ].join("\n"),
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: "text" as const,
          text: `Error messaging seller: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      isError: true,
    };
  }
}

export function createMessageSellerHandler(client: FacebookClient) {
  return async (args: { listing_id: string; message: string }) =>
    send(client, args.listing_id, args.message);
}

export function createMakeOfferHandler(client: FacebookClient) {
  return async (args: { listing_id: string; amount: number; note?: string }) =>
    send(client, args.listing_id, formatOfferMessage(args.amount, args.note));
}
