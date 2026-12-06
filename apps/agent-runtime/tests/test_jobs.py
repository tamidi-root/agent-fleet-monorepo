"""Agent jobs on the computer (jobs.py): the schedule's syntax, its slots in a time zone, what is due, and the platform's copy."""

import unittest
from datetime import datetime, timezone
from unittest import mock
from zoneinfo import ZoneInfo

from agent_runtime.jobs import CATCH_UP_S, Cron, Job, PastTime, Schedule, check_fixed_date, every_cron, last_slot, next_slot, once_cron, zone_of

HCM = ZoneInfo("Asia/Ho_Chi_Minh")
NY = ZoneInfo("America/New_York")


def ms(year: int, month: int, day: int, hour: int = 0, minute: int = 0, zone: ZoneInfo = HCM) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=zone).timestamp() * 1000)


def local(at_ms: int, zone: ZoneInfo = HCM) -> datetime:
    return datetime.fromtimestamp(at_ms / 1000, zone).replace(tzinfo=None)


class CronTest(unittest.TestCase):
    def test_every_form_of_a_field(self) -> None:
        cron = Cron("5,35 9-11/2 1,15 jan-mar mon-fri")
        self.assertEqual(cron.minutes, {5, 35})
        self.assertEqual(cron.hours, {9, 11})
        self.assertEqual(cron.days, {1, 15})
        self.assertEqual(cron.months, {1, 2, 3})
        self.assertEqual(cron.weekdays, {1, 2, 3, 4, 5})
        self.assertEqual(Cron("0 */6 * * *").hours, {0, 6, 12, 18})
        self.assertEqual(Cron("0 9 5/10 * *").days, {5, 15, 25})
        #-- 7 is Sunday too
        self.assertEqual(Cron("0 9 * * 7").weekdays, {0})
        self.assertEqual(Cron("0 9 * * SUN,sat").weekdays, {0, 6})

    def test_a_bad_schedule_is_refused(self) -> None:
        for text in ("0 9 * *", "60 9 * * *", "0 24 * * *", "0 9 0 * *", "0 9 * 13 *", "0 9 * * 8", "0 9 */0 * *", "5-1 9 * * *", "0 9 * * funday"):
            with self.assertRaises(ValueError, msg=text):
                Cron(text)
        with self.assertRaises(ValueError):
            zone_of("Mars/Olympus")

    def test_a_day_and_a_weekday_both_given_either_matches(self) -> None:
        cron = Cron("0 9 1 * mon")
        self.assertTrue(cron.on(datetime(2026, 12, 1).date()))  # a Tuesday, the 1st
        self.assertTrue(cron.on(datetime(2026, 12, 7).date()))  # a Monday
        self.assertFalse(cron.on(datetime(2026, 12, 8).date()))
        #-- one of them `*`: both must match
        self.assertFalse(Cron("0 9 * * mon").on(datetime(2026, 12, 1).date()))


class SlotTest(unittest.TestCase):
    def test_weekdays_at_nine_in_their_time_zone(self) -> None:
        cron = Cron("0 9 * * 1-5")
        friday_noon = ms(2026, 12, 4, 12)
        self.assertEqual(local(last_slot(cron, HCM, friday_noon)), datetime(2026, 12, 4, 9, 0))
        #-- the weekend skipped
        self.assertEqual(local(next_slot(cron, HCM, friday_noon)), datetime(2026, 12, 7, 9, 0))
        #-- 9:00 in Ho Chi Minh City is 2:00 UTC
        self.assertEqual(datetime.fromtimestamp(last_slot(cron, HCM, friday_noon) / 1000, timezone.utc).hour, 2)
        #-- exactly on a slot: that slot is the last, the next is after it
        nine = ms(2026, 12, 4, 9)
        self.assertEqual(last_slot(cron, HCM, nine), nine)
        self.assertEqual(local(next_slot(cron, HCM, nine)), datetime(2026, 12, 7, 9, 0))

    def test_a_clock_change_skips_a_missing_time_and_runs_a_repeated_one_once(self) -> None:
        #-- New York, 8 March 2026: 2:00 jumps to 3:00, so 2:30 doesn't happen that day
        cron = Cron("30 2 * * *")
        after = ms(2026, 3, 7, 12, zone=NY)
        self.assertEqual(local(next_slot(cron, NY, after), NY), datetime(2026, 3, 9, 2, 30))
        #-- 1 November 2026: 1:00-2:00 happens twice; 1:30 is one slot
        cron = Cron("30 1 * * *")
        first = next_slot(cron, NY, ms(2026, 10, 31, 12, zone=NY))
        self.assertEqual(local(first, NY), datetime(2026, 11, 1, 1, 30))
        self.assertEqual(local(next_slot(cron, NY, first), NY), datetime(2026, 11, 2, 1, 30))

    def test_a_date_that_rarely_comes_is_found(self) -> None:
        leap = next_slot(Cron("0 9 29 2 *"), HCM, ms(2026, 12, 1))
        self.assertEqual(local(leap), datetime(2028, 2, 29, 9, 0))
        self.assertIsNone(next_slot(Cron("0 9 31 2 *"), HCM, ms(2026, 12, 1)))


