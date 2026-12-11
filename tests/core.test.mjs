import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../core.js';

const at = (key, hm) => C.atTime(key, hm);
const MON = '2026-11-16'; // a Monday

function fresh() {
  const s = C.emptyState('2026-11-01');
  return s;
}

test('easter dates', () => {
  assert.equal(C.easterSunday(2026), '2026-04-05');
  assert.equal(C.easterSunday(2025), '2025-04-20');
  assert.equal(C.easterSunday(2027), '2027-03-28');
});

test('clock in, pause, resume, clock out', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:00'));
  C.resume(s, at(MON, '12:30'));
  let d = C.dayStats(s, MON, at(MON, '14:00'));
  assert.equal(d.worked, 5 * 60 + 30);
  assert.equal(d.pause, 30);
  assert.ok(d.running);
  C.clockOut(s, at(MON, '16:30'));
  d = C.dayStats(s, MON, at(MON, '20:00'));
  assert.equal(d.worked, 8 * 60);
  assert.equal(d.pause, 30);
  assert.equal(d.target, 8 * 60);
  assert.equal(d.diff, 0);
  assert.equal(s.current, null);
});

test('ongoing pause counts as pause, not work', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:00'));
  const d = C.dayStats(s, MON, at(MON, '12:20'));
  assert.equal(d.worked, 240);
  assert.equal(d.pause, 20);
  assert.ok(d.onPause);
});

test('doctor period: counts only inside 08–16, wins over overlapping work', () => {
  const s = fresh();
  s.days[MON] = { work: [
    { start: at(MON, '07:00'), end: at(MON, '09:00') },
    { start: at(MON, '08:30'), end: at(MON, '17:00'), kind: 'doctor' },
  ] };
  const d = C.dayStats(s, MON, at(MON, '20:00'));
  // work 07:00–08:30 (doctor wins from 08:30); doctor counted 08:30–16:00
  assert.equal(d.worked, 90);
  assert.equal(d.apptCredit, 7 * 60 + 30);
  assert.equal(d.credited, 9 * 60);
  assert.equal(d.pause, 0);
});

test('clocked in 08:28 + doctor 08:28–10:00 is not counted twice', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:28'));
  s.days[MON] = { work: [{ start: at(MON, '08:28'), end: at(MON, '10:00'), kind: 'doctor' }] };
  const d = C.dayStats(s, MON, at(MON, '11:00'));
  assert.equal(d.worked, 60);
  assert.equal(d.apptCredit, 92);
  assert.equal(d.credited, 152);
});

test('appointment outside 08–16 does not count; gap before it is pause', () => {
  const s = fresh();
  s.days[MON] = { work: [
    { start: at(MON, '08:00'), end: at(MON, '15:00') },
    { start: at(MON, '16:00'), end: at(MON, '17:30'), kind: 'appointment' },
  ] };
  const d = C.dayStats(s, MON, at(MON, '20:00'));
  assert.equal(d.apptCredit, 0);
  assert.equal(d.credited, 7 * 60);
  assert.equal(d.pause, 60);
});

