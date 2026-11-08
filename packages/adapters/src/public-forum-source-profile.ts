/** Browser-safe, reviewed configuration shared by setup and server authority. */
export const publicForumSourceProfile = Object.freeze({
  provider: "public-forum",
  sourceId: "permies-fungi",
  revision: "permies-public-read-2026-11-08-v1",
  origin: "https://permies.com",
  discoveryUrls: ["https://permies.com/f/39/fungi"],
  allowedHosts: ["permies.com"],
  allowedPathPrefixes: ["/f/39/fungi", "/t/"],
  threadPathPrefix: "/t/",
  threadPathShape: "numeric-topic-id",
  scope: "bounded-public-read-short-redacted-internal-excerpt",
  licenseClaim: "none",
  policyEvidence: [
    {
      url: "https://permies.com/robots.txt",
      sha256:
        "d1db5821100198dd1466bf8d3abb1d3944ddac0b066b4794c2303aaf11325e08",
      reviewedAt: "2026-11-08",
      disallowedPathPrefixes: ["/forums/rss/", "/forums/search/"],
    },
    {
      url: "https://permies.com/wiki/permies-faq",
      sha256:
        "67dbc1cabe664cebef514a2d73a9fc5e1456512fb163769235d3a79ca19441e5",
      reviewedAt: "2026-11-08",
      scope:
        "faq-and-deletion-policy-reference; no automated-read license claim",
    },
    {
      url: "https://permies.com/wiki/220744/Concise-Guide-Permies-Publishing-Standards",
      sha256:
        "f05719c9edf96e8e86dac6f3265421a8e5caefd66349875c79a4393dafded306",
      reviewedAt: "2026-11-08",
      scope: "copyright restriction; no republication permission claimed",
    },
  ],
} as const);
