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
  const seo =
    page.seo && typeof page.seo === "object"
      ? (page.seo as Record<string, unknown>)
      : {};
  return (
    <main>
      <article>
        <p>Authenticated draft preview · {locale}</p>
        <h1>{String(page.title)}</h1>
        {page.excerpt ? <p>{String(page.excerpt)}</p> : null}
        <div style={{ whiteSpace: "pre-wrap" }}>{String(page.content)}</div>
        <hr />
        <dl>
          <dt>SEO title</dt>
          <dd>{String(seo.title ?? "")}</dd>
          <dt>SEO description</dt>
          <dd>{String(seo.description ?? "")}</dd>
          <dt>Canonical path</dt>
          <dd>{String(seo.canonicalPath ?? "")}</dd>
        </dl>
      </article>
    </main>
  );
}