test('old timed absences are migrated to appointment periods', () => {
  const raw = C.emptyState('2026-11-01');
  raw.days[MON] = { work: [], absences: [
    { id: 'a', type: 'doctor', start: '08:30', end: '10:00', note: 'dentist' },
    { id: 'v', type: 'vacation', half: true },
  ] };
  const s = C.normalizeState(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(s.days[MON].work, [{ start: at(MON, '08:30'), end: at(MON, '10:00'), kind: 'doctor', note: 'dentist' }]);
  assert.deepEqual(s.days[MON].absences, [{ id: 'v', type: 'vacation', half: true }]);
});

test('auto pause splits the work period, never the appointment', () => {
  const s = fresh();
  s.days[MON] = { work: [{ start: at(MON, '07:00'), end: at(MON, '09:00'), kind: 'doctor' }] };
  C.clockIn(s, at(MON, '09:00'));
  assert.equal(C.clockOut(s, at(MON, '16:00')), 30);
  assert.deepEqual(s.days[MON].work.map((w) => [C.timeOf(w.start), C.timeOf(w.end), w.kind]), [
    ['07:00', '09:00', 'doctor'], ['09:00', '12:00', undefined], ['12:30', '16:00', undefined]]);
});

test('vacation and sick credit the daily target; half vacation half', () => {
  const s = fresh();
  s.settings.weeklyHours = 38.5;
  s.days[MON] = { absences: [{ id: 'v', type: 'vacation' }] };
  s.days['2026-11-17'] = { absences: [{ id: 's', type: 'sick' }] };
  s.days['2026-11-18'] = {
    absences: [{ id: 'h', type: 'vacation', half: true }],
    work: [{ start: at('2026-11-18', '08:00'), end: at('2026-11-18', '11:51') }],
  };
  const target = 38.5 * 60 / 5;
  assert.equal(C.dayStats(s, MON).diff, 0);
  assert.equal(C.dayStats(s, '2026-11-17').diff, 0);
  const half = C.dayStats(s, '2026-11-18');
  assert.equal(half.credited, 231 + target / 2);
  assert.equal(half.vacationDays, 0.5);
});

test('weekends and public holidays have no target', () => {
  const s = fresh();
  assert.equal(C.dailyTarget(s, '2026-11-21'), 0); // Saturday
  s.settings.holidayRegion = 'AT';
  assert.equal(C.dailyTarget(s, '2026-12-08'), 0); // Immaculate Conception, Tuesday
  assert.equal(C.holidayName(s, '2026-04-06'), 'Easter Monday');
  s.settings.holidayRegion = 'DE';
  assert.equal(C.holidayName(s, '2026-04-03'), 'Good Friday');
  assert.equal(C.holidayName(s, '2026-12-08'), null);
});

test('too short pause after 6 h is always deducted', () => {
  const s = fresh();
  s.days[MON] = { work: [{ start: at(MON, '08:00'), end: at(MON, '16:00') }] };
  const d = C.dayStats(s, MON);
  assert.equal(d.worked, 450);
  assert.equal(d.pauseDeducted, 30);
});

test('vacation range skips weekends/holidays and summary counts', () => {
  const s = fresh();
  s.settings.holidayRegion = 'AT';
  const n = C.addVacationRange(s, '2026-12-21', '2027-01-08');
  // Dec 21–24 (4), 28–31 (4), Jan 4–5,7–8 (4) — 25/26 Dec, 1 and 6 Jan are holidays
  assert.equal(n, 12);
  const v26 = C.vacationSummary(s, 2026, '2026-12-22');
  assert.equal(v26.taken, 2);
  assert.equal(v26.planned, 6);
  assert.equal(v26.remaining, 17);
  s.settings.carryOver = { 2027: 3 };
  assert.equal(C.vacationSummary(s, 2027, '2026-12-22').remaining, 24);
});

test('balance accumulates from start date', () => {
  const s = fresh();
  s.settings.startDate = MON;
  s.settings.initialBalanceMin = 60;
  s.days[MON] = { work: [{ start: at(MON, '08:00'), end: at(MON, '17:30') }] }; // 9.5h without pause → 9h
  assert.equal(C.balanceBefore(s, '2026-11-17'), 60 + 60);
  assert.equal(C.balanceBefore(s, MON), 60);
});

test('leave-at accounts for target', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  const now = at(MON, '10:00');
  const d = C.dayStats(s, MON, now);
  assert.equal(C.timeOf(C.leaveAt(s, d, d.target, now)), '16:30'); // includes 30 min break
});

test('38.5 h week: leave time includes the remaining break', () => {
  const s = fresh();
  s.settings.weeklyHours = 38.5; // 7:42 per day
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:00'));
  C.resume(s, at(MON, '12:10')); // 10 min taken, 20 min still owed
  const now = at(MON, '13:00');
  const d = C.dayStats(s, MON, now);
  assert.equal(C.timeOf(C.leaveAt(s, d, d.target, now)), '16:12');
  // late in the day (deduction active), leave time stays consistent
  const late = at(MON, '15:00');
  assert.equal(C.timeOf(C.leaveAt(s, C.dayStats(s, MON, late), d.target, late)), '16:12');
});

test('formatting', () => {
  assert.equal(C.fmtDur(90), '1:30');
  assert.equal(C.fmtDur(-30), '−0:30');
  assert.equal(C.fmtDur(75, true), '+1:15');
  assert.equal(C.fmtDur(0.4, true), '0:00');
  assert.equal(C.fmtClock(61.5), '1:01:30');
});

