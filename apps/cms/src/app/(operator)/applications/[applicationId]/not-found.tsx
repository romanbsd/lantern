import Link from "next/link";

export default function ApplicationNotFound() {
  return (
    <main className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">
        Application not found
      </h1>
      <p className="text-sm leading-6 text-lantern-ink/65">
        That application does not exist.
      </p>
      <Link
        href="/applications"
        className="inline-flex rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink"
      >
        Back to applications
      </Link>
    </main>
  );
}
