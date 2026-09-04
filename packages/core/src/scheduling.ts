import { createHash } from "node:crypto";
import { CronExpressionParser } from "cron-parser";
import type {
  RunSchedule,
  RunScheduleInput,
  ScheduleMisfirePolicy,
} from "@lantern/contracts";

export const maximumScheduleScanOccurrences = 100_000;

export class InvalidScheduleError extends Error {}

export type PlannedOccurrence = {
  scheduledAt: string;
  dueAt: string;
};

export type ScheduleTickPlan = {
  occurrences: readonly PlannedOccurrence[];
  skippedOccurrences: number;
  nextScheduledAt: string;
  nextRunAt: string;
};

type ScheduleDefinition = Pick<
  RunSchedule,
  | "id"
  | "cronExpression"
  | "timezone"
  | "jitterSeconds"
  | "misfirePolicy"
  | "misfireGraceSeconds"
  | "maxCatchUpRuns"
  | "nextScheduledAt"
>;

export function validateScheduleInput(
  input: RunScheduleInput,
  scheduleId: string,
  after: Date,
): PlannedOccurrence {
  assertTimeZone(input.timezone);
  assertFiveFieldCron(input.cronExpression);
  const scheduledAt = nextScheduledAt(
    input.cronExpression,
    input.timezone,
    after,
    scheduleId,
  );
  return {
    scheduledAt: scheduledAt.toISOString(),
    dueAt: dueAt(scheduledAt, scheduleId, input.jitterSeconds).toISOString(),
  };
}

export function planScheduleTick(
  schedule: ScheduleDefinition,
  now: Date,
): ScheduleTickPlan {
  assertTimeZone(schedule.timezone);
  assertFiveFieldCron(schedule.cronExpression);
  if (!Number.isFinite(now.getTime())) {
    throw new InvalidScheduleError("Scheduler time must be a valid date");
  }

  const due: PlannedOccurrence[] = [];
  let scheduledAt = new Date(schedule.nextScheduledAt);
  if (!Number.isFinite(scheduledAt.getTime())) {
    throw new InvalidScheduleError("Stored next schedule time is invalid");
  }

  for (let scanned = 0; ; scanned += 1) {
    const scheduledDueAt = dueAt(
      scheduledAt,
      schedule.id,
      schedule.jitterSeconds,
    );
    if (scheduledDueAt.getTime() > now.getTime()) break;
    if (scanned >= maximumScheduleScanOccurrences) {
      throw new InvalidScheduleError(
        `Schedule exceeds the ${String(maximumScheduleScanOccurrences)} occurrence scan bound`,
      );
    }
    due.push({
      scheduledAt: scheduledAt.toISOString(),
      dueAt: scheduledDueAt.toISOString(),
    });
    scheduledAt = nextScheduledAt(
      schedule.cronExpression,
      schedule.timezone,
      scheduledAt,
      schedule.id,
    );
  }

  const occurrences = selectOccurrences(
    due,
    schedule.misfirePolicy,
    schedule.misfireGraceSeconds,
    schedule.maxCatchUpRuns,
    now,
  );
  return {
    occurrences,
    skippedOccurrences: due.length - occurrences.length,
    nextScheduledAt: scheduledAt.toISOString(),
    nextRunAt: dueAt(
      scheduledAt,
      schedule.id,
      schedule.jitterSeconds,
    ).toISOString(),
  };
}

function selectOccurrences(
  due: readonly PlannedOccurrence[],
  policy: ScheduleMisfirePolicy,
  graceSeconds: number,
  maxCatchUpRuns: number,
  now: Date,
): readonly PlannedOccurrence[] {
  if (due.length === 0) return [];
  const latest = due[due.length - 1];
  if (!latest) return [];
  if (policy === "skip") {
    return now.getTime() - new Date(latest.dueAt).getTime() <=
      graceSeconds * 1_000
      ? [latest]
      : [];
  }
  if (policy === "latest") return [latest];
  return due.slice(-maxCatchUpRuns);
}

function nextScheduledAt(
  expression: string,
  timezone: string,
  after: Date,
  scheduleId: string,
): Date {
  try {
    return CronExpressionParser.parse(expression, {
      currentDate: after,
      tz: timezone,
      hashSeed: scheduleId,
    })
      .next()
      .toDate();
  } catch (error) {
    throw new InvalidScheduleError(
      `Invalid cron expression or timezone: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function dueAt(
  scheduledAt: Date,
  scheduleId: string,
  jitterSeconds: number,
): Date {
  if (jitterSeconds === 0) return new Date(scheduledAt);
  const digest = createHash("sha256")
    .update(scheduleId)
    .update("\0")
    .update(scheduledAt.toISOString())
    .digest();
  const jitter = digest.readUInt32BE(0) % (jitterSeconds + 1);
  return new Date(scheduledAt.getTime() + jitter * 1_000);
}

function assertFiveFieldCron(expression: string): void {
  if (expression.trim().split(/\s+/u).length !== 5) {
    throw new InvalidScheduleError(
      "Schedule cadence must use five-field minute-level cron syntax",
    );
  }
}

function assertTimeZone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
  } catch {
    throw new InvalidScheduleError(`Invalid IANA timezone: ${timezone}`);
  }
}