test('csv and import roundtrip', () => {
  const s = fresh();
  s.days[MON] = { work: [{ start: at(MON, '08:00'), end: at(MON, '16:30') }], note: 'hello, "world"' };
  const csv = C.toCSV(s, MON, MON, MON);
  assert.match(csv, /2026-11-16,Mon,08:00,16:30,0.00,8.00,,8.00,8.00,0.00,"hello, ""world"""/);
  const back = C.normalizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(back.days, s.days);
  assert.throws(() => C.normalizeState({ foo: 1 }));
});

test('pause is counted right after resuming', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:00'));
  C.resume(s, at(MON, '12:30'));
  assert.equal(C.dayStats(s, MON, at(MON, '12:30')).pause, 30);
});

test('today only counts toward balance after clocking out', () => {
  const s = fresh();
  s.settings.startDate = MON;
  const noon = at(MON, '12:00');
  assert.equal(C.balanceBefore(s, C.addDays(MON, 1), noon), 0); // nothing recorded yet
  C.clockIn(s, at(MON, '08:00'));
  assert.equal(C.balanceBefore(s, C.addDays(MON, 1), noon), 0); // still working
  C.clockOut(s, at(MON, '15:00'));
  // 7 h without a break → 30 min automatic pause → 6:30 credited
  assert.equal(C.balanceBefore(s, C.addDays(MON, 1), at(MON, '16:00')), -90);
  assert.equal(C.balanceBefore(s, '2026-11-18', at('2026-11-18', '09:00')), -90 - 480); // Tue missed
});

test('typed times', () => {
  const ok = { '8:24': '08:24', '08:24': '08:24', '8.24': '08:24', '8,24': '08:24', '824': '08:24', '0824': '08:24',
    '1630': '16:30', '8': '08:00', '16': '16:00', '8:': '08:00', ' 9h15 ': '09:15', '': '' };
  for (const [inp, out] of Object.entries(ok)) assert.equal(C.parseTime(inp), out, inp);
  for (const bad of ['25:00', '8:60', '8:5', '8.2', 'abc', '12345', '7:30pm']) assert.equal(C.parseTime(bad), null, bad);
});

test('days before the start date do not count toward week/month ±', () => {
  const s = fresh();
  s.settings.startDate = '2026-11-18'; // Wednesday
  s.days[MON] = { work: [{ start: at(MON, '08:00'), end: at(MON, '16:00') }] };
  const wk = C.rangeTotals(s, MON, '2026-11-22', '2026-11-19', at('2026-11-19', '07:00'));
  assert.equal(wk.credited, 450);   // hours still shown (8 h without pause → 7:30)
  assert.equal(wk.diff, -480);      // only Wednesday (missed) counts
});

test('automatic pause on clock-out', () => {
  // full day without pause → 12:00–12:30 inserted
  let s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  assert.equal(C.clockOut(s, at(MON, '16:30')), 30);
  let d = C.dayStats(s, MON, at(MON, '18:00'));
  assert.equal(d.worked, 480);
  assert.equal(d.pause, 30);
  assert.equal(C.timeOf(s.days[MON].work[0].end), '12:00');
  assert.deepEqual(s.days[MON].autoPauses.map((p) => [C.timeOf(p.start), C.timeOf(p.end)]), [['12:00', '12:30']]);

  // short day (≤ 6 h) → untouched
  s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  assert.equal(C.clockOut(s, at(MON, '12:45')), 0);
  assert.equal(C.dayStats(s, MON).pause, 0);

  // 30 min pause taken → untouched
  s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '11:00'));
  C.resume(s, at(MON, '11:30'));
  assert.equal(C.clockOut(s, at(MON, '16:30')), 0);

});

test('short pause is filled up to 30 min, from 12:00', () => {
  // pause 12:20–12:40 → 12:00–12:10 added
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:20'));
  C.resume(s, at(MON, '12:40'));
  assert.equal(C.clockOut(s, at(MON, '16:40')), 10);
  const d = C.dayStats(s, MON, at(MON, '18:00'));
  assert.equal(d.pause, 30);
  assert.equal(d.worked, 490);
  assert.deepEqual(s.days[MON].autoPauses.map((p) => [C.timeOf(p.start), C.timeOf(p.end)]), [['12:00', '12:10']]);
  assert.deepEqual(s.days[MON].work.map((w) => [C.timeOf(w.start), C.timeOf(w.end)]),
    [['08:00', '12:00'], ['12:10', '12:20'], ['12:40', '16:40']]);
});

