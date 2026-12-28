import "server-only";
import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { polar, portal, webhooks } from "@polar-sh/better-auth";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";
import { ensureOrgDefaults } from "@/dal/org";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
  getAppBaseUrl,
  getBetterAuthSecret,
  getPolarWebhookSecretOrNull,
  getTrustedOrigins,
} from "@/lib/env";
import { ac, roles } from "@/lib/permissions";
import {
  deriveWebhookIdFromPayload,
  getPolarCore,
  isPolarConfigured,
  processPolarWebhookIdempotently,
} from "@/lib/polar";

const githubClientId = process.env.GITHUB_CLIENT_ID?.trim();
const githubClientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
const verifiedWebhookSecret = getPolarWebhookSecretOrNull();

export const auth = betterAuth({
  appName: "Spanrail Cloud",
  baseURL: getAppBaseUrl(),
  secret: getBetterAuthSecret(),
  trustedOrigins: getTrustedOrigins(),
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.user,
      session: schema.session,
      account: schema.account,
      verification: schema.verification,
      rateLimit: schema.rateLimit,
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
  rateLimit: {
    enabled: true,
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 10 },
      "/sign-up/email": { window: 60, max: 5 },
    },
  },
  advanced: {
    database: {
      joins: true,
    },
    ipAddress: {
      ipAddressHeaders: ["x-vercel-forwarded-for", "x-real-ip"],
    },
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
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
      // verifyOrgApiKeyHeader counts each key's calls, so it can answer 429 instead of 401.
      rateLimit: { enabled: false },
    }),
    polar({
      client: getPolarCore(),
      createCustomerOnSignUp: isPolarConfigured(),
      use: [
        portal({
          returnUrl: `${getAppBaseUrl()}/billing`,
        }),
        // Only register Polar webhooks endpoint when a real signing secret is configured
        ...(verifiedWebhookSecret
          ? [
              webhooks({
                secret: verifiedWebhookSecret,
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
            ]
          : []),
      ],
    }),
    // nextCookies() MUST remain strictly last in plugins array
    nextCookies(),
  ],
});

export type BetterAuthSession = typeof auth.$Infer.Session;