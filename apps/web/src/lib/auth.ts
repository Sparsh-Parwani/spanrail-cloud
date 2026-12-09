import "server-only";
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { checkout, polar, portal, webhooks } from "@polar-sh/better-auth";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";
import { ensureOrgDefaults } from "@/dal/org";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getAppBaseUrl } from "@/lib/env";
import { ac, roles } from "@/lib/permissions";
import {
  deriveWebhookIdFromPayload,
  getPolarProducts,
  getPolarWebhookSecret,
  isPolarConfigured,
  polarClient,
  processPolarWebhookIdempotently,
} from "@/lib/polar";

function buildTrustedOrigins(): string[] {
  const origins = new Set<string>([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
  ]);
  const candidates = [
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : undefined,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.length > 0) {
      origins.add(candidate.replace(/\/$/, ""));
    }
  }
  return Array.from(origins);
}

const githubClientId = process.env.GITHUB_CLIENT_ID?.trim();
const githubClientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();

const polarProducts = getPolarProducts();

export const auth = betterAuth({
  appName: "Spanrail Cloud",
  baseURL: getAppBaseUrl(),
  secret: process.env.BETTER_AUTH_SECRET || "spanrail_dev_only_fallback_secret_change_me",
  trustedOrigins: buildTrustedOrigins(),
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      organization: schema.organization,
      member: schema.member,
      invitation: schema.invitation,
      apikey: schema.apikey,
      userRelations: schema.userRelations,
      sessionRelations: schema.sessionRelations,
      accountRelations: schema.accountRelations,
      organizationRelations: schema.organizationRelations,
      memberRelations: schema.memberRelations,
      invitationRelations: schema.invitationRelations,
    },
  }),
  advanced: {
    database: {
      joins: true,
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
  },
  ...(githubClientId && githubClientSecret
    ? {
        socialProviders: {
          github: {
            clientId: githubClientId,
            clientSecret: githubClientSecret,
          },
        },
      }
    : {}),
  plugins: [
    organization({
      ac,
      roles,
      creatorRole: "owner",
      organizationHooks: {
        afterCreateOrganization: async ({ organization: createdOrg }) => {
          await ensureOrgDefaults(createdOrg.id);
        },
      },
    }),
    apiKey({
      references: "organization",
      defaultPrefix: "sr_live_",
      requireName: true,
      rateLimit: {
        enabled: true,
        timeWindow: 60_000,
        maxRequests: 120,
      },
    }),
    polar({
      client: polarClient,
      createCustomerOnSignUp: isPolarConfigured(),
      use: [
        portal({
          returnUrl: `${getAppBaseUrl()}/billing`,
        }),
        webhooks({
          secret: getPolarWebhookSecret(),
          onPayload: async (payload) => {
            const eventType = typeof payload.type === "string" ? payload.type : "unknown";
            const webhookId = deriveWebhookIdFromPayload(eventType, payload.data);
            await processPolarWebhookIdempotently({
              webhookId,
              eventType,
              payload: payload as unknown as Record<string, unknown>,
            });
          },
        }),
        ...(polarProducts.length > 0
          ? [
              checkout({
                products: polarProducts,
                successUrl: "/billing?checkout_id={CHECKOUT_ID}",
                authenticatedUsersOnly: true,
              }),
            ]
          : []),
      ],
    }),
    // nextCookies() MUST remain strictly last in plugins array
    nextCookies(),
  ],
});

export type BetterAuthSession = typeof auth.$Infer.Session;