test('pause already running at 12:00 is extended right after it', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:00'));
  C.startPause(s, at(MON, '12:00'));
  C.resume(s, at(MON, '12:20'));
  assert.equal(C.clockOut(s, at(MON, '16:40')), 10);
  assert.deepEqual(s.days[MON].autoPauses.map((p) => [C.timeOf(p.start), C.timeOf(p.end)]), [['12:20', '12:30']]);
  assert.equal(C.dayStats(s, MON, at(MON, '18:00')).pause, 30);
});

test('day starting after 12:00: missing pause goes in the middle of the day', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '12:15'));
  assert.equal(C.clockOut(s, at(MON, '19:00')), 30);
  assert.equal(C.dayStats(s, MON, at(MON, '20:00')).pause, 30);
});

test('half-day public holiday halves the target', () => {
  const s = fresh();
  s.settings.weeklyHours = 38.5;
  const XE = '2026-12-24'; // Thursday
  s.days[XE] = { absences: [{ id: 'h', type: 'publicHoliday', half: true, note: 'Christmas Eve' }] };
  assert.equal(C.dailyTarget(s, XE), 38.5 * 60 / 10);
  assert.ok(C.isWorkday(s, XE));
  assert.equal(C.holidayName(s, XE), 'Christmas Eve');
  s.days[XE].absences[0].half = false;
  assert.equal(C.dailyTarget(s, XE), 0);
});

test('pause shortfall under a minute is ignored', () => {
  const s = fresh();
  s.days[MON] = { work: [
    { start: at(MON, '08:00'), end: at(MON, '12:00') + 20e3 },   // 12:00:20
    { start: at(MON, '12:30'), end: at(MON, '16:30') },          // pause 29:40
  ] };
  const d = C.dayStats(s, MON);
  assert.equal(d.pauseDeducted, 0);
  s.days[MON].work[1].start = at(MON, '12:20');                  // pause ~20 min → real shortfall
  assert.ok(C.dayStats(s, MON).pauseDeducted > 9);
});

test('target time stays the same before and after the break', () => {
  const s = fresh();
  s.settings.weeklyHours = 38.5;      // 7:42 per day
  C.clockIn(s, at(MON, '08:43'));
  const morning = at(MON, '09:00');
  const t1 = C.leaveAt(s, C.dayStats(s, MON, morning), 462, morning);
  assert.equal(C.timeOf(t1), '16:55');
  C.startPause(s, at(MON, '12:00'));
  const lunch = at(MON, '12:15');     // during the break
  assert.equal(C.timeOf(C.leaveAt(s, C.dayStats(s, MON, lunch), 462, lunch)), '16:55');
  C.resume(s, at(MON, '12:30'));
  const after = at(MON, '13:00');
  assert.equal(C.timeOf(C.leaveAt(s, C.dayStats(s, MON, after), 462, after)), '16:55');
});

test('Friday: break only assumed if more than 6 h are still needed', () => {
  const FRI = '2026-11-20';
  const make = (thuEnd) => {
    const s = fresh();
    s.settings.startDate = MON;
    s.settings.weeklyHours = 38.5;            // 38:30 per week
      const withPause = (k, end) => ({ work: [{ start: at(k, '07:30'), end: at(k, '12:00') }, { start: at(k, '12:30'), end: at(k, end) }] });
    for (const k of [MON, '2026-11-17', '2026-11-18']) s.days[k] = withPause(k, '16:30'); // 8:30 each
    s.days['2026-11-19'] = withPause('2026-11-19', thuEnd);
    C.clockIn(s, at(FRI, '08:00'));
    const now = at(FRI, '08:00');
    const d = C.dayStats(s, FRI, now);
    const wk = C.rangeTotals(s, MON, '2026-11-22', FRI, now);
    const goal = wk.target - (wk.credited - d.credited);
    return C.timeOf(C.leaveAt(s, d, goal, now));
  };
  // Mon–Wed 25:30 + Thu 8:00 = 33:30 → 5:00 needed → no break → 13:00
  assert.equal(make('16:00'), '13:00'); // Thu 07:30–16:00 with 30 min pause = 8:00
  // Thu 6:30 → 32:00 → 6:30 needed → break added → 15:00
  assert.equal(make('14:30'), '15:00');
  // exactly 6:00 needed → no break → 14:00
  assert.equal(make('15:00'), '14:00');
});