def job(**extra) -> Job:
    row = {"id": "j1", "cron": "0 9 * * *", "timezone": "Asia/Ho_Chi_Minh", "giver": {"userId": "u1"}, "content": {"sealed": 1}, "enabled": True,
           "createdAt": ms(2026, 12, 1, 8)}
    row.update(extra)
    return Job.of(row)


class DueTest(unittest.TestCase):
    def test_due_once_its_slot_comes_and_not_again_after_a_run(self) -> None:
        one = job()
        self.assertIsNone(one.due(ms(2026, 12, 1, 8, 59)))
        self.assertEqual(one.due(ms(2026, 12, 1, 9, 0)), ms(2026, 12, 1, 9))
        one.last_run_at = ms(2026, 12, 1, 9)
        self.assertIsNone(one.due(ms(2026, 12, 1, 15)))
        self.assertEqual(one.due(ms(2026, 12, 2, 9, 1)), ms(2026, 12, 2, 9))

    def test_a_slot_before_it_was_set_never_runs(self) -> None:
        self.assertIsNone(job(createdAt=ms(2026, 12, 1, 10)).due(ms(2026, 12, 1, 11)))

    def test_slots_missed_while_off_run_once_the_latest_and_only_if_recent(self) -> None:
        one = job()
        #-- off from the 1st, back on the 3rd at 10:00: the 2nd and the 3rd were missed, the 3rd's runs
        self.assertEqual(one.due(ms(2026, 12, 3, 10)), ms(2026, 12, 3, 9))
        weekly = job(cron="0 9 * * 1", createdAt=ms(2026, 11, 1))
        #-- Monday's slot, missed by more than a day: skipped; the next Monday runs
        self.assertIsNone(weekly.due(ms(2026, 12, 7, 9) + (CATCH_UP_S + 60) * 1000))
        self.assertEqual(weekly.due(ms(2026, 12, 14, 9, 5)), ms(2026, 12, 14, 9))

    def test_a_paused_or_broken_job_is_never_due(self) -> None:
        self.assertIsNone(job(enabled=False).due(ms(2026, 12, 2, 9)))
        self.assertIsNone(job(timezone="Mars/Olympus").due(ms(2026, 12, 2, 9)))


class ScheduleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.rows = [{"id": "j1", "cron": "0 9 * * *", "timezone": "Asia/Ho_Chi_Minh", "giver": {"userId": "u1"}, "content": {"sealed": 1}, "enabled": True,
                      "createdAt": ms(2026, 12, 1, 8)}]
        self.version = 5
        self.calls = []

        def call(method, path, body=None):
            self.calls.append((method, path, body))
            if path == "/agent-runtime/jobs" and method == "GET":
                return {"version": self.version, "jobs": [dict(row) for row in self.rows]}
            if path.endswith("/run"):
                return {"ran": True}
            if method == "POST":
                return {**body, "id": "j2", "enabled": True, "createdAt": 1}
            return {}

        self.schedule = Schedule(call, lambda _: None)

    def gets(self) -> int:
        return sum(1 for method, path, _ in self.calls if method == "GET")

    def test_fetched_at_start_and_again_only_when_the_version_changes(self) -> None:
        self.assertTrue(self.schedule.refresh(None))
        self.assertFalse(self.schedule.refresh(None))
        self.assertFalse(self.schedule.refresh(5))
        self.version = 6
        self.assertTrue(self.schedule.refresh(6))
        self.assertEqual(self.gets(), 2)

    def test_what_was_read_and_run_here_is_kept_over_a_fetch(self) -> None:
        self.schedule.refresh()
        job = self.schedule.jobs["j1"]
        job.opened = {"what": "the status"}
        self.assertTrue(self.schedule.mark_run(job, ms(2026, 12, 1, 9)))
        self.assertEqual(self.calls[-1], ("POST", "/agent-runtime/jobs/j1/run", {"slot": ms(2026, 12, 1, 9)}))
        self.version = 6
        self.schedule.refresh(6)
        again = self.schedule.jobs["j1"]
        self.assertEqual((again.opened, again.last_run_at), ({"what": "the status"}, ms(2026, 12, 1, 9)))
        #-- changed content is read again
        self.rows[0]["content"] = {"sealed": 2}
        self.version = 7
        self.schedule.refresh(7)
        self.assertIsNone(self.schedule.jobs["j1"].opened)

    def test_a_moved_agent_reads_the_last_run_from_the_platform(self) -> None:
        self.rows[0]["lastRunAt"] = ms(2026, 12, 2, 9)
        self.schedule.refresh()
        self.assertEqual(self.schedule.due(ms(2026, 12, 2, 10)), [])
        self.assertEqual([slot for _, slot in self.schedule.due(ms(2026, 12, 3, 9))], [ms(2026, 12, 3, 9)])

    def test_its_own_changes_reach_the_platform_and_apply_at_once(self) -> None:
        self.schedule.refresh()
        added = self.schedule.add("0 8 * * 1", "UTC", {"agentId": "pm"}, {"sealed": 3})
        self.assertEqual(self.calls[-1], ("POST", "/agent-runtime/jobs", {"cron": "0 8 * * 1", "timezone": "UTC", "giver": {"agentId": "pm"}, "content": {"sealed": 3}}))
        self.assertIn(added.id, self.schedule.jobs)
        with self.assertRaises(ValueError):
            self.schedule.add("0 8 * *", "UTC", {}, {})
        self.schedule.disable(self.schedule.jobs["j1"])
        self.assertEqual(self.calls[-1], ("PUT", "/agent-runtime/jobs/j1", {"enabled": False}))
        self.assertFalse(self.schedule.jobs["j1"].enabled)
        self.schedule.remove("j1")
        self.assertEqual(self.calls[-1][:2], ("DELETE", "/agent-runtime/jobs/j1"))
        self.assertNotIn("j1", self.schedule.jobs)

    def test_described_by_when_it_runs_next(self) -> None:
        self.schedule.refresh()
        with mock.patch("agent_runtime.jobs.datetime", wraps=datetime):
            line = self.schedule.describe(self.schedule.jobs["j1"], ms(2026, 12, 1, 12))
        self.assertEqual(line, "`0 9 * * *` (Asia/Ho_Chi_Minh), next Wed 02 Dec 2026 09:00")

    def test_a_reminder_runs_once_and_then_is_done(self) -> None:
        self.rows[0].update(cron="19 17 6 12 *", once=True, createdAt=ms(2026, 12, 6, 16))
        self.schedule.refresh()
        job = self.schedule.jobs["j1"]
        self.assertEqual(self.schedule.describe(job, ms(2026, 12, 6, 16)), "once, at Sun 06 Dec 2026 17:19 (Asia/Ho_Chi_Minh)")
        ((due, slot),) = self.schedule.due(ms(2026, 12, 6, 17, 20))
        self.assertTrue(self.schedule.mark_run(due, slot))
        self.assertFalse(job.enabled)
        self.assertEqual(self.schedule.due(ms(2027, 12, 6, 17, 20)), [])
        self.assertEqual(self.schedule.describe(job, ms(2026, 12, 6, 18)), "once (Asia/Ho_Chi_Minh), done")
        self.schedule.add("1 2 3 4 *", "UTC", {"agentId": "pm"}, {"sealed": 3}, once=True)
        self.assertTrue(self.calls[-1][2]["once"])


