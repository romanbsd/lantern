# W02j — native late-result cancellation and budget refusal

Status: implementing; no live spending or production enablement.

Use the existing fresh Ubuntu same-host bootstrap, real pg-boss admission and
separate fixture worker with production runtime/host/store/budget/audit adapters.
A fixture-only IPC barrier holds the handler after Eve output and settlement are
durable, before canonical completion. Cancel through `AgentRunCoordinator`, then
release exactly that run. No new turn, job unlocking or forced state transition.

| Adverse case                           | Independent expectation                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| Cancellation after provider completion | Cancelled run/job retain original session/output and one result/settlement         |
| Accounting                             | Positive synthetic cost equals one micro per token; no provider spend              |
| Late output                            | One `cancelledAfterExecution` result and scoped cancellation audit                 |
| Malformed/foreign release              | Refuse or ignore without releasing the owned barrier                               |
| Barrier timeout/cleanup                | Fail proof, retain primary/cleanup failures; never certify partial evidence        |
| Exhausted separate application         | Budget refusal before HTTP dispatch; no session/reservation/effect                 |
| Budget denial retry                    | Terminal canonical refusal, no retry that mislabels it as unknown session creation |
| Actual database/transport failure      | Still retryable; do not classify all exceptions as policy denials                  |

Run configured OCR on committed source, fix verified findings in batches, then
stable build → real PostgreSQL → quality. Exercise the actual Ubuntu container
and require successful exit plus independent domain, queue and effect assertions.
Native ambiguity and foreign-scope permutations remain W02k. Delivery targets
remain 1/8 (12.5%) and production gates 0/6 until their stated exits are earned.
