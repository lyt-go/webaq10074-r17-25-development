import { renderBulletin } from './bulletin.js';
import {
  confirmRide, departPlannedRide, departShuttle, prepareDriverHandoff, prepareRidePlan,
  receiveBoardingReceipt, receiveDriverHandoff, stationDepartures, stationRidePlans,
} from './shuttle-departure-store.js';
import { sameShift } from './shuttle-store.js';
import { SITE_NOTICES, siteNotice } from './site-notice-store.js';
import { currentMeetingPoint, meetingPoints, publishMeetingPoint, registerIssuedMeetingDisplay,
  issuedMeetingDisplays, SHUTTLE_MEETING_POINTS } from './shuttle-meeting-store.js';
import { driverHandoff, readBoardingReceipt, readDriverReceipt } from './shuttle-driver-handoff.js';
import { downloadJSON } from './json-download.js';
import { downloadMeetingDirections, createMeetingDisplay, readMeetingDisplayStart,
  readMeetingDisplayEnd, registerMeetingDisplayStart, registerMeetingDisplayEnd,
  saveMeetingDisplay, findMeetingDisplayRecord } from './shuttle-meeting-display.js';

const site = new URLSearchParams(location.search).get('site')?.trim() ?? '';
const shift = document.querySelector('#departure-shift');
const notice = document.querySelector('#departure-notice');
const form = document.querySelector('#departure-form');
const reservations = document.querySelector('#departure-reservations');
const confirm = document.querySelector('#confirm-departure');
const result = document.querySelector('#departure-result');
const history = document.querySelector('#departure-records');
const prepareForm = document.querySelector('#ride-prepare');
const prepareButton = document.querySelector('#ride-prepare-button');
const vehicle = document.querySelector('#ride-vehicle');
const time = document.querySelector('#ride-time');
const seats = document.querySelector('#ride-seats');
const plans = document.querySelector('#ride-plans');
const rideForm = document.querySelector('#ride-confirm');
const rideReservation = document.querySelector('#ride-reservation');
const rideConfirm = document.querySelector('#ride-confirm-button');
const rideDepart = document.querySelector('#ride-depart');
const rideResult = document.querySelector('#ride-result');
const rideCode = document.querySelector('#ride-code');
const driverIssue = document.querySelector('#ride-driver-issue');
const driverFile = document.querySelector('#ride-driver-receipt');
const driverStatus = document.querySelector('#ride-driver-status');
const boardingFile = document.querySelector('#ride-boarding-receipt');
const boardingStatus = document.querySelector('#ride-boarding-status');
const meetingForm = document.querySelector('#shuttle-meeting-form');
const meetingChoice = document.querySelector('#departure-meeting-point');
const meetingButton = document.querySelector('#publish-shuttle-meeting');
const meetingCurrent = document.querySelector('#departure-meeting-current');
const meetingResult = document.querySelector('#departure-meeting-result');
const downloadMeetingDisplay = document.querySelector('#download-meeting-display');
const receiveDisplayStart = document.querySelector('#receive-meeting-display-start');
const displayStartFile = document.querySelector('#meeting-display-start-file');
const displayStartResult = document.querySelector('#meeting-display-start-result');
const displayRecords = document.querySelector('#meeting-display-records');
const receiveDisplayEnd = document.querySelector('#receive-meeting-display-end');
const displayEndFile = document.querySelector('#meeting-display-end-file');
const displayEndResult = document.querySelector('#meeting-display-end-result');
meetingChoice.replaceChildren(new Option('请选择', ''), ...Object.entries(meetingPoints).map(([point, label]) => new Option(label, point)));
document.querySelector('#departure-back').href = `./site-shuttle-desk.html?${new URLSearchParams({ site })}`;

let shown;
let saving = false;
let updatingPlan = false;

function refreshDisplayRecords() {
  displayRecords.replaceChildren(...issuedMeetingDisplays(site).map(record => {
    const item = document.createElement('li');
    const detail = findMeetingDisplayRecord(site, record.id);
    const state = !detail ? '材料已出具'
      : detail.removedAt ? '已撤下'
        : detail.start ? '实际启屏公示中' : '等待现场启屏';
    item.textContent = `${meetingPoints[record.point]} 公示材料 ${record.id} · 发布于 ${record.announcedAt} · ${state}`;
    return item;
  }));
}

function refreshMeeting() {
  const point = currentMeetingPoint(site, shown);
  meetingCurrent.textContent = point ? `本班会合点：${point.label}` : '本班尚未发布会合点。';
  meetingButton.disabled = !shown;
  // 有在途请求也保持可点，支持另一会合点材料的独立准备。
  downloadMeetingDisplay.disabled = !point;
  refreshDisplayRecords();
}

