"""Agent jobs (docs/agent-jobs-plan.md): recurring work someone gave the agent, scheduled here, on the agent's computer.

The platform only keeps the jobs, durably: this computer fetches them at start (a new computer after a move too) and again
when the config's `jobsVersion` changes. Before a slot runs, it is marked run on the platform (`POST .../run`), so a slot
runs once, whichever computer asks first, and a restart never runs it again. A due job enters the one message flow as a
message from its giver (sources.JobSource)."""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

#-- a slot missed while the computer was off runs once, the latest one, if it is this recent; older ones are skipped
CATCH_UP_S = 24 * 3600
#-- how far the schedule looks for a slot (a job set for Feb 29 still finds one)
SEARCH_DAYS = 366 * 8
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]


def job_context(tenant_id: str, agent_id: str) -> str:
    """What a job's content is sealed for: this agent's jobs."""
    return f"agent-job:{tenant_id}:{agent_id}"


class Cron:
    """Five fields, minute hour day month weekday, read as the platform checks them (shared/common/src/cron.ts): `*`, a
    value, a range, a step, names (jan, mon), and lists. A day and a weekday both given: either matches (as cron does)."""

    def __init__(self, text: str) -> None:
        fields = text.split()
        if len(fields) != 5:
            raise ValueError("a schedule has five fields: minute hour day month weekday")
        self.text = text.strip()
        self.minutes = self.field(fields[0], 0, 59)
        self.hours = self.field(fields[1], 0, 23)
        self.days = self.field(fields[2], 1, 31)
        self.months = self.field(fields[3], 1, 12, MONTHS, 1)
        #-- 7 is Sunday too
        self.weekdays = {day % 7 for day in self.field(fields[4], 0, 7, WEEKDAYS, 0)}
        self.any_day, self.any_weekday = fields[2] == "*", fields[4] == "*"

    @staticmethod
    def field(text: str, low: int, high: int, names: list[str] | None = None, first: int = 0) -> set[int]:
        def value(part: str) -> int:
            if names and part.lower() in names:
                return names.index(part.lower()) + first
            if not part.isdigit() or not low <= int(part) <= high:
                raise ValueError(f"bad value in a schedule: {part}")
            return int(part)

        out: set[int] = set()
        for part in text.split(","):
            span, _, step = part.partition("/")
            if step and (not step.isdigit() or int(step) < 1):
                raise ValueError(f"bad step in a schedule: {part}")
            if span == "*":
                start, end = low, high
            else:
                start_text, _, end_text = span.partition("-")
                start = value(start_text)
                end = value(end_text) if end_text else (high if step else start)
            if end < start:
                raise ValueError(f"bad range in a schedule: {part}")
            out.update(range(start, end + 1, int(step) if step else 1))
        return out

    def on(self, day: date) -> bool:
        if day.month not in self.months:
            return False
        in_month, in_week = day.day in self.days, (day.isoweekday() % 7) in self.weekdays
        if self.any_day or self.any_weekday:
            return in_month and in_week
        return in_month or in_week

    def times(self) -> list[tuple[int, int]]:
        return sorted((hour, minute) for hour in self.hours for minute in self.minutes)


def zone_of(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise ValueError(f"not a time zone: {name}") from error


def _slots(cron: Cron, zone: ZoneInfo, around: datetime, step: int):
    """The schedule's times as UTC instants, day by day from `around`'s local day, forward (step 1) or back (step -1). A
    local time a clock change skips is not a slot; one it repeats is a slot once (the first)."""
    day = around.astimezone(zone).date()
    times = cron.times() if step > 0 else list(reversed(cron.times()))
    for _ in range(SEARCH_DAYS):
        if cron.on(day):
            for hour, minute in times:
                local = datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone)
                instant = local.astimezone(timezone.utc)
                if instant.astimezone(zone).replace(tzinfo=None) != local.replace(tzinfo=None):
                    continue
                yield instant
        day += timedelta(days=step)


#-- the most often a job runs (each run is a model turn on the company's key), as the platform checks it
MIN_EVERY_MINUTES = 15


