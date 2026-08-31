import { useState, type SyntheticEvent } from "react";
import {
  CreateApplicationRequestSchema,
  type CreateApplicationRequest,
} from "@lantern/contracts";
import { usdToMicros } from "../money.js";

export function NewApplicationForm({
  onCreate,
}: {
  onCreate: (input: CreateApplicationRequest) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [summary, setSummary] = useState("");
  const [publicHost, setPublicHost] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("100");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const monthlyLimitMicros = usdToMicros(budgetUsd);
    if (monthlyLimitMicros === null) {
      setError(
        "Enter a non-negative USD amount with at most six decimal places.",
      );
      return;
    }
    const parsed = CreateApplicationRequestSchema.safeParse({
      name,
      slug,
      monthlyLimitMicros,
      configuration: {
        productSummary: summary,
        publicHost: publicHost.trim() || null,
      },
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ?? "Invalid application details.",
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate(parsed.data);
      setName("");
      setSlug("");
      setSummary("");
      setPublicHost("");
      setBudgetUsd("100");
      setOpen(false);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to create application.",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Add application
      </button>
    );
  }

  return (
    <form
      className="new-application-form"
      onSubmit={(event) => void submit(event)}
    >
      <h3>New application</h3>
      <label htmlFor="application-name">Name</label>
      <input
        id="application-name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        required
      />
      <label htmlFor="application-slug">Slug</label>
      <input
        id="application-slug"
        value={slug}
        onChange={(event) => setSlug(event.target.value)}
        placeholder="my-application"
        required
      />
      <label htmlFor="application-summary">Product summary</label>
      <textarea
        id="application-summary"
        value={summary}
        onChange={(event) => setSummary(event.target.value)}
        required
      />
      <label htmlFor="application-host">Public host (optional)</label>
      <input
        id="application-host"
        value={publicHost}
        onChange={(event) => setPublicHost(event.target.value)}
        placeholder="app.example.com"
      />
      <label htmlFor="application-budget">Monthly ceiling (USD)</label>
      <input
        id="application-budget"
        inputMode="decimal"
        value={budgetUsd}
        onChange={(event) => setBudgetUsd(event.target.value)}
        required
      />
      {error ? <p role="alert">{error}</p> : null}
      <div>
        <button type="submit" disabled={saving}>
          {saving ? "Creating..." : "Create draft"}
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}
