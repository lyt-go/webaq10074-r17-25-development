import { readRecords } from './release-evidence.js';
import { siteNotice } from './site-notice-store.js';

export const SHUTTLE_MEETING_POINTS = 'release-verify-desk:shuttle-meeting-points';
export const meetingPoints = {
  'north-plaza': '北门广场',
  'west-shelter': '西侧候车亭',
};

function issuedKey(site) {
  return 'release-verify-desk:shuttle-meeting-points:issued:' + encodeURIComponent(site);
}

export function currentMeetingPoint(site, shift) {
  if (!shift) return undefined;
  const record = readRecords(SHUTTLE_MEETING_POINTS)[site];
  if (!record || record.activatedAt !== shift.activatedAt || !Object.hasOwn(meetingPoints, record.point)) return undefined;
  return record;
}

export function publishMeetingPoint(site, shift, point) {
  const active = siteNotice(site);
  if (!active || active.activatedAt !== shift?.activatedAt) throw new Error('请重新核对本站现行班次。');
  if (!Object.hasOwn(meetingPoints, point)) throw new Error('请选择一个正式会合点。');
  const records = readRecords(SHUTTLE_MEETING_POINTS);
  const record = { point, label: meetingPoints[point], activatedAt: active.activatedAt, announcedAt: new Date().toISOString() };
  localStorage.setItem(SHUTTLE_MEETING_POINTS, JSON.stringify({ ...records, [site]: record }));
  return record;
}

// 登记本站为某次会合点发布出具的公示屏材料（同一次换屏可独立准备多份，互不顶替）。
export function registerIssuedMeetingDisplay(site, display) {
  const key = issuedKey(site);
  const records = readRecords(key);
  if (records[display.id]) return records[display.id];
  const record = { id: display.id, point: display.point, announcedAt: display.announcedAt,
    activatedAt: display.activatedAt, issuedAt: new Date().toISOString() };
  localStorage.setItem(key, JSON.stringify({ ...records, [display.id]: record }));
  return record;
}

export function issuedMeetingDisplays(site) {
  return Object.values(readRecords(issuedKey(site)));
}
