import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getPayload } from "payload";
import config from "../../../../../../../../payload.config";

export const dynamic = "force-dynamic";

export default async function LearnPagePreview({
  params,
}: {
  params: Promise<{
    applicationSlug: string;
    locale: string;
    slug: string;
  }>;
}) {
  const requestHeaders = await headers();
  const payload = await getPayload({ config });
  const authentication = await payload.auth({ headers: requestHeaders });
  if (!authentication.user) notFound();
  const { applicationSlug, locale, slug } = await params;
  const result = await payload.find({
    collection: "learn-pages",
    depth: 1,
    draft: true,
    limit: 1,
    overrideAccess: true,
    where: {
      and: [
        { applicationSlug: { equals: applicationSlug } },
        { locale: { equals: locale } },
        { slug: { equals: slug } },
        { archivedAt: { exists: false } },
      ],
    },
  });
  const page = result.docs[0];
  if (!page) notFound();
  // Payload can save incomplete drafts without validating required fields.
  const rawSeo: unknown = page.seo;
  const seo =
    typeof rawSeo === "object" && rawSeo !== null
      ? (rawSeo as Record<string, unknown>)
      : {};
  return (
    <main>
      <article>
        <p className="site-eyebrow">Authenticated draft preview · {locale}</p>
        <h1>{page.title}</h1>
        {page.excerpt ? <p className="site-excerpt">{page.excerpt}</p> : null}
        <div className="site-content">{page.content}</div>
        <hr />
        <dl>
          <dt>SEO title</dt>
          <dd>{typeof seo.title === "string" ? seo.title : ""}</dd>
          <dt>SEO description</dt>
          <dd>{typeof seo.description === "string" ? seo.description : ""}</dd>
          <dt>Canonical path</dt>
          <dd>
            {typeof seo.canonicalPath === "string" ? seo.canonicalPath : ""}
          </dd>
        </dl>
      </article>
    </main>
  );
}
