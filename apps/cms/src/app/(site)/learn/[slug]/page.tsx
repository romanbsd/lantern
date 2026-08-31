import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { getPayload } from "payload";
import config from "@payload-config";
import { projectSlugForHost } from "../../../../project-hosts";

export default async function LearnPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const projectSlug = projectSlugForHost((await headers()).get("host"));
  if (!projectSlug) notFound();
  const payload = await getPayload({ config });
  const result = await payload.find({
    collection: "learn-pages",
    depth: 0,
    limit: 1,
    overrideAccess: false,
    where: {
      and: [
        { slug: { equals: slug } },
        { projectSlug: { equals: projectSlug } },
        { _status: { equals: "published" } },
      ],
    },
  });
  const page = result.docs[0];
  if (!page) notFound();
  return (
    <main>
      <article>
        <h1>{String(page.title)}</h1>
        <div style={{ whiteSpace: "pre-wrap" }}>{String(page.content)}</div>
      </article>
    </main>
  );
}
