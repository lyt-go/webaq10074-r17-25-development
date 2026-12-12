import { readRecords } from './release-evidence.js';
import { meetingPoints } from './shuttle-meeting-store.js';

const DISPLAY_TYPE = 'shuttle-meeting-display';
const START_TYPE = 'shuttle-meeting-display-start';
const END_TYPE = 'shuttle-meeting-display-end';
const FORMAT_VERSION = 1;
const RECORD_PREFIX = 'release-verify-desk:shuttle-meeting-display:';
const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const BUILD = /^[a-f0-9]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\da-z.-]+)?$/i;
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validStation = value => typeof value === 'string' && value.trim() && value.length <= 80;
const validPoint = value => typeof value === 'string' && Object.hasOwn(meetingPoints, value);

function validSteps(steps) {
  return Array.isArray(steps) && steps.length > 0 && steps.length <= 80
    && steps.every(item => typeof item === 'string' && item.trim() && item.length <= 300);
}

export async function downloadMeetingDirections(point) {
  if (!validPoint(point)) throw new Error('请选择正式会合点。');
  const response = await fetch(`${import.meta.env.BASE_URL}shuttle-guides/${point}.json`);
  if (!response.ok) throw new Error('当前会合点的步行指引暂时无法打开。');
  const data = await response.json();
  if (data.point !== point || !validSteps(data.steps)) throw new Error('步行指引与正式会合点不符。');
  return data.steps;
}

export function createMeetingDisplay(shift, meeting, steps) {
  const { site, version, buildId, publishedAt, activatedAt, markup } = shift;
  return { type: DISPLAY_TYPE, formatVersion: FORMAT_VERSION, id: crypto.randomUUID(),
    site, version, buildId, publishedAt, activatedAt, point: meeting.point, announcedAt: meeting.announcedAt, markup, steps };
}

export function readMeetingDisplay(text) {
  const data = JSON.parse(text);
  if (data?.type !== DISPLAY_TYPE || data.formatVersion !== FORMAT_VERSION
      || !ID.test(data.id ?? '') || !VERSION.test(data.version ?? '') || !BUILD.test(data.buildId ?? '')
      || !validStation(data.site) || !validDate(data.publishedAt) || !validDate(data.activatedAt)
      || !validDate(data.announcedAt) || !validPoint(data.point) || typeof data.markup !== 'string' || !validSteps(data.steps)) {
    throw new Error('请选择发车台下载的当班公示屏材料。');
  }
  const { id, site, version, point, announcedAt, markup, steps } = data;
  return { id, site, version, point, announcedAt, markup, steps };
}

export function createMeetingDisplayStart(display) {
  return { type: START_TYPE, formatVersion: FORMAT_VERSION,
    id: display.id, sessionId: crypto.randomUUID(), site: display.site, point: display.point,
    version: display.version, announcedAt: display.announcedAt, startedAt: new Date().toISOString() };
}

export function readMeetingDisplayStart(text) {
  const data = JSON.parse(text);
  if (data?.type !== START_TYPE || data.formatVersion !== FORMAT_VERSION
      || !ID.test(data.id ?? '') || !ID.test(data.sessionId ?? '') || !validStation(data.site)
      || !validPoint(data.point) || !VERSION.test(data.version ?? '')
      || !validDate(data.announcedAt) || !validDate(data.startedAt)
      || Date.parse(data.startedAt) < Date.parse(data.announcedAt)) {
    throw new Error('请选择会合公示屏实际启屏后下载的确认。');
  }
  const { id, sessionId, site, point, version, announcedAt, startedAt } = data;
  return { id, sessionId, site, point, version, announcedAt, startedAt };
}

export function closeMeetingDisplay(display, start) {
  return { type: END_TYPE, formatVersion: FORMAT_VERSION, id: display.id, sessionId: start.sessionId,
    site: display.site, point: display.point, announcedAt: display.announcedAt, removedAt: new Date().toISOString() };
}

export function readMeetingDisplayEnd(text) {
  const data = JSON.parse(text);
  if (data?.type !== END_TYPE || data.formatVersion !== FORMAT_VERSION || !ID.test(data.id ?? '')
      || !ID.test(data.sessionId ?? '') || !validStation(data.site) || !validPoint(data.point)
      || !validDate(data.announcedAt) || !validDate(data.removedAt)
      || Date.parse(data.removedAt) < Date.parse(data.announcedAt)) {
    throw new Error('请选择公示屏下载的撤下确认。');
  }
  const { id, sessionId, site, point, announcedAt, removedAt } = data;
  return { id, sessionId, site, point, announcedAt, removedAt };
}

export function saveMeetingDisplay({ id, site, point, announcedAt }) {
  const key = RECORD_PREFIX + id;
  const existing = readRecords(key);
  const record = existing.id ? existing : { id, site, point, announcedAt };
  localStorage.setItem(key, JSON.stringify(record));
}

export function findMeetingDisplayRecord(site, id) {
  const found = readRecords(RECORD_PREFIX + id);
  if (found.id !== id || found.site !== site) return undefined;
  return found;
}

export function registerMeetingDisplayStart(site, confirmation) {
  const key = RECORD_PREFIX + confirmation.id;
  const found = readRecords(key);
  if (found.id !== confirmation.id || found.site !== site || confirmation.site !== site) {
    throw new Error('这份启屏确认未对应本站发出的公示材料。');
  }
  if (!['id', 'point', 'announcedAt'].every(field => found[field] === confirmation[field])) {
    throw new Error('这份启屏确认与本站换屏登记的公示材料不符。');
  }
  // 同一块屏重复回交同一份启屏确认：沿用原登记，不能再当作一次新的实际启屏。
  if (found.start && found.start.sessionId === confirmation.sessionId) return found;
  // 同一份材料已经另一次回交（另一次实际启屏）：仍须沿用与原换屏登记关联的首屏，不得顶替。
  if (found.start) throw new Error('这份公示材料已有实际启屏登记，不能用另一次回交顶替。');
  const started = { ...found, start: { sessionId: confirmation.sessionId, startedAt: confirmation.startedAt } };
  localStorage.setItem(key, JSON.stringify(started));
  return started;
}

export function registerMeetingDisplayEnd(site, confirmation) {
  const key = RECORD_PREFIX + confirmation.id;
  const found = readRecords(key);
  if (found.id !== confirmation.id || found.site !== site || confirmation.site !== site
      || !['id', 'point', 'announcedAt'].every(field => found[field] === confirmation[field])) {
    throw new Error('这份撤下确认未对应本站发出的公示材料。');
  }
  // 撤下必须对应当前实际公开的那一块屏；离线旧屏恢复后回来撤下，不会连累仍在工作的新屏。
  if (found.start?.sessionId !== confirmation.sessionId) {
    throw new Error('撤下确认与当前实际启屏的公示屏不符，请核对屏幕后再撤。');
  }
  if (found.removedAt) return found;
  const closed = { ...found, removedAt: confirmation.removedAt };
  localStorage.setItem(key, JSON.stringify(closed));
  return closed;
}

// 本次换屏是否已经在现场实际启屏且仍在公开。只有下载、试开后撤下或另一块屏的回交都不算。
export function meetingDisplayIsLive(site, displayId) {
  const found = findMeetingDisplayRecord(site, displayId);
  return Boolean(found?.start && !found.removedAt);
}
