const CRAWLER_UA_RE =
  /bot|crawler|spider|slurp|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|linkedinbot|embedly|quora|pinterest|bingpreview|google-inspectiontool/i;

/** Search crawlers and link previews read the pages, but never get a demo workspace of their own. */
export function isCrawler(userAgent: string | null): boolean {
  return !!userAgent && CRAWLER_UA_RE.test(userAgent) && !userAgent.includes("HeadlessChrome");
}
