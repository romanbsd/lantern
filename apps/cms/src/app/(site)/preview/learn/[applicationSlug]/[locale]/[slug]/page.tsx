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
  const seo = page.seo;
  return (
    <main>
      <article>
        <p>Authenticated draft preview · {locale}</p>
        <h1>{page.title}</h1>
        {page.excerpt ? <p>{page.excerpt}</p> : null}
        <div style={{ whiteSpace: "pre-wrap" }}>{page.content}</div>
        <hr />
        <dl>
          <dt>SEO title</dt>
          <dd>{seo.title}</dd>
          <dt>SEO description</dt>
          <dd>{seo.description}</dd>
          <dt>Canonical path</dt>
          <dd>{seo.canonicalPath}</dd>
        </dl>
      </article>
    </main>
  );
}