test('saving an appointment shortens overlapping work, also a running clock-in', () => {
  const s = fresh();
  s.days[MON] = { work: [
    { start: at(MON, '07:30'), end: at(MON, '12:00') },
    { start: at(MON, '09:00'), end: at(MON, '10:00'), kind: 'doctor' },
    { start: at(MON, '13:00'), end: at(MON, '13:30'), kind: 'appointment' },
  ] };
  C.clockIn(s, at(MON, '12:30'));
  C.trimWorkAroundAppointments(s, MON, at(MON, '15:00'));
  assert.deepEqual(s.days[MON].work.map((w) => [C.timeOf(w.start), C.timeOf(w.end), w.kind]), [
    ['07:30', '09:00', undefined], ['09:00', '10:00', 'doctor'], ['10:00', '12:00', undefined],
    ['12:30', '13:00', undefined], ['13:00', '13:30', 'appointment']]);
  assert.equal(C.timeOf(s.current.since), '13:30');
});

test('appointment at the start of a running clock-in moves the start', () => {
  const s = fresh();
  C.clockIn(s, at(MON, '08:28'));
  s.days[MON] = { work: [{ start: at(MON, '08:28'), end: at(MON, '10:00'), kind: 'doctor' }] };
  C.trimWorkAroundAppointments(s, MON, at(MON, '11:00'));
  assert.equal(C.timeOf(s.current.since), '10:00');
  assert.equal(s.days[MON].work.length, 1);
  assert.equal(C.dayStats(s, MON, at(MON, '11:00')).worked, 60);
});

test('leave time assumes the pause when work + appointment exceed 6 h', () => {
  const s = fresh();
  s.days[MON] = { work: [{ start: at(MON, '08:28'), end: at(MON, '10:00'), kind: 'doctor' }] };
  C.clockIn(s, at(MON, '10:00'));
  const t = at(MON, '11:00');
  const d = C.dayStats(s, MON, t);
  // goal 7:00 = 1:32 doctor + 1:00 worked + 4:28 to go + 0:30 pause
  assert.equal(C.timeOf(C.leaveAt(s, d, 7 * 60, t)), '15:58');
  // after taking the 30-min pause, the leave time stays the same
  C.startPause(s, at(MON, '11:00'));
  C.resume(s, at(MON, '11:30'));
  const t2 = at(MON, '11:30');
  assert.equal(C.timeOf(C.leaveAt(s, C.dayStats(s, MON, t2), 7 * 60, t2)), '15:58');
});

test('comp time fills the day/week but comes out of the overall balance', () => {
  const s = fresh();
  s.settings.startDate = MON;
  // Tue: 4 h overtime; next Mon: half day worked + 4 h comp time
  const TUE = '2026-11-17', NMON = '2026-11-23';
  s.days[TUE] = { work: [{ start: at(TUE, '07:00'), end: at(TUE, '19:00') }] }; // 12 h, target 8
  s.days[NMON] = {
    work: [{ start: at(NMON, '08:00'), end: at(NMON, '12:00') }],
    absences: [{ id: 'c', type: 'compTime', min: 240 }],
  };
  const d = C.dayStats(s, NMON, at(NMON, '20:00'));
  assert.equal(d.compMin, 240);
  assert.equal(d.diff, 0); // week not affected
  // overall: the 4 h comp time is subtracted (Mon/Wed–Fri of week 1 are empty days)
  const before = C.balanceBefore(s, NMON, at(NMON, '20:00'));
  const after = C.balanceBefore(s, '2026-11-24', at(NMON, '20:00'));
  assert.equal(after - before, -240);
  // a full day of comp time without hours = the whole target
  s.days[NMON].absences[0] = { id: 'c', type: 'compTime' };
  s.days[NMON].work = [];
  assert.equal(C.dayStats(s, NMON, at(NMON, '20:00')).compMin, 480);
  assert.equal(C.parseHours('4,5'), 270);
  assert.equal(C.parseHours('3:30'), 210);
  assert.equal(C.parseHours('x'), null);
});

