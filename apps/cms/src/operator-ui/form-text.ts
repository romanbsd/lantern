/** File inputs are not valid text for policy fields; let the schema reject them. */
export function formText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
