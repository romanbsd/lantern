/** Canonical operator workspace route; callers bind application scope before use. */
export function externalActionAdmissionsPath(applicationId: string): string {
  return `/applications/${applicationId}/autonomy/external-admissions`;
}