test('overall balance only takes whole weeks, after the last workday is done', () => {
  const s = fresh();
  s.settings.startDate = MON;
  const day = (k, from, to) => ({ work: [{ start: at(k, from), end: at(k, '12:00') }, { start: at(k, '12:30'), end: at(k, to) }] });
  // week 1: Mon–Fri 9 h each (target 8) → +5 h
  for (const d of ['16', '17', '18', '19']) s.days[`2026-11-${d}`] = day(`2026-11-${d}`, '07:30', '17:00');
  C.clockIn(s, at('2026-11-20', '07:30'));
  assert.equal(C.overallBalance(s, at('2026-11-20', '12:00')), 0); // Friday, not clocked out yet
  C.clockOut(s, at('2026-11-20', '17:00'));
  assert.equal(C.overallBalance(s, at('2026-11-20', '18:00')), 5 * 60); // Friday done
  // week 2: Monday +1 h, rest not yet worked
  s.days['2026-11-23'] = day('2026-11-23', '07:30', '17:00');
  assert.equal(C.overallBalance(s, at('2026-11-24', '10:00')), 5 * 60); // week 2 not counted yet
  // comp time in week 2 comes out of the balance once that week is done
  s.days['2026-11-24'] = { absences: [{ id: 'c', type: 'compTime', min: 480 }] };
  for (const d of ['25', '26']) s.days[`2026-11-${d}`] = day(`2026-11-${d}`, '07:30', '16:00');
  s.days['2026-11-27'] = day('2026-11-27', '07:30', '15:00');
  assert.equal(C.overallBalance(s, at('2026-11-27', '20:00')), 5 * 60 + 60 - 60 - 8 * 60);
});

test('booked comp time: only upcoming days; taken comp time leaves the balance that day', () => {
  const s = fresh();
  s.settings.startDate = MON;
  s.days['2026-11-30'] = { absences: [{ id: 'c', type: 'compTime', min: 240 }] }; // next Monday
  s.days['2026-11-13'] = { absences: [{ id: 'x', type: 'compTime', min: 60 }] };  // before start: ignored
  const b = C.bookedCompTime(s, at('2026-11-20', '10:00'));
  assert.equal(b.min, 240);
  assert.deepEqual(b.days, [{ key: '2026-11-30', min: 240 }]);
  // the day after it was taken (week still open): no longer booked, already subtracted
  const t = at('2026-12-01', '10:00');
  assert.equal(C.bookedCompTime(s, t).min, 0);
  const tue = C.overallBalance(s, t);
  s.days['2026-11-30'].absences = [];
  assert.equal(C.overallBalance(s, t) - tue, 240);
});

test('missing pause is filled in on finished past days', () => {
  const s = fresh();
  const FRI = '2026-12-04';
  s.days[FRI] = { work: [{ start: at(FRI, '08:26'), end: at(FRI, '12:42') }, { start: at(FRI, '13:08'), end: at(FRI, '16:15') }] };
  const before = C.dayStats(s, FRI, at('2026-12-07', '10:00'));
  assert.equal(C.fillMissingPauses(s, at('2026-12-07', '10:00')), 1);
  const after = C.dayStats(s, FRI, at('2026-12-07', '10:00'));
  assert.equal(after.worked, before.worked); // 7:19 either way
  assert.equal(after.pause, 30);
  assert.deepEqual(s.days[FRI].autoPauses.map((p) => [C.timeOf(p.start), C.timeOf(p.end)]), [['12:00', '12:04']]);
  assert.equal(C.fillMissingPauses(s, at('2026-12-07', '10:00')), 0); // only once
});

test('comp time does not make a short working day need a pause', () => {
  const s = fresh();
  s.settings.weeklyHours = 38.5;
  const D = '2026-12-07';
  s.days[D] = { absences: [{ id: 'c', type: 'compTime', min: 240 }] };
  C.clockIn(s, at(D, '07:52'));
  const t = at(D, '11:17');
  const d = C.dayStats(s, D, t);
  assert.equal(C.timeOf(C.leaveAt(s, d, d.target, t)), '11:34'); // 3:42 work + 4:00 comp, no pause
});