def every_cron(minutes: int, now_ms: int) -> str:
    """A check every `minutes` (at least MIN_EVERY_MINUTES) as a cron, in UTC: never more often than asked, so it is
    rounded up to a step that divides the hour (15, 20, 30) or the day (1, 2, 3, 4, 6, 8, 12 hours, or once a day)."""
    if minutes < MIN_EVERY_MINUTES:
        raise ValueError(f"a job runs at most once every {MIN_EVERY_MINUTES} minutes")
    if minutes <= 30:
        step = next(value for value in (15, 20, 30) if value >= minutes)
        return f"*/{step} * * * *"
    now = datetime.fromtimestamp(now_ms / 1000, timezone.utc)
    hours = -(-minutes // 60)
    if hours >= 24:
        return f"{now.minute} {now.hour} * * *"
    step = next(value for value in (1, 2, 3, 4, 6, 8, 12, 24) if value >= hours)
    return f"{now.minute} */{step} * * *" if step < 24 else f"{now.minute} {now.hour} * * *"


#-- a reminder is for a time within this many days (its cron has no year)
ONCE_MAX_DAYS = 365
#-- a time this close to now isn't "past" (the minute it is now)
PAST_SLACK_MS = 60_000


class PastTime(ValueError):
    """A time asked for has passed in the asker's time zone: a mistake, or they are in another zone now."""


def local_now(zone: ZoneInfo, now_ms: int) -> str:
    return datetime.fromtimestamp(now_ms / 1000, zone).strftime("%a %d %b %Y %H:%M")


def once_cron(at: str, zone: ZoneInfo, now_ms: int) -> str:
    """A reminder's time ("2026-12-06 10:19", in their zone) as the cron of its one slot. A time that has passed is
    refused (PastTime), and so is one more than a year ahead."""
    try:
        local = datetime.strptime(at.strip().replace("T", " ")[:16], "%Y-%m-%d %H:%M").replace(tzinfo=zone)
    except ValueError as error:
        raise ValueError("give the time as YYYY-MM-DD HH:MM, in their time zone") from error
    at_ms = int(local.timestamp() * 1000)
    if at_ms < now_ms - PAST_SLACK_MS:
        raise PastTime(f"{local.strftime('%a %d %b %Y %H:%M')} has already passed for them (it is {local_now(zone, now_ms)} in {zone.key})")
    if at_ms > now_ms + ONCE_MAX_DAYS * 86_400_000:
        raise ValueError(f"a reminder is for a time within {ONCE_MAX_DAYS} days")
    if at_ms <= now_ms:
        #-- this very minute: a slot before the job is set never runs, so it is the next minute
        local = (datetime.fromtimestamp(now_ms / 1000, zone) + timedelta(minutes=1)).replace(second=0, microsecond=0)
    return f"{local.minute} {local.hour} {local.day} {local.month} *"


def check_fixed_date(cron: Cron, zone: ZoneInfo, now_ms: int) -> None:
    """A schedule on one date of the year (day and month fixed, any weekday) whose time just went by today: almost always
    meant for today, so refused (PastTime) rather than set for next year."""
    if cron.any_day or not cron.any_weekday or len(cron.days) != 1 or len(cron.months) != 1:
        return
    last = last_slot(cron, zone, now_ms)
    if last is not None and now_ms - last < 86_400_000 and now_ms - last > PAST_SLACK_MS:
        when = datetime.fromtimestamp(last / 1000, zone).strftime("%a %d %b %Y %H:%M")
        raise PastTime(f"{when} has already passed for them (it is {local_now(zone, now_ms)} in {zone.key}); the next run would be a year away")


def last_slot(cron: Cron, zone: ZoneInfo, at_ms: int) -> int | None:
    """The latest slot at or before a time (ms), or none."""
    at = datetime.fromtimestamp(at_ms / 1000, timezone.utc)
    return next((int(slot.timestamp() * 1000) for slot in _slots(cron, zone, at, -1) if slot <= at), None)


def next_slot(cron: Cron, zone: ZoneInfo, after_ms: int) -> int | None:
    """The first slot after a time (ms), or none."""
    after = datetime.fromtimestamp(after_ms / 1000, timezone.utc)
    return next((int(slot.timestamp() * 1000) for slot in _slots(cron, zone, after, 1) if slot > after), None)


@dataclass
class Job:
    id: str
    cron: str
    timezone: str
    giver: dict
    content: dict
    enabled: bool
    created_at: int
    last_run_at: int = 0
    #-- a reminder: runs once, then the platform turns it off
    once: bool = False
    #-- a check job: the task it serves (the platform removes it when that task ends) and when it stops by itself (ms)
    task_id: str = ""
    expires_at: int = 0
    #-- the opened content (what to do, the project, where it was set), once read
    opened: dict | None = field(default=None, repr=False)
    #-- what the last run left for the next one (where it stopped reading mail), sealed for this agent
    state: dict | None = field(default=None, repr=False)
    #-- the first slot after `_after` (the last run, or when it was set): the loop checks it every few seconds
    _next: int | None = field(default=None, repr=False)
    _after: int = field(default=-1, repr=False)

    @classmethod
    def of(cls, row: dict) -> "Job":
        return cls(id=str(row["id"]), cron=str(row["cron"]), timezone=str(row["timezone"]), giver=dict(row.get("giver") or {}),
                   content=dict(row.get("content") or {}), enabled=bool(row.get("enabled", True)), created_at=int(row.get("createdAt") or 0),
                   last_run_at=int(row.get("lastRunAt") or 0),
                   once=bool(row.get("once")), task_id=str(row.get("taskId") or ""), expires_at=int(row.get("expiresAt") or 0),
                   state=row.get("state") if isinstance(row.get("state"), dict) else None)

    def expired(self, now_ms: int) -> bool:
        return bool(self.expires_at) and now_ms >= self.expires_at

    def due(self, now_ms: int) -> int | None:
        """The slot to run now, if any: the latest one since the job was set and its last run, at most CATCH_UP_S old."""
        if not self.enabled or self.expired(now_ms):
            return None
        after = max(self.last_run_at, self.created_at)
        try:
            cron, zone = Cron(self.cron), zone_of(self.timezone)
            if after != self._after:
                self._next, self._after = next_slot(cron, zone, after), after
            if self._next is None or now_ms < self._next:
                return None
            slot = last_slot(cron, zone, now_ms)
        except ValueError:
            return None
        if slot is None or slot <= after or now_ms - slot > CATCH_UP_S * 1000:
            return None
        return slot


class Schedule:
    """The agent's jobs on this computer. `call` is the platform's (method, path, body); `log` writes a line."""

    def __init__(self, call: Callable[..., Any], log: Callable[[str], None]) -> None:
        self.call, self.log = call, log
        self.jobs: dict[str, Job] = {}
        #-- the platform's jobsVersion they were fetched at; None: not fetched yet
        self.version: int | None = None
        self.lock = threading.RLock()

    def refresh(self, version: int | None = None) -> bool:
        """Fetched from the platform when never fetched, or when the config says they changed. True when fetched."""
        with self.lock:
            if self.version is not None and (version is None or version == self.version):
                return False
            found = self.call("GET", "/agent-runtime/jobs")
            kept = {job.id: job for job in self.jobs.values()}
            self.jobs = {}
            for row in found.get("jobs") or []:
                job = Job.of(row)
                old = kept.get(job.id)
                if old and old.content == job.content:
                    job.opened = old.opened
                #-- a run marked here and not seen by the platform's copy yet
                job.last_run_at = max(job.last_run_at, old.last_run_at if old else 0)
                #-- a state saved here since: the platform's copy may be the older one
                if old and old.state is not None:
                    job.state = old.state
                self.jobs[job.id] = job
            self.version = int(found.get("version") or 0)
            self.log(f"jobs: {len(self.jobs)} scheduled")
            return True

    def due(self, now_ms: int) -> list[tuple[Job, int]]:
        with self.lock:
            return [(job, slot) for job in self.jobs.values() if (slot := job.due(now_ms)) is not None]

    def mark_run(self, job: Job, slot: int) -> bool:
        """Takes the slot on the platform. False: it was run already (another computer, before a restart), or the job is
        paused or gone; either way it isn't asked again here."""
        ran = bool(self.call("POST", f"/agent-runtime/jobs/{job.id}/run", {"slot": slot}).get("ran"))
        with self.lock:
            job.last_run_at = max(job.last_run_at, slot)
            #-- a reminder's one run is taken: the platform turned it off
            if job.once:
                job.enabled = False
        return ran

    # -- the agent's own changes (its tools): on the platform, and here at once ---------------------------------------

    def add(self, cron: str, zone: str, giver: dict, content: dict, once: bool = False, task_id: str = "") -> Job:
        """A job set here. `task_id`: a check job on that task (the platform ties it to the task and ends it after 24 hours)."""
        Cron(cron)
        zone_of(zone)
        row = self.call("POST", "/agent-runtime/jobs", {"cron": cron, "timezone": zone, "giver": giver, "content": content, **({"once": True} if once else {}),
                                                        **({"taskId": task_id} if task_id else {})})
        job = Job.of(row)
        with self.lock:
            self.jobs[job.id] = job
        return job

    def save_state(self, job_id: str, state: dict) -> None:
        """What a run leaves for the next one, sealed already: on the platform (the jobs' version stays), and here."""
        self.call("PUT", f"/agent-runtime/jobs/{job_id}/state", {"state": state})
        with self.lock:
            job = self.jobs.get(job_id)
            if job is not None:
                job.state = state

    def disable(self, job: Job) -> None:
        self.call("PUT", f"/agent-runtime/jobs/{job.id}", {"enabled": False})
        with self.lock:
            job.enabled = False

    def remove(self, job_id: str) -> None:
        self.call("DELETE", f"/agent-runtime/jobs/{job_id}")
        with self.lock:
            self.jobs.pop(job_id, None)

    def describe(self, job: Job, now_ms: int) -> str:
        """One line: when it runs and when next (in its time zone)."""
        zone: Any = timezone.utc
        try:
            zone = zone_of(job.timezone)
            upcoming = next_slot(Cron(job.cron), zone, now_ms)
        except ValueError:
            upcoming = None
        when = datetime.fromtimestamp(upcoming / 1000, zone).strftime("%a %d %b %Y %H:%M") if upcoming else "never"
        if job.once:
            return f"once, at {when} ({job.timezone})" if job.enabled else f"once ({job.timezone}), done"
        if job.expired(now_ms):
            return f"`{job.cron}` ({job.timezone}), ended"
        ends = (", until " + datetime.fromtimestamp(job.expires_at / 1000, zone).strftime("%a %d %b %Y %H:%M")) if job.expires_at else ""
        return f"`{job.cron}` ({job.timezone}), next {when}{ends}{'' if job.enabled else ', paused'}"
