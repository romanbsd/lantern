# Typed lint coverage for the CMS

## Outcome and scope

Remove the historical CMS lint blind spot without weakening backend rules or
silently accepting ignored files. Reuse the installed ESLint/typescript-eslint
stack and the real CMS TypeScript project. No dependencies or UI redesign.

At base `5c26d69`, root lint ignores all `apps/cms/**`; the CMS has no lint
script. A diagnostic run over 112 production source files found 173 errors in
35 files, including generated Payload types. The exclusion originates in the
initial commit, not a documented current architectural constraint.

## Implementation batches

1. Include authored CMS `src/**/*.ts` and `src/**/*.tsx` in root lint using its
   own TS project. Exclude generated `src/payload-types.ts`, tests, build outputs,
   and framework/config files explicitly; do not claim coverage of them. Add a
   package lint command using the same root configuration with warnings fatal.
2. Correct typed helpers, collection hooks and public/preview/readiness routes.
   Preserve authentication and content escaping; display typed SEO text rather
   than stringifying unknown objects. Preserve failure causes in readiness.
3. Correct component findings in place: real submit-event types, explicit
   numeric formatting, justified narrowing, bound browser APIs, and synchronous
   React event callbacks that dispatch existing error-handled async operations.
   Do not introduce blanket rule waivers or change retry/policy semantics.
4. Add executable lint coverage/refusal checks and behavior regressions for
   semantic changes; run the existing CMS interaction suite.

## Adverse cases and acceptance

| Case                              | Required evidence                                                   |
| --------------------------------- | ------------------------------------------------------------------- |
| CMS file accidentally ignored     | Real ESLint API coverage check fails                                |
| Typed rules accidentally disabled | Injected invalid promise handler is rejected                        |
| Generated types selected          | Explicit generated-file exclusion is asserted                       |
| Nested diff object/array/null     | Exact structured rendered values, never object coercion             |
| Invalid/ambiguous async command   | Existing retry identity, refusal and interaction tests remain green |
| Readiness rejects a non-Error     | Wrapped error retains cause; no silent success                      |

Root lint and the CMS package command must both actually lint authored source.
Run `pnpm --filter @lantern/cms lint` for the same strict source rules locally.
Draft preview tests cover missing/null/malformed SEO despite required generated
types; refusal tests cover nullable error messages without creating uncertain
retries. Shared `readinessIssueMessage` reads only actual string messages.
Existing tests, typechecks, coverage thresholds, production build and serialized
PostgreSQL gates remain unchanged. Review the committed range with configured
OCR; tests and documentation require local inspection too. This is development
validation coverage, not a new business outcome or production certificate.