function refreshPlans(selected = plans.value) {
  const departures = stationDepartures(site);
  const current = stationRidePlans(site).filter(plan => sameShift(plan.shift, shown));
  plans.replaceChildren(...current.map(plan => {
    const label = departures.some(record => record.planId === plan.id) ? '已发车' : '待发车';
    const capacity = plan.seats ? ` / ${plan.seats} 席 · ${Object.keys(driverHandoff(plan.id)?.boarded ?? {}).length} 项已登车` : '';
    return new Option(`${plan.vehicle} · ${plan.time} · ${plan.riders.length} 项已确认${capacity} · ${label}`, plan.id);
  }));
  if (current.some(plan => plan.id === selected)) plans.value = selected;
  const plan = current.find(entry => entry.id === plans.value);
  const open = plan && !departures.some(record => record.planId === plan.id);
  driverIssue.disabled = updatingPlan || !open || !plan.riders.length;
  prepareButton.disabled = updatingPlan || !shown;
  rideConfirm.disabled = updatingPlan || !open;
  rideDepart.disabled = updatingPlan || !open || !plan.riders.length;
}

function refresh() {
  const active = siteNotice(site);
  if (shown && !sameShift(shown, active) && reservations.value.trim()) {
    reservations.value = '';
    result.textContent = '本站值守已变更，请核对当班指引。';
  }
  if (shown && !sameShift(shown, active)) {
    rideReservation.value = '';
    clearRideResult();
  }
  shown = active;
  shift.textContent = shown ? `${site} · ${shown.version} · 启用时间 ${shown.activatedAt}` : '本站没有现行值守。';
  renderBulletin(notice, shown?.markup ?? '');
  refreshMeeting();
  confirm.disabled = saving || !shown;
  history.replaceChildren(...stationDepartures(site).map(record => {
    const item = document.createElement('li');
    const planned = record.vehicle ? `${record.vehicle} · 计划 ${record.plannedTime} · ` : '';
    const point = record.meetingPoint ? ` · 发车会合点 ${record.meetingPoint.label}` : '';
    item.textContent = `${planned}${record.departedAt} · ${record.version} · ${record.reservations.length} 项已发车 · 车次 ${record.id}${point}`;
    return item;
  }));
  refreshPlans();
}

meetingForm.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const point = publishMeetingPoint(site, shown, meetingChoice.value);
    meetingResult.textContent = `已发布本班会合点：${point.label}。`;
    refreshMeeting();
  } catch (error) {
    meetingResult.textContent = error.message;
  }
});

downloadMeetingDisplay.addEventListener('click', async () => {
  const active = siteNotice(site);
  const meeting = currentMeetingPoint(site, active);
  if (!meeting) return;
  // 独立准备：为本请求单独留底，北门迟到响应不会顶替之后选定的西侧材料。
  const request = { meeting, announcedAt: meeting.announcedAt, point: meeting.point };
  meetingResult.textContent = `正在准备 ${meeting.label} 公示屏材料。`;
  try {
    const steps = await downloadMeetingDirections(meeting.point);
    const current = siteNotice(site);
    const latest = currentMeetingPoint(site, current);
    // 迟到的北门结果：会合点已切到西侧（或同点重新发布）后，旧请求一律作废，不能覆盖新选择。
    if (!latest || latest.announcedAt !== request.announcedAt || latest.point !== request.point) {
      throw new Error('会合点在准备材料期间已换屏，这份旧材料不再采用，请按当前会合点重新下载。');
    }
    const display = createMeetingDisplay(active, meeting, steps);
    saveMeetingDisplay(display);
    registerIssuedMeetingDisplay(site, display);
    downloadJSON(display, `meeting-display-${display.id}.json`);
    meetingResult.textContent = `已下载 ${meeting.label} 公示屏材料。`;
  } catch (error) {
    meetingResult.textContent = error.message;
  } finally {
    refreshMeeting();
  }
});

receiveDisplayStart.addEventListener('submit', async event => {
  event.preventDefault();
  const file = displayStartFile.files[0];
  if (!file) return;
  try {
    const confirmation = readMeetingDisplayStart(await file.text());
    if (displayStartFile.files[0] !== file) return;
    // 接续办理：另一柜台可凭同一份材料的实际启屏确认，接续原窗口已经开始的换屏登记。
    const registered = registerMeetingDisplayStart(site, confirmation);
    displayStartResult.textContent = `已接续登记 ${meetingPoints[registered.point]} 公示屏实际启屏 · 材料 ${registered.id}。`;
    refreshDisplayRecords();
  } catch (error) {
    if (displayStartFile.files[0] === file) displayStartResult.textContent = error.message;
  }
});

