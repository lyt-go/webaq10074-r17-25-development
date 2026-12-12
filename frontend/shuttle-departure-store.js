import { readRecords } from './release-evidence.js';
import { findReservation, sameShift } from './shuttle-store.js';
import { siteNotice } from './site-notice-store.js';
import { currentMeetingPoint, issuedMeetingDisplays } from './shuttle-meeting-store.js';
import { meetingDisplayIsLive } from './shuttle-meeting-display.js';
import { collectBoardingReceipt, collectDriverReceipt, driverHandoff, issueDriverOrder, requireDriverReceipt } from './shuttle-driver-handoff.js';

function departuresKey(site) {
  return `release-verify-desk:shuttle-departures:${encodeURIComponent(site)}`;
}

function plansKey(site) {
  return `${departuresKey(site)}:plans`;
}

export function stationRidePlans(site) {
  return Object.values(readRecords(plansKey(site)));
}

function withStationLock(site, action) {
  return navigator.locks ? navigator.locks.request(departuresKey(site), action) : action();
}

function currentShift(site, expectedShift) {
  const current = siteNotice(site);
  if (!sameShift(current, expectedShift)) throw new Error('本站值守已变更，请核对当班指引。');
  return current;
}

// 西侧候车亭的接驳车，必须凭本次换屏且在现场实际启屏的公示办理结果发车；
// 北门等其他独立车次不受影响。仅下载材料、试开后撤下或另一块屏的回交都不能代替实际启屏。
// 预备行程在登记时按当时的会合点留痕：换屏前登记的北门原车仍按北门办理，不会被西侧启屏卡住。
function requireLiveMeetingDisplay(site, current, plan) {
  const meeting = plan?.meetingPoint
    ? { point: plan.meetingPoint.point, announcedAt: plan.meetingPoint.announcedAt }
    : currentMeetingPoint(site, current);
  if (!meeting || meeting.point !== 'west-shelter') return;
  const live = issuedMeetingDisplays(site).some(record => record.announcedAt === meeting.announcedAt
    && record.point === meeting.point && meetingDisplayIsLive(site, record.id));
  if (!live) {
    throw new Error('西侧候车亭公示屏尚未在现场实际启屏，不能发出西侧接驳车。');
  }
}

function storeDeparture(site, current, reservations, plan) {
  const key = departuresKey(site);
  const records = readRecords(key);
  const alreadyDeparted = new Set(Object.values(records).flatMap(record => record.reservations));
  if (reservations.some(id => alreadyDeparted.has(id))) throw new Error('此预约已经随车发出。');
  const id = crypto.randomUUID();
  const record = { id, site, version: current.version, activatedAt: current.activatedAt,
    departedAt: new Date().toISOString(), reservations };
  const point = plan?.meetingPoint
    ? { point: plan.meetingPoint.point, label: plan.meetingPoint.label }
    : currentMeetingPoint(site, current);
  if (point) record.meetingPoint = point;
  if (plan) {
    record.planId = plan.id;
    record.vehicle = plan.vehicle;
    record.plannedTime = plan.time;
  }
  localStorage.setItem(key, JSON.stringify({ ...records, [id]: record }));
  return record;
}

export function stationDepartures(site) {
  return Object.values(readRecords(departuresKey(site))).sort((first, second) =>
    second.departedAt.localeCompare(first.departedAt));
}

export function departShuttle(site, expectedShift, reservationNumbers) {
  const depart = () => {
    const current = currentShift(site, expectedShift);
    const numbers = [...new Set(reservationNumbers)];
    if (!numbers.length) throw new Error('请输入已兑现的本站预约号。');
    const reservations = numbers.map(number => findReservation(site, number));
    if (reservations.some(record => record?.status !== 'fulfilled' || !sameShift(record.shift, current))) {
      throw new Error('名单含非本站、本班或尚未兑现的预约。');
    }
    const ids = reservations.map(record => record.id);
    if (stationRidePlans(site).some(plan => plan.riders.some(rider => ids.includes(rider.reservationId)))) {
      throw new Error('此预约已有指定车辆，请按预备行程发车。');
    }
    requireLiveMeetingDisplay(site, current);
    return storeDeparture(site, current, ids);
  };
  return withStationLock(site, depart);
}

