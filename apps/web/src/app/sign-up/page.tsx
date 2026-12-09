import { AuthCard } from "@/components/auth-card";
import { sanitizeCallbackUrl } from "@/lib/permissions";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const rawNext = Array.isArray(sp.next) ? sp.next[0] : sp.next;
  const githubEnabled = Boolean(
    process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim()
  );

  return (
    <AuthCard
      mode="sign-up"
      githubEnabled={githubEnabled}
      callbackUrl={sanitizeCallbackUrl(rawNext, "/")}
    />
  );
}