receiveDisplayEnd.addEventListener('submit', async event => {
  event.preventDefault();
  const file = displayEndFile.files[0];
  if (!file) return;
  try {
    const confirmation = readMeetingDisplayEnd(await file.text());
    if (displayEndFile.files[0] !== file) return;
    const closed = registerMeetingDisplayEnd(site, confirmation);
    displayEndResult.textContent = `已登记 ${meetingPoints[closed.point]} 公示撤下 · ${closed.id}。`;
    refreshDisplayRecords();
  } catch (error) {
    if (displayEndFile.files[0] === file) displayEndResult.textContent = error.message;
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!shown || saving) return;
  const expectedShift = shown;
  const numbers = reservations.value.toLowerCase().split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  saving = true;
  confirm.disabled = true;
  try {
    await departShuttle(site, expectedShift, numbers);
    result.textContent = '本站本次发车已登记。';
    reservations.value = '';
  } catch (error) {
    result.textContent = error.message;
  } finally {
    saving = false;
    refresh();
  }
});

function clearRideResult() {
  rideResult.textContent = '';
  rideCode.hidden = true;
  rideCode.querySelector('code').textContent = '';
}

async function changeRide(action, completed) {
  if (!shown || updatingPlan) return;
  const expected = shown;
  const planId = plans.value;
  updatingPlan = true;
  clearRideResult();
  refreshPlans();
  try {
    completed(await action(expected, planId));
  } catch (error) {
    rideResult.textContent = error.message;
  } finally {
    updatingPlan = false;
    refresh();
  }
}

prepareForm.addEventListener('submit', event => {
  event.preventDefault();
  changeRide(expected => prepareRidePlan(site, expected, vehicle.value.trim().toUpperCase(), time.value, seats.value === '' ? undefined : seats.valueAsNumber), plan => {
    refreshPlans(plan.id);
    rideResult.textContent = '已登记预备行程。';
  });
});

plans.addEventListener('change', () => {
  clearRideResult();
  refreshPlans();
});

rideForm.addEventListener('submit', event => {
  event.preventDefault();
  changeRide((expected, planId) => confirmRide(site, expected, planId, rideReservation.value), rider => {
    rideResult.textContent = '本站搭乘确认已签发。';
    rideCode.querySelector('code').textContent = rider.id;
    rideCode.hidden = false;
  });
});

rideDepart.addEventListener('click', () => {
  changeRide((expected, planId) => departPlannedRide(site, expected, planId), () => {
    rideResult.textContent = '指定车辆本次发车已登记。';
  });
});

driverIssue.addEventListener('click', () => {
  changeRide((expected, planId) => prepareDriverHandoff(site, expected, planId), order => {
    downloadJSON(order, `driver-handoff-${order.id}.json`);
    driverStatus.textContent = driverHandoff(order.planId).acknowledgedAt ? '已收回本次司机确认。' : '已发司机交班单，等待本次确认。';
  });
});

document.querySelector('#ride-driver-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = driverFile.files[0];
  if (!file) return;
  try {
    const receipt = readDriverReceipt(await file.text());
    if (driverFile.files[0] !== file) return;
    await receiveDriverHandoff(site, receipt);
    if (driverFile.files[0] === file) driverStatus.textContent = `已收回 ${receipt.vehicle} 的本次司机确认。`;
  } catch (error) {
    if (driverFile.files[0] === file) driverStatus.textContent = error.message;
  }
});

document.querySelector('#ride-boarding-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = boardingFile.files[0];
  if (!file) return;
  try {
    const receipt = readBoardingReceipt(await file.text());
    if (boardingFile.files[0] !== file) return;
    await receiveBoardingReceipt(site, receipt);
    if (boardingFile.files[0] === file) boardingStatus.textContent = `已记录 ${receipt.vehicle} 的登车号 ${receipt.boardingId}。`;
    refreshPlans();
  } catch (error) {
    if (boardingFile.files[0] === file) boardingStatus.textContent = error.message;
  }
});

window.addEventListener('storage', event => {
  if (event.key === SITE_NOTICES || event.key?.startsWith('release-verify-desk:shuttle-departures:')) refresh();
  if (event.key === SHUTTLE_MEETING_POINTS) refreshMeeting();
  if (event.key?.startsWith('release-verify-desk:shuttle-meeting-display:')
      || event.key?.startsWith('release-verify-desk:shuttle-meeting-points:issued:')) refreshDisplayRecords();
});
refresh();