export function prepareRidePlan(site, expectedShift, vehicle, time, seats) {
  if (!/^CAR-[0-9]{1,6}$/.test(vehicle) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('请输入车务代号（例如 CAR-01）和计划出发时间。');
  }
  if (seats !== undefined && (!Number.isInteger(seats) || seats < 1 || seats > 80)) {
    throw new Error('逐人验登车次需登记 1 至 80 个座位。');
  }
  return withStationLock(site, () => {
    const { markup, ...shift } = currentShift(site, expectedShift);
    const key = plansKey(site);
    const plans = readRecords(key);
    if (Object.values(plans).some(plan => sameShift(plan.shift, shift) && plan.vehicle === vehicle && plan.time === time)) {
      throw new Error('当班已有该车辆和时段的预备行程。');
    }
    const id = crypto.randomUUID();
    const plan = { id, shift, vehicle, time, riders: [] };
    // 登记时按当时发布的会合点留痕，换屏后本车次仍按原会合点办理。
    const meeting = currentMeetingPoint(site, shift);
    if (meeting) {
      plan.meetingPoint = { point: meeting.point, label: meeting.label, announcedAt: meeting.announcedAt };
    }
    if (seats !== undefined) plan.seats = seats;
    localStorage.setItem(key, JSON.stringify({ ...plans, [id]: plan }));
    return plan;
  });
}

export function confirmRide(site, expectedShift, planId, reservationId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const key = plansKey(site);
    const plans = readRecords(key);
    const plan = plans[planId];
    const departures = stationDepartures(site);
    if (!plan || !sameShift(plan.shift, current) || departures.some(record => record.planId === plan.id)) {
      throw new Error('此预备行程已经发车或不属于现行班次。');
    }
    const reservation = findReservation(site, reservationId);
    if (!reservation?.checkedInAt || reservation.status !== 'fulfilled' || !sameShift(reservation.shift, current)) {
      throw new Error('请先核对本站当班的报到和兑现记录。');
    }
    if (departures.some(record => record.reservations.includes(reservation.id))) {
      throw new Error('此预约已经随车发出。');
    }
    const existing = plan.riders.find(rider => rider.reservationId === reservation.id);
    if (existing) return existing;
    if (driverHandoff(plan.id)) throw new Error('已发司机交班单，请核对本次名单。');
    if (Object.values(plans).some(other => other.riders.some(rider => rider.reservationId === reservation.id))) {
      throw new Error('此预约已有其他预备行程的搭乘确认。');
    }
    if (plan.seats && plan.riders.length >= plan.seats) throw new Error('该车辆座位已满。');
    const rider = { id: crypto.randomUUID(), reservationId: reservation.id, confirmedAt: new Date().toISOString() };
    plan.riders.push(rider);
    localStorage.setItem(key, JSON.stringify(plans));
    return rider;
  });
}

export function departPlannedRide(site, expectedShift, planId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const plan = readRecords(plansKey(site))[planId];
    if (!plan || !sameShift(plan.shift, current) || !plan.riders.length) {
      throw new Error('请选择已有搭乘确认的当班行程。');
    }
    const previous = stationDepartures(site).find(record => record.planId === planId);
    if (previous) return previous;
    requireDriverReceipt(plan);
    requireLiveMeetingDisplay(site, current, plan);
    return storeDeparture(site, current, plan.riders.map(rider => rider.reservationId), plan);
  });
}

export function prepareDriverHandoff(site, expectedShift, planId) {
  return withStationLock(site, () => {
    const shift = currentShift(site, expectedShift);
    const plan = readRecords(plansKey(site))[planId];
    if (!plan || !sameShift(plan.shift, shift) || stationDepartures(site).some(record => record.planId === planId)) {
      throw new Error('请选择本站待发的当班行程。');
    }
    return issueDriverOrder(plan, plan.meetingPoint?.point ?? currentMeetingPoint(site, shift)?.point);
  });
}

export function receiveDriverHandoff(site, receipt) {
  if (receipt.site !== site) throw new Error('请选择本站车辆的确认文件。');
  return withStationLock(site, () => collectDriverReceipt(receipt));
}

export function receiveBoardingReceipt(site, receipt) {
  if (receipt.site !== site) throw new Error('请选择本站车辆的登车回执。');
  return withStationLock(site, () => collectBoardingReceipt(receipt));
}

export function findRideConfirmation(site, confirmationId) {
  for (const plan of stationRidePlans(site)) {
    const rider = plan.riders.find(entry => entry.id === confirmationId);
    if (rider) {
      const departure = stationDepartures(site).find(record => record.planId === plan.id);
      const boardedAt = plan.seats ? driverHandoff(plan.id)?.boarded?.[rider.id] : undefined;
      return { plan, rider, departure, boardedAt };
    }
  }
}