class CheckJobTest(unittest.TestCase):
    """A check job on a task (docs/agent-git-access-plan.md §3.3): every 15 minutes at most, tied to its task, ended by expiresAt."""

    def test_every_fifteen_minutes_is_a_schedule_here(self) -> None:
        job = Job.of({"id": "j1", "cron": "*/15 * * * *", "timezone": "UTC", "giver": {"agentId": "pm"}, "content": {}, "createdAt": ms(2026, 12, 6, 10, 1, timezone.utc)})
        self.assertEqual(job.due(ms(2026, 12, 6, 10, 14, timezone.utc)), None)
        self.assertEqual(job.due(ms(2026, 12, 6, 10, 15, timezone.utc)), ms(2026, 12, 6, 10, 15, timezone.utc))
        job.last_run_at = ms(2026, 12, 6, 10, 15, timezone.utc)
        self.assertEqual(job.due(ms(2026, 12, 6, 10, 31, timezone.utc)), ms(2026, 12, 6, 10, 30, timezone.utc))

    def test_how_often_as_a_cron_never_more_often_than_asked(self) -> None:
        now = ms(2026, 12, 6, 10, 7, timezone.utc)
        self.assertEqual([every_cron(minutes, now) for minutes in (15, 16, 20, 25, 30)], ["*/15 * * * *", "*/20 * * * *", "*/20 * * * *", "*/30 * * * *", "*/30 * * * *"])
        self.assertEqual([every_cron(minutes, now) for minutes in (45, 60, 90, 300, 1440, 3000)],
                         ["7 */1 * * *", "7 */1 * * *", "7 */2 * * *", "7 */6 * * *", "7 10 * * *", "7 10 * * *"])
        with self.assertRaises(ValueError):
            every_cron(10, now)

    def test_a_job_past_its_end_is_not_due(self) -> None:
        row = {"id": "j1", "cron": "*/15 * * * *", "timezone": "UTC", "giver": {"agentId": "pm"}, "content": {}, "createdAt": ms(2026, 12, 6, 10, 1, timezone.utc),
               "taskId": "t1", "expiresAt": ms(2026, 12, 6, 10, 20, timezone.utc)}
        job = Job.of(row)
        self.assertEqual((job.task_id, job.expires_at), ("t1", ms(2026, 12, 6, 10, 20, timezone.utc)))
        self.assertIsNotNone(job.due(ms(2026, 12, 6, 10, 16, timezone.utc)))
        self.assertIsNone(job.due(ms(2026, 12, 6, 10, 31, timezone.utc)))
        schedule = Schedule(lambda *args: {}, lambda _: None)
        self.assertEqual(schedule.describe(job, ms(2026, 12, 6, 10, 2, timezone.utc)), "`*/15 * * * *` (UTC), next Sun 06 Dec 2026 10:15, until Sun 06 Dec 2026 10:20")
        self.assertEqual(schedule.describe(job, ms(2026, 12, 6, 10, 21, timezone.utc)), "`*/15 * * * *` (UTC), ended")

    def test_set_with_the_task_it_serves(self) -> None:
        calls = []

        def call(method, path, body=None):
            calls.append((method, path, body))
            return {**body, "id": "j9", "enabled": True, "createdAt": 1, "expiresAt": 86_400_001}

        job = Schedule(call, lambda _: None).add("*/15 * * * *", "UTC", {"agentId": "pm"}, {"sealed": 1}, task_id="t1")
        self.assertEqual(calls[-1][2], {"cron": "*/15 * * * *", "timezone": "UTC", "giver": {"agentId": "pm"}, "content": {"sealed": 1}, "taskId": "t1"})
        self.assertEqual((job.task_id, job.expires_at), ("t1", 86_400_001))


class TimesAskedForTest(unittest.TestCase):
    """A time someone asks for, read in their zone: one that has passed is refused, for the agent to ask them."""

    ZONE = ZoneInfo("Asia/Ho_Chi_Minh")
    #-- 16:49 there, when "remind me in 30 minutes" came in
    NOW = int(datetime(2026, 12, 6, 16, 49, 20, tzinfo=ZONE).timestamp() * 1000)

    def test_a_reminder_is_the_cron_of_its_one_slot(self) -> None:
        self.assertEqual(once_cron("2026-12-06 17:19", self.ZONE, self.NOW), "19 17 6 12 *")
        self.assertEqual(once_cron("2026-12-07T08:05", self.ZONE, self.NOW), "5 8 7 12 *")
        #-- this minute: the next one (a slot before the job is set never runs)
        self.assertEqual(once_cron("2026-12-06 16:49", self.ZONE, self.NOW), "50 16 6 12 *")

    def test_a_passed_time_is_refused_and_a_bad_one_explained(self) -> None:
        with self.assertRaisesRegex(PastTime, r"Sun 06 Dec 2026 10:19 has already passed for them \(it is Sun 06 Dec 2026 16:49 in Asia/Ho_Chi_Minh\)"):
            once_cron("2026-12-06 10:19", self.ZONE, self.NOW)
        for bad in ("10:19", "tomorrow", "2028-01-01 09:00"):
            with self.assertRaises(ValueError):
                once_cron(bad, self.ZONE, self.NOW)

    def test_a_dated_schedule_whose_time_just_went_by_is_refused(self) -> None:
        with self.assertRaisesRegex(PastTime, "a year away"):
            check_fixed_date(Cron("19 10 6 12 *"), self.ZONE, self.NOW)
        #-- later today, a date weeks ago or ahead, or not one date: as asked
        for cron in ("19 17 6 12 *", "0 9 1 11 *", "0 9 25 12 *", "19 10 * * *", "19 10 6 * *", "19 10 6 12 1"):
            check_fixed_date(Cron(cron), self.ZONE, self.NOW)


if __name__ == "__main__":
    unittest.main()
