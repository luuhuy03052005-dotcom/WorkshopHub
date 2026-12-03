import { getDefaultGridCols } from '../db.js';
import { runImmediateTransaction, withSessionTransaction } from '../lock.js';

export const MIN_CAPACITY = 20;
export const MAX_CAPACITY = 500;
export const MIN_DURATION_MINUTES = 120;
export const MAX_INVITE_WINDOW_MINUTES = 10080;
const SPEAKER_LETTER_REGEX = /\p{L}/u;
const SPEAKER_ALLOWED_REGEX = /^[\p{L}\s'.-]+$/u;
const VOWEL_REGEX =
  /[aeiouyàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹ]/iu;
const REPEATED_CHAR_REGEX = /(.)\1{3,}/u;
const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export class AppError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function formatViDateTime(isoStr) {
  try {
    return new Date(isoStr).toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return isoStr;
  }
}

function formatSeatCode(seatNo, gridCols) {
  if (!seatNo || seatNo < 1) return null;
  const cols = gridCols || 10;
  const rowIdx = Math.floor((seatNo - 1) / cols);
  const colIdx = ((seatNo - 1) % cols) + 1;
  return `${String.fromCharCode(65 + rowIdx)}${colIdx}`;
}

function notifyOrganizersInTx(db, { sessionId, registrationId = null, type, title, message, nowIso }) {
  const btcUsers = db.prepare(`SELECT id FROM users WHERE role = 'BTC'`).all();
  if (!btcUsers.length) return;
  const stmt = db.prepare(
    `INSERT INTO notifications (
      user_id, session_id, registration_id, type, title, message, is_read, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  );
  for (const btc of btcUsers) {
    stmt.run(btc.id, sessionId, registrationId, type, title, message, nowIso);
  }
}

function parseValidTimestamp(value, label) {
  if (!value || typeof value !== 'string') {
    throw new AppError(400, 'INVALID_DATE', `Trường "${label}" không hợp lệ.`);
  }
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) {
    throw new AppError(
      400,
      'INVALID_DATE',
      `Định dạng thời gian của "${label}" không hợp lệ.`
    );
  }
  return ms;
}

export function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  const aS = new Date(aStart).getTime();
  const aE = new Date(aEnd).getTime();
  const bS = new Date(bStart).getTime();
  const bE = new Date(bEnd).getTime();
  return aS < bE && bS < aE;
}

function hasMeaningfulWords(text, minWords = 2) {
  const words = text.split(/\s+/).filter((w) => SPEAKER_LETTER_REGEX.test(w));
  if (words.length < minWords) return false;
  if (!VOWEL_REGEX.test(text)) return false;
  if (REPEATED_CHAR_REGEX.test(text)) return false;
  return true;
}

export function assertValidSpeaker(speaker) {
  const clean =
    speaker !== undefined && speaker !== null
      ? String(speaker).trim().replace(/\s+/g, ' ')
      : '';
  if (
    !clean ||
    clean.length < 4 ||
    clean.length > 120 ||
    !SPEAKER_LETTER_REGEX.test(clean) ||
    !SPEAKER_ALLOWED_REGEX.test(clean) ||
    !hasMeaningfulWords(clean, 2)
  ) {
    throw new AppError(
      400,
      'INVALID_SPEAKER',
      'Người trình bày phải gồm ít nhất 2 từ có nghĩa (4–120 ký tự chữ cái hợp lệ).'
    );
  }
  return clean;
}

function assertValidWorkshopTitle(title) {
  const clean =
    title !== undefined && title !== null
      ? String(title).trim().replace(/\s+/g, ' ')
      : '';
  if (
    !clean ||
    clean.length < 5 ||
    clean.length > 200 ||
    !SPEAKER_LETTER_REGEX.test(clean) ||
    !hasMeaningfulWords(clean, 2)
  ) {
    throw new AppError(
      400,
      'INVALID_TITLE',
      'Tên workshop phải gồm ít nhất 2 từ có nghĩa (5–200 ký tự).'
    );
  }
  return clean;
}

function assertValidWorkshopDescription(description) {
  const clean =
    description !== undefined && description !== null
      ? String(description).trim().replace(/\s+/g, ' ')
      : '';
  if (
    !clean ||
    clean.length < 10 ||
    clean.length > 2000 ||
    !SPEAKER_LETTER_REGEX.test(clean) ||
    !hasMeaningfulWords(clean, 2)
  ) {
    throw new AppError(
      400,
      'INVALID_DESCRIPTION',
      'Nội dung workshop phải mô tả rõ ràng (từ 10–2000 ký tự và ít nhất 2 từ).'
    );
  }
  return clean;
}

export function resolveSessionLookupFields(db, payload = {}, existingSession = null) {
  let resolvedLabel = existingSession ? existingSession.label : null;
  if (payload.session_type_id !== undefined && payload.session_type_id !== null && payload.session_type_id !== '') {
    const typeRow = db
      .prepare('SELECT id, name, active FROM session_types WHERE id = ?')
      .get(Number(payload.session_type_id));
    if (!typeRow || typeRow.active !== 1) {
      throw new AppError(
        400,
        'INVALID_SESSION_TYPE',
        'Tên ca không tồn tại hoặc đã ngừng sử dụng.'
      );
    }
    resolvedLabel = typeRow.name;
  } else if (payload.label !== undefined) {
    const trimmed = String(payload.label).trim();
    if (!trimmed) {
      throw new AppError(400, 'INVALID_LABEL', 'Tên ca không được để trống.');
    }
    if (existingSession && trimmed === existingSession.label) {
      resolvedLabel = trimmed;
    } else {
      const typeRow = db
        .prepare('SELECT id, name FROM session_types WHERE name = ? AND active = 1')
        .get(trimmed);
      if (!typeRow) {
        throw new AppError(
          400,
          'INVALID_SESSION_TYPE',
          'Vui lòng chọn tên ca từ danh mục cho phép.'
        );
      }
      resolvedLabel = typeRow.name;
    }
  }
  if (!resolvedLabel) {
    throw new AppError(400, 'INVALID_LABEL', 'Tên ca không được để trống.');
  }

  let resolvedLocation = existingSession ? existingSession.location : null;
  if (payload.location_id !== undefined && payload.location_id !== null && payload.location_id !== '') {
    const locRow = db
      .prepare('SELECT id, name, active FROM locations WHERE id = ?')
      .get(Number(payload.location_id));
    if (!locRow || locRow.active !== 1) {
      throw new AppError(
        400,
        'INVALID_LOCATION',
        'Địa điểm không tồn tại hoặc đã ngừng sử dụng.'
      );
    }
    resolvedLocation = locRow.name;
  } else if (payload.location !== undefined) {
    const trimmed = String(payload.location).trim();
    if (!trimmed) {
      throw new AppError(
        400,
        'INVALID_LOCATION',
        'Địa điểm tổ chức không được để trống.'
      );
    }
    if (existingSession && trimmed === existingSession.location) {
      resolvedLocation = trimmed;
    } else {
      const locRow = db
        .prepare('SELECT id, name FROM locations WHERE name = ? AND active = 1')
        .get(trimmed);
      if (!locRow) {
        throw new AppError(
          400,
          'INVALID_LOCATION',
          'Vui lòng chọn địa điểm từ danh mục cho phép.'
        );
      }
      resolvedLocation = locRow.name;
    }
  }
  if (!resolvedLocation) {
    throw new AppError(
      400,
      'INVALID_LOCATION',
      'Địa điểm tổ chức không được để trống.'
    );
  }

  return { label: resolvedLabel, location: resolvedLocation };
}

export function validateSessionFields({
  label,
  location,
  capacity,
  seat_rows,
  seat_cols,
  start_at,
  end_at,
  reg_open_at,
  reg_close_at,
  invite_window_minutes = 1440,
}) {
  if (!label || !String(label).trim()) {
    throw new AppError(400, 'INVALID_LABEL', 'Tên ca không được để trống.');
  }
  if (!location || !String(location).trim()) {
    throw new AppError(
      400,
      'INVALID_LOCATION',
      'Địa điểm tổ chức không được để trống.'
    );
  }

  const capNum = Number(capacity);
  if (!Number.isInteger(capNum) || capNum < MIN_CAPACITY || capNum > MAX_CAPACITY) {
    throw new AppError(
      400,
      'INVALID_CAPACITY',
      `Sức chứa của ca phải là số nguyên từ ${MIN_CAPACITY} đến ${MAX_CAPACITY} chỗ.`
    );
  }

  const cols =
    seat_cols !== undefined && seat_cols !== null && seat_cols !== ''
      ? Number(seat_cols)
      : getDefaultGridCols(capNum);
  const rows =
    seat_rows !== undefined && seat_rows !== null && seat_rows !== ''
      ? Number(seat_rows)
      : Math.ceil(capNum / cols);

  if (!Number.isInteger(rows) || rows <= 0 || !Number.isInteger(cols) || cols <= 0) {
    throw new AppError(
      400,
      'INVALID_SEAT_GRID',
      'Số hàng và số cột ghế phải là số nguyên dương.'
    );
  }
  if (rows * cols < capNum) {
    throw new AppError(
      400,
      'INVALID_SEAT_GRID',
      `Lưới ghế (${rows}×${cols} = ${rows * cols}) không đủ cho sức chứa (${capNum}).`
    );
  }

  const inviteWin = Number(invite_window_minutes);
  if (
    !Number.isInteger(inviteWin) ||
    inviteWin < 1 ||
    inviteWin > MAX_INVITE_WINDOW_MINUTES
  ) {
    throw new AppError(
      400,
      'INVALID_INVITE_WINDOW',
      `Thời hạn xác nhận lời mời phải từ 1 đến ${MAX_INVITE_WINDOW_MINUTES} phút (7 ngày).`
    );
  }

  const startMs = parseValidTimestamp(start_at, 'Giờ bắt đầu');
  const endMs = parseValidTimestamp(end_at, 'Giờ kết thúc');
  const openMs = parseValidTimestamp(reg_open_at, 'Giờ mở đăng ký');
  const closeMs = parseValidTimestamp(reg_close_at, 'Giờ đóng đăng ký');

  if (endMs <= startMs) {
    throw new AppError(
      400,
      'END_BEFORE_START',
      'Giờ kết thúc phải sau giờ bắt đầu ca.'
    );
  }

  if (endMs - startMs < MIN_DURATION_MINUTES * 60 * 1000) {
    throw new AppError(
      400,
      'DURATION_TOO_SHORT',
      `Thời lượng ca workshop phải tối thiểu ${MIN_DURATION_MINUTES} phút.`
    );
  }

  if (closeMs > startMs) {
    throw new AppError(
      400,
      'CLOSE_AFTER_START',
      'Thời điểm đóng đăng ký không được sau giờ bắt đầu ca.'
    );
  }

  if (openMs >= closeMs) {
    throw new AppError(
      400,
      'OPEN_AFTER_CLOSE',
      'Thời điểm mở đăng ký phải trước thời điểm đóng đăng ký.'
    );
  }

  return {
    label: String(label).trim(),
    location: String(location).trim(),
    capacity: capNum,
    seat_rows: rows,
    seat_cols: cols,
    invite_window_minutes: inviteWin,
    start_at: new Date(startMs).toISOString(),
    end_at: new Date(endMs).toISOString(),
    reg_open_at: new Date(openMs).toISOString(),
    reg_close_at: new Date(closeMs).toISOString(),
  };
}

function getGuestSeatSetInTx(db, sessionId) {
  const rows = db
    .prepare('SELECT seat_no FROM guest_seats WHERE session_id = ?')
    .all(sessionId);
  return new Set(rows.map((r) => r.seat_no));
}

function resequenceWaitlistInTx(db, sessionId, nowIso) {
  const waitlisted = db
    .prepare(
      `SELECT id, waitlist_no
       FROM registrations
       WHERE session_id = ? AND status = 'WAITLISTED'
       ORDER BY created_at ASC, id ASC`
    )
    .all(sessionId);

  const updateStmt = db.prepare(
    `UPDATE registrations SET waitlist_no = ?, updated_at = ? WHERE id = ?`
  );

  waitlisted.forEach((row, index) => {
    const expectedNo = index + 1;
    if (row.waitlist_no !== expectedNo) {
      updateStmt.run(expectedNo, nowIso, row.id);
    }
  });
}

function computeInviteDeadline(session, nowDate) {
  const nowMs = nowDate.getTime();
  const closeMs = new Date(session.reg_close_at).getTime();
  const startMs = new Date(session.start_at).getTime();
  const hardCutoffMs = Math.min(closeMs, startMs);

  if (hardCutoffMs <= nowMs) {
    return null;
  }

  const windowMs = (session.invite_window_minutes || 1440) * 60 * 1000;
  const expiresMs = Math.min(nowMs + windowMs, hardCutoffMs);
  return new Date(expiresMs).toISOString();
}

function getNextAvailableSeatNoInTx(
  db,
  sessionId,
  capacity,
  preferredSeatNo = null,
  guestSet = null
) {
  const usedRows = db
    .prepare(
      `SELECT seat_no
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
         AND seat_no IS NOT NULL`
    )
    .all(sessionId);

  const used = new Set(usedRows.map((r) => r.seat_no));
  const guests = guestSet || getGuestSeatSetInTx(db, sessionId);

  const pref = Number(preferredSeatNo);
  if (
    Number.isInteger(pref) &&
    pref >= 1 &&
    pref <= capacity &&
    !used.has(pref) &&
    !guests.has(pref)
  ) {
    return pref;
  }

  for (let s = 1; s <= capacity; s += 1) {
    if (!used.has(s) && !guests.has(s)) {
      return s;
    }
  }
  return null;
}

function compactSeatsAfterCapacityChangeInTx(db, sessionId, newCapacity, nowIso) {
  const guestSet = getGuestSeatSetInTx(db, sessionId);
  const holders = db
    .prepare(
      `SELECT id, seat_no
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
       ORDER BY created_at ASC, id ASC`
    )
    .all(sessionId);

  const usedValid = new Set(guestSet);
  const needReassign = [];

  for (const h of holders) {
    if (
      h.seat_no != null &&
      h.seat_no >= 1 &&
      h.seat_no <= newCapacity &&
      !usedValid.has(h.seat_no)
    ) {
      usedValid.add(h.seat_no);
    } else {
      needReassign.push(h);
    }
  }

  if (needReassign.length === 0) return;

  // Clear seat_no first for rows that need reassignment to avoid unique index collision
  const clearStmt = db.prepare(`UPDATE registrations SET seat_no = NULL WHERE id = ?`);
  for (const h of needReassign) {
    clearStmt.run(h.id);
  }

  const updateStmt = db.prepare(
    `UPDATE registrations SET seat_no = ?, updated_at = ? WHERE id = ?`
  );
  let nextSeat = 1;
  for (const h of needReassign) {
    while (usedValid.has(nextSeat)) nextSeat += 1;
    updateStmt.run(nextSeat, nowIso, h.id);
    usedValid.add(nextSeat);
  }
}

export function promoteWaitlistInTx(db, sessionId, nowDate = new Date()) {
  const nowIso = nowDate.toISOString();
  const session = db
    .prepare(
      `SELECT s.*, w.title as workshop_title, w.status as workshop_status
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       WHERE s.id = ?`
    )
    .get(sessionId);

  if (!session || session.workshop_status !== 'PUBLISHED') return [];

  const deadlineIso = computeInviteDeadline(session, nowDate);
  if (!deadlineIso) {
    resequenceWaitlistInTx(db, sessionId, nowIso);
    return [];
  }

  const guestSet = getGuestSeatSetInTx(db, sessionId);
  const occupiedCount = db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
    )
    .get(sessionId).cnt;

  const availableSlots = session.capacity - guestSet.size - occupiedCount;
  if (availableSlots <= 0) {
    resequenceWaitlistInTx(db, sessionId, nowIso);
    return [];
  }

  const candidates = db
    .prepare(
      `SELECT id, user_id, waitlist_no
       FROM registrations
       WHERE session_id = ? AND status = 'WAITLISTED'
       ORDER BY created_at ASC, id ASC
       LIMIT ?`
    )
    .all(sessionId, availableSlots);

  if (candidates.length === 0) {
    return [];
  }

  const updateInviteStmt = db.prepare(`
    UPDATE registrations
    SET status = 'INVITED',
        waitlist_no = NULL,
        seat_no = ?,
        invited_at = ?,
        invite_expires_at = ?,
        updated_at = ?
    WHERE id = ?
  `);

  const insertHistoryStmt = db.prepare(`
    INSERT INTO registration_history (
      registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
    )
    VALUES (?, ?, ?, 'WAITLISTED', 'INVITED', NULL, 'SYSTEM', ?, ?)
  `);

  const insertNotifStmt = db.prepare(`
    INSERT INTO notifications (
      user_id, session_id, registration_id, type, title, message, is_read, created_at
    )
    VALUES (?, ?, ?, 'WAITLIST_INVITED', ?, ?, 0, ?)
  `);

  const promoted = [];
  for (const cand of candidates) {
    const seatNo = getNextAvailableSeatNoInTx(db, sessionId, session.capacity, null, guestSet);
    updateInviteStmt.run(seatNo, nowIso, deadlineIso, nowIso, cand.id);
    insertHistoryStmt.run(
      cand.id,
      sessionId,
      cand.user_id,
      `Mời nhận chỗ từ vị trí chờ #${cand.waitlist_no ?? '?'} (hạn xác nhận: ${formatViDateTime(deadlineIso)})`,
      nowIso
    );
    insertNotifStmt.run(
      cand.user_id,
      sessionId,
      cand.id,
      'Lời mời xác nhận chỗ tham dự',
      `Ca "${session.label}" (${session.workshop_title}) vừa có chỗ trống dành cho bạn. Vui lòng chọn ghế và xác nhận trước ${formatViDateTime(deadlineIso)}.`,
      nowIso
    );
    promoted.push({
      id: cand.id,
      user_id: cand.user_id,
      seat_no: seatNo,
      invite_expires_at: deadlineIso,
    });
  }

  resequenceWaitlistInTx(db, sessionId, nowIso);
  return promoted;
}

export function sweepSessionExpiredInvitesInTx(db, sessionId, nowDate = new Date()) {
  const nowIso = nowDate.toISOString();
  const session = db
    .prepare(
      `SELECT s.*, w.title as workshop_title
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       WHERE s.id = ?`
    )
    .get(sessionId);

  if (!session) return { expired: [], promoted: [] };

  const expiredRows = db
    .prepare(
      `SELECT id, user_id, invite_expires_at
       FROM registrations
       WHERE session_id = ?
         AND status = 'INVITED'
         AND invite_expires_at <= ?
       ORDER BY invite_expires_at ASC, id ASC`
    )
    .all(sessionId, nowIso);

  if (expiredRows.length === 0) {
    return { expired: [], promoted: [] };
  }

  const markExpiredStmt = db.prepare(`
    UPDATE registrations
    SET status = 'EXPIRED',
        seat_no = NULL,
        invite_expires_at = NULL,
        updated_at = ?
    WHERE id = ?
  `);

  const insertHistoryStmt = db.prepare(`
    INSERT INTO registration_history (
      registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
    )
    VALUES (?, ?, ?, 'INVITED', 'EXPIRED', NULL, 'SYSTEM', ?, ?)
  `);

  const insertNotifStmt = db.prepare(`
    INSERT INTO notifications (
      user_id, session_id, registration_id, type, title, message, is_read, created_at
    )
    VALUES (?, ?, ?, 'INVITE_EXPIRED', ?, ?, 0, ?)
  `);

  const markEmailExpiredStmt = db.prepare(`
    UPDATE email_invitations
    SET status = 'EXPIRED'
    WHERE registration_id = ? AND status = 'SENT'
  `);

  for (const row of expiredRows) {
    markExpiredStmt.run(nowIso, row.id);
    markEmailExpiredStmt.run(row.id);
    insertHistoryStmt.run(
      row.id,
      sessionId,
      row.user_id,
      `Hết hạn xác nhận lời mời (${formatViDateTime(row.invite_expires_at)})`,
      nowIso
    );
    insertNotifStmt.run(
      row.user_id,
      sessionId,
      row.id,
      'Lời mời xác nhận chỗ đã hết hạn',
      `Thời hạn xác nhận cho ca "${session.label}" (${session.workshop_title}) đã kết thúc. Chỗ trống đã được chuyển cho người chờ tiếp theo.`,
      nowIso
    );
  }

  const promoted = promoteWaitlistInTx(db, sessionId, nowDate);
  return { expired: expiredRows, promoted };
}

export function sweepSessionEndedAttendanceInTx(db, sessionId, nowDate = new Date()) {
  const nowIso = nowDate.toISOString();
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) return 0;

  if (new Date(session.end_at).getTime() > nowDate.getTime()) {
    return 0;
  }

  const remainingConfirmed = db
    .prepare(
      `SELECT id, user_id
       FROM registrations
       WHERE session_id = ? AND status = 'CONFIRMED'`
    )
    .all(sessionId);

  const markNoShowStmt = db.prepare(
    `UPDATE registrations SET status = 'NO_SHOW', updated_at = ? WHERE id = ?`
  );
  const historyStmt = db.prepare(`
    INSERT INTO registration_history (
      registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
    )
    VALUES (?, ?, ?, 'CONFIRMED', 'NO_SHOW', NULL, 'SYSTEM', 'Vắng mặt khi kết thúc ca', ?)
  `);

  for (const row of remainingConfirmed) {
    markNoShowStmt.run(nowIso, row.id);
    historyStmt.run(row.id, sessionId, row.user_id, nowIso);
  }

  if (session.attendance_finalized === 0) {
    db.prepare(
      `UPDATE sessions SET attendance_finalized = 1, updated_at = ? WHERE id = ?`
    ).run(nowIso, sessionId);
  }

  return remainingConfirmed.length;
}

export async function sweepAllAutomations(db, nowDate = new Date()) {
  const nowIso = nowDate.toISOString();

  const dueInviteSessions = db
    .prepare(
      `SELECT DISTINCT session_id
       FROM registrations
       WHERE status = 'INVITED' AND invite_expires_at <= ?`
    )
    .all(nowIso)
    .map((r) => r.session_id);

  const endedUnfinalizedSessions = db
    .prepare(
      `SELECT id
       FROM sessions
       WHERE end_at <= ? AND attendance_finalized = 0`
    )
    .all(nowIso)
    .map((r) => r.id);

  const sessionIds = [...new Set([...dueInviteSessions, ...endedUnfinalizedSessions])];

  let totalExpired = 0;
  let totalPromoted = 0;
  let totalNoShow = 0;

  for (const sessionId of sessionIds) {
    await withSessionTransaction(db, sessionId, () => {
      const { expired, promoted } = sweepSessionExpiredInvitesInTx(db, sessionId, nowDate);
      const noShowCount = sweepSessionEndedAttendanceInTx(db, sessionId, nowDate);
      totalExpired += expired.length;
      totalPromoted += promoted.length;
      totalNoShow += noShowCount;
    });
  }

  return { totalExpired, totalPromoted, totalNoShow };
}

export function deriveSessionPhase(session, nowDate = new Date()) {
  const nowMs = nowDate.getTime();
  const openMs = new Date(session.reg_open_at).getTime();
  const closeMs = new Date(session.reg_close_at).getTime();
  const startMs = new Date(session.start_at).getTime();
  const endMs = new Date(session.end_at).getTime();
  const wsStatus = session.workshop_status || 'PUBLISHED';

  if (wsStatus === 'DRAFT') {
    return { phase: 'DRAFT', phaseLabel: 'Nháp', displayStatus: 'DRAFT' };
  }
  if (wsStatus === 'CANCELLED') {
    return { phase: 'CANCELLED', phaseLabel: 'Đã hủy', displayStatus: 'CANCELLED' };
  }
  if (nowMs >= endMs) {
    return { phase: 'ENDED', phaseLabel: 'Đã kết thúc', displayStatus: 'ENDED' };
  }
  if (nowMs >= startMs) {
    return { phase: 'ONGOING', phaseLabel: 'Đang diễn ra', displayStatus: 'ONGOING' };
  }
  if (nowMs < openMs) {
    return { phase: 'UPCOMING', phaseLabel: 'Chưa mở đăng ký', displayStatus: 'BEFORE_REG' };
  }
  if (nowMs >= closeMs) {
    return { phase: 'CLOSED', phaseLabel: 'Đã đóng đăng ký', displayStatus: 'REG_CLOSED' };
  }
  return { phase: 'OPEN', phaseLabel: 'Đang mở đăng ký', displayStatus: 'REG_OPEN' };
}

export function enrichSessionMetrics(session, nowDate = new Date()) {
  const confirmedCount = Number(session.confirmed_count || 0);
  const invitedCount = Number(session.invited_count || 0);
  const attendedCount = Number(session.attended_count || 0);
  const noShowCount = Number(session.no_show_count || 0);
  const waitlistedCount = Number(session.waitlisted_count || 0);
  const cancelledCount = Number(session.cancelled_count || 0);
  const expiredCount = Number(session.expired_count || 0);
  const guestCount = Number(session.guest_count || 0);

  const seatsHeld = confirmedCount + invitedCount + attendedCount + noShowCount;
  const studentCapacity = Math.max(0, session.capacity - guestCount);
  const remainingSeats = Math.max(0, session.capacity - guestCount - seatsHeld);

  const { phase, phaseLabel, displayStatus } = deriveSessionPhase(session, nowDate);
  const canEditGuestSeats =
    (session.workshop_status || 'PUBLISHED') !== 'CANCELLED' &&
    nowDate.getTime() < new Date(session.reg_open_at).getTime();

  return {
    ...session,
    confirmed_count: confirmedCount,
    invited_count: invitedCount,
    attended_count: attendedCount,
    no_show_count: noShowCount,
    waitlisted_count: waitlistedCount,
    cancelled_count: cancelledCount,
    expired_count: expiredCount,
    guest_count: guestCount,
    student_capacity: studentCapacity,
    seats_held: seatsHeld,
    remaining_seats: remainingSeats,
    phase,
    phase_label: phaseLabel,
    display_status: displayStatus,
    is_registration_open: phase === 'OPEN',
    can_edit_guest_seats: canEditGuestSeats,
  };
}

export async function listWorkshopsWithSessions(
  db,
  { userId = null, now = new Date() } = {}
) {
  await sweepAllAutomations(db, now);

  const workshopFilter = userId ? `WHERE w.status != 'DRAFT'` : '';
  const workshops = db
    .prepare(
      `SELECT w.*, u.full_name as creator_name
       FROM workshops w
       JOIN users u ON u.id = w.created_by
       ${workshopFilter}
       ORDER BY w.created_at DESC, w.id DESC`
    )
    .all();

  const sessions = db
    .prepare(
      `SELECT
         s.*,
         w.status as workshop_status,
         (SELECT COUNT(*) FROM guest_seats gs WHERE gs.session_id = s.id) as guest_count,
         SUM(CASE WHEN r.status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmed_count,
         SUM(CASE WHEN r.status = 'INVITED' THEN 1 ELSE 0 END) as invited_count,
         SUM(CASE WHEN r.status = 'ATTENDED' THEN 1 ELSE 0 END) as attended_count,
         SUM(CASE WHEN r.status = 'NO_SHOW' THEN 1 ELSE 0 END) as no_show_count,
         SUM(CASE WHEN r.status = 'WAITLISTED' THEN 1 ELSE 0 END) as waitlisted_count,
         SUM(CASE WHEN r.status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_count,
         SUM(CASE WHEN r.status = 'EXPIRED' THEN 1 ELSE 0 END) as expired_count
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       LEFT JOIN registrations r ON r.session_id = s.id
       GROUP BY s.id
       ORDER BY s.start_at ASC, s.id ASC`
    )
    .all();

  const userRegBySession = new Map();
  if (userId) {
    const userRegs = db
      .prepare(
        `SELECT *
         FROM registrations
         WHERE user_id = ?
         ORDER BY id DESC`
      )
      .all(userId);

    for (const reg of userRegs) {
      const existing = userRegBySession.get(reg.session_id);
      const isActive = [
        'WAITLISTED',
        'INVITED',
        'CONFIRMED',
        'ATTENDED',
        'NO_SHOW',
      ].includes(reg.status);
      if (!existing || isActive) {
        if (
          !existing ||
          !['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(
            existing.status
          )
        ) {
          userRegBySession.set(reg.session_id, reg);
        }
      }
    }
  }

  const allSeatRows = db
    .prepare(
      `SELECT session_id, seat_no, status
       FROM registrations
       WHERE status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
         AND seat_no IS NOT NULL
       ORDER BY seat_no ASC`
    )
    .all();

  const occupiedBySession = new Map();
  for (const row of allSeatRows) {
    if (!occupiedBySession.has(row.session_id)) {
      occupiedBySession.set(row.session_id, []);
    }
    occupiedBySession.get(row.session_id).push({
      seat_no: row.seat_no,
      kind: row.status === 'INVITED' ? 'INVITED' : 'CONFIRMED',
    });
  }

  const allGuestRows = db
    .prepare(
      `SELECT session_id, seat_no, guest_name, note
       FROM guest_seats
       ORDER BY seat_no ASC`
    )
    .all();

  const guestsBySession = new Map();
  for (const row of allGuestRows) {
    if (!guestsBySession.has(row.session_id)) {
      guestsBySession.set(row.session_id, []);
    }
    guestsBySession.get(row.session_id).push({
      seat_no: row.seat_no,
      guest_name: row.guest_name,
      note: row.note,
    });
  }

  const sessionsByWorkshop = new Map();
  for (const rawSession of sessions) {
    const enriched = enrichSessionMetrics(rawSession, now);
    enriched.my_registration = userRegBySession.get(rawSession.id) || null;
    enriched.occupied_seats = occupiedBySession.get(rawSession.id) || [];
    enriched.guest_seats = guestsBySession.get(rawSession.id) || [];
    if (!sessionsByWorkshop.has(rawSession.workshop_id)) {
      sessionsByWorkshop.set(rawSession.workshop_id, []);
    }
    sessionsByWorkshop.get(rawSession.workshop_id).push(enriched);
  }

  return workshops.map((ws) => ({
    ...ws,
    sessions: sessionsByWorkshop.get(ws.id) || [],
  }));
}

export function createWorkshop(
  db,
  { actorId, title, description, speaker, status = 'PUBLISHED', sessions = [], now = new Date() }
) {
  const cleanTitle = assertValidWorkshopTitle(title);
  const cleanDescription = assertValidWorkshopDescription(description);
  const cleanSpeaker = assertValidSpeaker(speaker);

  if (!['DRAFT', 'PUBLISHED', 'CANCELLED'].includes(status)) {
    throw new AppError(400, 'INVALID_STATUS', 'Trạng thái workshop không hợp lệ.');
  }

  const validatedSessions = Array.isArray(sessions)
    ? sessions.map((s) => {
        const resolved = resolveSessionLookupFields(db, s);
        return validateSessionFields({ ...s, ...resolved });
      })
    : [];

  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    const wsRes = db
      .prepare(
        `INSERT INTO workshops (title, description, speaker, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        cleanTitle,
        cleanDescription,
        cleanSpeaker,
        status,
        actorId,
        nowIso,
        nowIso
      );

    const workshopId = Number(wsRes.lastInsertRowid);

    const insertSession = db.prepare(`
      INSERT INTO sessions (
        workshop_id, label, start_at, end_at, reg_open_at, reg_close_at,
        location, capacity, seat_rows, seat_cols, invite_window_minutes, attendance_finalized, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);

    const createdSessions = [];
    for (const vs of validatedSessions) {
      const sRes = insertSession.run(
        workshopId,
        vs.label,
        vs.start_at,
        vs.end_at,
        vs.reg_open_at,
        vs.reg_close_at,
        vs.location,
        vs.capacity,
        vs.seat_rows,
        vs.seat_cols,
        vs.invite_window_minutes,
        nowIso,
        nowIso
      );
      createdSessions.push({ id: Number(sRes.lastInsertRowid), ...vs });
    }

    return {
      id: workshopId,
      title: cleanTitle,
      description: cleanDescription,
      speaker: cleanSpeaker,
      status,
      sessions: createdSessions,
    };
  });
}

export function updateWorkshop(
  db,
  { workshopId, title, description, speaker, status, now = new Date() }
) {
  const existing = db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  if (!existing) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const nextTitle = title !== undefined ? assertValidWorkshopTitle(title) : existing.title;
  const nextDescription =
    description !== undefined
      ? assertValidWorkshopDescription(description)
      : existing.description;
  const nextSpeaker =
    speaker !== undefined ? assertValidSpeaker(speaker) : existing.speaker;
  const nextStatus = status !== undefined ? status : existing.status;

  if (!['DRAFT', 'PUBLISHED', 'CANCELLED'].includes(nextStatus)) {
    throw new AppError(400, 'INVALID_STATUS', 'Trạng thái workshop không hợp lệ.');
  }

  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    db.prepare(
      `UPDATE workshops
       SET title = ?, description = ?, speaker = ?, status = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextTitle, nextDescription, nextSpeaker, nextStatus, nowIso, workshopId);

    return db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  });
}

export function deleteWorkshop(db, { workshopId, now = new Date() }) {
  const existing = db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  if (!existing) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const nowMs = now.getTime();
  if (existing.status === 'PUBLISHED') {
    const sessions = db
      .prepare('SELECT id, label, start_at, end_at FROM sessions WHERE workshop_id = ?')
      .all(workshopId);
    const ongoing = sessions.find(
      (s) =>
        new Date(s.start_at).getTime() <= nowMs &&
        nowMs < new Date(s.end_at).getTime()
    );
    if (ongoing) {
      throw new AppError(
        409,
        'CANNOT_DELETE_ONGOING',
        `Không thể xóa workshop đang có ca "${ongoing.label}" đang diễn ra.`
      );
    }
  }

  return runImmediateTransaction(db, () => {
    db.prepare('DELETE FROM workshops WHERE id = ?').run(workshopId);
    return { deleted: true, id: workshopId };
  });
}

export async function deleteSession(db, { sessionId, now = new Date() }) {
  const existing = db
    .prepare(
      `SELECT s.*, w.status as workshop_status
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       WHERE s.id = ?`
    )
    .get(sessionId);
  if (!existing) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  const nowMs = now.getTime();
  if (
    existing.workshop_status === 'PUBLISHED' &&
    new Date(existing.start_at).getTime() <= nowMs &&
    nowMs < new Date(existing.end_at).getTime()
  ) {
    throw new AppError(
      409,
      'CANNOT_DELETE_ONGOING',
      'Không thể xóa ca workshop đang diễn ra.'
    );
  }

  return withSessionTransaction(db, sessionId, () => {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return { deleted: true, id: sessionId };
  });
}

export function createSession(db, { workshopId, payload, now = new Date() }) {
  const workshop = db
    .prepare('SELECT id, status FROM workshops WHERE id = ?')
    .get(workshopId);
  if (!workshop) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const resolved = resolveSessionLookupFields(db, payload);
  const vs = validateSessionFields({ ...payload, ...resolved });
  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    const res = db
      .prepare(
        `INSERT INTO sessions (
          workshop_id, label, start_at, end_at, reg_open_at, reg_close_at,
          location, capacity, seat_rows, seat_cols, invite_window_minutes, attendance_finalized, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        workshopId,
        vs.label,
        vs.start_at,
        vs.end_at,
        vs.reg_open_at,
        vs.reg_close_at,
        vs.location,
        vs.capacity,
        vs.seat_rows,
        vs.seat_cols,
        vs.invite_window_minutes,
        nowIso,
        nowIso
      );

    const sessionId = Number(res.lastInsertRowid);
    const created = db
      .prepare(
        `SELECT s.*, w.status as workshop_status
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);
    return enrichSessionMetrics(created, now);
  });
}

export async function getSessionSeats(db, { sessionId, userId, now = new Date() }) {
  await withSessionTransaction(db, sessionId, () => {
    sweepSessionExpiredInvitesInTx(db, sessionId, now);
  });

  const session = db
    .prepare(
      `SELECT s.*, w.status as workshop_status, w.title as workshop_title
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       WHERE s.id = ?`
    )
    .get(sessionId);

  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  const regs = db
    .prepare(
      `SELECT seat_no, user_id, status
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
         AND seat_no IS NOT NULL`
    )
    .all(sessionId);

  const guests = db
    .prepare('SELECT seat_no, guest_name, note FROM guest_seats WHERE session_id = ?')
    .all(sessionId);

  const regBySeat = new Map(regs.map((r) => [r.seat_no, r]));
  const guestBySeat = new Map(guests.map((g) => [g.seat_no, g]));

  const seats = [];
  const cols = session.seat_cols || getDefaultGridCols(session.capacity);
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let i = 1; i <= session.capacity; i += 1) {
    const r = Math.floor((i - 1) / cols);
    const c = (i - 1) % cols;
    const rowLabel = r < letters.length ? letters[r] : `R${r + 1}`;
    const label = `${rowLabel}${c + 1}`;

    const guest = guestBySeat.get(i);
    const reg = regBySeat.get(i);

    if (guest) {
      seats.push({
        seat_no: i,
        label,
        kind: 'guest',
        availability: 'guest',
        guest_name: guest.guest_name,
      });
    } else if (reg) {
      let availability = reg.status === 'INVITED' ? 'invited' : 'taken';
      if (userId && reg.user_id === userId) {
        availability = 'mine';
      }
      seats.push({
        seat_no: i,
        label,
        kind: 'student',
        availability,
      });
    } else {
      seats.push({
        seat_no: i,
        label,
        kind: 'student',
        availability: 'free',
      });
    }
  }

  return {
    session: enrichSessionMetrics({ ...session, guest_count: guests.length }, now),
    seats,
  };
}

export async function addGuestSeat(
  db,
  { sessionId, seatNo, guestName, note = null, actorId, now = new Date() }
) {
  const numSeat = Number(seatNo);
  if (!Number.isInteger(numSeat) || numSeat < 1) {
    throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
  }
  const cleanGuestName =
    guestName !== undefined && guestName !== null
      ? String(guestName).trim().replace(/\s+/g, ' ')
      : '';
  if (
    !cleanGuestName ||
    cleanGuestName.length < 2 ||
    cleanGuestName.length > 100 ||
    !SPEAKER_LETTER_REGEX.test(cleanGuestName) ||
    !SPEAKER_ALLOWED_REGEX.test(cleanGuestName)
  ) {
    throw new AppError(
      400,
      'INVALID_GUEST_NAME',
      'Tên khách mời phải từ 2–100 ký tự và chứa chữ cái hợp lệ.'
    );
  }
  const cleanNote = note !== undefined && note !== null ? String(note).trim() : null;
  if (cleanNote && cleanNote.length > 200) {
    throw new AppError(400, 'INVALID_GUEST_NOTE', 'Ghi chú khách mời tối đa 200 ký tự.');
  }

  return withSessionTransaction(db, sessionId, () => {
    const session = db
      .prepare(
        `SELECT s.*, w.status as workshop_status
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    if (now.getTime() >= new Date(session.reg_open_at).getTime()) {
      throw new AppError(
        409,
        'GUEST_SEATS_LOCKED',
        'Không thể đánh dấu ghế khách mời sau khi đã mở đăng ký.'
      );
    }

    if (numSeat > session.capacity) {
      throw new AppError(
        400,
        'INVALID_SEAT',
        `Ghế #${numSeat} vượt quá sức chứa (${session.capacity}).`
      );
    }

    const occupiedByStudent = db
      .prepare(
        `SELECT id FROM registrations
         WHERE session_id = ?
           AND seat_no = ?
           AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
      )
      .get(sessionId, numSeat);

    if (occupiedByStudent) {
      throw new AppError(409, 'SEAT_TAKEN', 'Ghế này đang được giữ bởi sinh viên.');
    }

    const existingGuest = db
      .prepare('SELECT id FROM guest_seats WHERE session_id = ? AND seat_no = ?')
      .get(sessionId, numSeat);

    if (existingGuest) {
      throw new AppError(409, 'GUEST_SEAT_EXISTS', 'Ghế này đã được đánh dấu là khách mời.');
    }

    const totalUsed =
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM registrations
           WHERE session_id = ? AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
        )
        .get(sessionId).cnt +
      db
        .prepare('SELECT COUNT(*) as cnt FROM guest_seats WHERE session_id = ?')
        .get(sessionId).cnt;

    if (totalUsed >= session.capacity) {
      throw new AppError(409, 'OVER_CAPACITY', 'Không còn chỗ trống trong sức chứa của ca.');
    }

    const nowIso = now.toISOString();
    const res = db
      .prepare(
        `INSERT INTO guest_seats (session_id, seat_no, guest_name, note, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        numSeat,
        cleanGuestName,
        cleanNote || null,
        actorId,
        nowIso
      );

    return db
      .prepare('SELECT * FROM guest_seats WHERE id = ?')
      .get(Number(res.lastInsertRowid));
  });
}

export async function removeGuestSeat(db, { sessionId, seatNo, now = new Date() }) {
  const numSeat = Number(seatNo);
  if (!Number.isInteger(numSeat) || numSeat < 1) {
    throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
  }

  return withSessionTransaction(db, sessionId, () => {
    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    if (now.getTime() >= new Date(session.reg_open_at).getTime()) {
      throw new AppError(
        409,
        'GUEST_SEATS_LOCKED',
        'Không thể chỉnh sửa ghế khách mời sau khi đã mở đăng ký.'
      );
    }

    const existing = db
      .prepare('SELECT id FROM guest_seats WHERE session_id = ? AND seat_no = ?')
      .get(sessionId, numSeat);

    if (!existing) {
      throw new AppError(404, 'GUEST_SEAT_NOT_FOUND', 'Không tìm thấy ghế khách mời này.');
    }

    db.prepare('DELETE FROM guest_seats WHERE id = ?').run(existing.id);
    return { deleted: true, seat_no: numSeat };
  });
}

function checkScheduleConflictInTx(db, { userId, session, excludeRegistrationId = null }) {
  const activeHoldings = db
    .prepare(
      `SELECT r.id as reg_id, s.id as session_id, s.label as session_label,
              s.start_at, s.end_at, w.title as workshop_title
       FROM registrations r
       JOIN sessions s ON s.id = r.session_id
       JOIN workshops w ON w.id = s.workshop_id
       WHERE r.user_id = ?
         AND r.status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
         AND r.session_id != ?`
    )
    .all(userId, session.id);

  for (const other of activeHoldings) {
    if (excludeRegistrationId && other.reg_id === excludeRegistrationId) continue;
    if (intervalsOverlap(session.start_at, session.end_at, other.start_at, other.end_at)) {
      throw new AppError(
        409,
        'SCHEDULE_CONFLICT',
        `Trùng khung giờ với ca "${other.session_label}" (${other.workshop_title}). Bạn không thể giữ hai ca giao nhau về thời gian.`
      );
    }
  }
}

export async function registerForSession(
  db,
  { userId, sessionId, preferredSeatNo = null, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const session = db
      .prepare(
        `SELECT s.*, w.title as workshop_title, w.status as workshop_status
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    if (session.workshop_status !== 'PUBLISHED') {
      throw new AppError(
        409,
        'WORKSHOP_NOT_PUBLISHED',
        'Workshop chưa được phát hành hoặc đã bị hủy.'
      );
    }

    const openMs = new Date(session.reg_open_at).getTime();
    const closeMs = new Date(session.reg_close_at).getTime();
    const startMs = new Date(session.start_at).getTime();

    if (nowMs < openMs) {
      throw new AppError(409, 'REGISTRATION_NOT_OPEN', 'Ca này chưa mở đăng ký.');
    }
    if (nowMs >= closeMs || nowMs >= startMs) {
      throw new AppError(409, 'REGISTRATION_CLOSED', 'Ca này đã đóng đăng ký.');
    }

    const existingActive = db
      .prepare(
        `SELECT id, status, waitlist_no
         FROM registrations
         WHERE user_id = ?
           AND session_id = ?
           AND status IN ('WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW')`
      )
      .get(userId, sessionId);

    if (existingActive) {
      throw new AppError(
        409,
        'ALREADY_REGISTERED',
        'Bạn đã đăng ký ca này rồi.'
      );
    }

    // Hard schedule conflict guard inside transaction
    checkScheduleConflictInTx(db, { userId, session });

    const guestSet = getGuestSeatSetInTx(db, sessionId);
    const usedRows = db
      .prepare(
        `SELECT seat_no
         FROM registrations
         WHERE session_id = ?
           AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
           AND seat_no IS NOT NULL`
      )
      .all(sessionId);
    const usedSet = new Set(usedRows.map((r) => r.seat_no));

    const seatsHeld = db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM registrations
         WHERE session_id = ?
           AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
      )
      .get(sessionId).cnt;

    const waitlistedCount = db
      .prepare(
        `SELECT COUNT(*) as cnt
         FROM registrations
         WHERE session_id = ? AND status = 'WAITLISTED'`
      )
      .get(sessionId).cnt;

    const availableSeats = session.capacity - guestSet.size - seatsHeld;

    if (preferredSeatNo !== null && preferredSeatNo !== undefined) {
      const prefNum = Number(preferredSeatNo);
      if (!Number.isInteger(prefNum) || prefNum < 1 || prefNum > session.capacity) {
        throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
      }
      if (guestSet.has(prefNum)) {
        throw new AppError(
          409,
          'GUEST_SEAT',
          'Ghế này được dành cho khách mời, không thể chọn.'
        );
      }
      if (usedSet.has(prefNum)) {
        throw new AppError(
          409,
          'SEAT_TAKEN',
          'Ghế đã có người chọn. Vui lòng chọn ghế khác.'
        );
      }
      if (availableSeats <= 0 || waitlistedCount > 0) {
        throw new AppError(
          409,
          'SEAT_TAKEN',
          'Ghế đã có người chọn hoặc ca đã chuyển sang hàng chờ.'
        );
      }
    }

    if (availableSeats > 0 && waitlistedCount === 0) {
      const assignedSeatNo =
        preferredSeatNo !== null && preferredSeatNo !== undefined
          ? Number(preferredSeatNo)
          : getNextAvailableSeatNoInTx(db, sessionId, session.capacity, null, guestSet);

      let res;
      try {
        res = db
          .prepare(
            `INSERT INTO registrations (
              user_id, session_id, status, waitlist_no, seat_no, invite_expires_at,
              invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
            )
            VALUES (?, ?, 'CONFIRMED', NULL, ?, NULL, NULL, ?, NULL, NULL, ?, ?)`
          )
          .run(userId, sessionId, assignedSeatNo, nowIso, nowIso, nowIso);
      } catch (err) {
        if (String(err?.message || '').includes('uq_session_seat_active')) {
          throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
        }
        throw err;
      }

      const regId = Number(res.lastInsertRowid);

      db.prepare(
        `INSERT INTO registration_history (
          registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
        )
        VALUES (?, ?, ?, NULL, 'CONFIRMED', ?, 'SV', 'Đăng ký chỗ thành công', ?)`
      ).run(regId, sessionId, userId, userId, nowIso);

      db.prepare(
        `INSERT INTO notifications (
          user_id, session_id, registration_id, type, title, message, is_read, created_at
        )
        VALUES (?, ?, ?, 'REGISTRATION_CONFIRMED', ?, ?, 0, ?)`
      ).run(
        userId,
        sessionId,
        regId,
        'Đăng ký tham dự thành công',
        `Bạn đã có chỗ tại "${session.label}" (${session.workshop_title}). Địa điểm: ${session.location}, bắt đầu lúc ${formatViDateTime(session.start_at)}.`,
        nowIso
      );

      const registration = db
        .prepare('SELECT * FROM registrations WHERE id = ?')
        .get(regId);

      return {
        registration,
        message: 'Đã có chỗ',
      };
    }

    const nextWaitlistNo = waitlistedCount + 1;
    const res = db
      .prepare(
        `INSERT INTO registrations (
          user_id, session_id, status, waitlist_no, invite_expires_at,
          invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
        )
        VALUES (?, ?, 'WAITLISTED', ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`
      )
      .run(userId, sessionId, nextWaitlistNo, nowIso, nowIso);

    const regId = Number(res.lastInsertRowid);

    db.prepare(
      `INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, NULL, 'WAITLISTED', ?, 'SV', ?, ?)`
    ).run(
      regId,
      sessionId,
      userId,
      userId,
      `Vào danh sách chờ vị trí #${nextWaitlistNo}`,
      nowIso
    );

    const registration = db.prepare('SELECT * FROM registrations WHERE id = ?').get(regId);

    return {
      registration,
      message: `Bạn đứng thứ ${nextWaitlistNo}`,
    };
  });
}

export async function cancelRegistration(db, { registrationId, userId, now = new Date() }) {
  const lookup = db
    .prepare('SELECT id, session_id, user_id FROM registrations WHERE id = ?')
    .get(registrationId);

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền thao tác trên đăng ký này.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, () => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    sweepSessionExpiredInvitesInTx(db, lookup.session_id, now);

    const reg = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);
    const session = db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(lookup.session_id);

    if (reg.status === 'EXPIRED') {
      return { alreadyExpired: true };
    }

    if (!['WAITLISTED', 'INVITED', 'CONFIRMED'].includes(reg.status)) {
      throw new AppError(
        400,
        'CANNOT_CANCEL_STATUS',
        'Đăng ký này đã kết thúc và không thể hủy.'
      );
    }

    if (nowMs >= new Date(session.start_at).getTime()) {
      throw new AppError(
        400,
        'SESSION_ALREADY_STARTED',
        'Không thể hủy đăng ký sau khi ca đã bắt đầu.'
      );
    }

    const oldStatus = reg.status;
    const oldSeatNo = reg.seat_no;

    db.prepare(
      `UPDATE registrations
       SET status = 'CANCELLED',
           waitlist_no = NULL,
           seat_no = NULL,
           invite_expires_at = NULL,
           cancelled_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nowIso, nowIso, registrationId);

    const reasonMap = {
      WAITLISTED: 'Rời danh sách chờ',
      INVITED: 'Hủy lời mời nhận chỗ',
      CONFIRMED: 'Hủy chỗ đã đăng ký',
    };

    db.prepare(
      `INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, ?, 'CANCELLED', ?, 'SV', ?, ?)`
    ).run(
      registrationId,
      lookup.session_id,
      userId,
      oldStatus,
      userId,
      reasonMap[oldStatus],
      nowIso
    );

    let promoted = [];
    if (oldStatus === 'WAITLISTED') {
      resequenceWaitlistInTx(db, lookup.session_id, nowIso);
    } else {
      promoted = promoteWaitlistInTx(db, lookup.session_id, now);
    }

    const emailInviteUpdate = db
      .prepare(
        `UPDATE email_invitations
         SET status = 'CANCELLED'
         WHERE registration_id = ?`
      )
      .run(registrationId);

    if (oldStatus === 'INVITED') {
      const svUser = db.prepare('SELECT full_name, email FROM users WHERE id = ?').get(userId);
      const sessInfo = db
        .prepare(
          `SELECT s.label, s.capacity, s.seat_cols, w.title as workshop_title
           FROM sessions s
           JOIN workshops w ON w.id = s.workshop_id
           WHERE s.id = ?`
        )
        .get(lookup.session_id);
      const cols = sessInfo?.seat_cols || getDefaultGridCols(sessInfo?.capacity || session.capacity);
      const seatLabel = oldSeatNo ? formatSeatCode(oldSeatNo, cols) : null;
      const prefix = emailInviteUpdate.changes > 0 ? 'hủy lời mời qua email' : 'hủy lời mời giữ chỗ';
      notifyOrganizersInTx(db, {
        sessionId: lookup.session_id,
        registrationId,
        type: 'INVITE_DECLINED',
        title: 'Sinh viên từ chối / hủy lời mời',
        message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã ${prefix} cho "${sessInfo?.label || session.label}"${seatLabel ? ` (ghế ${seatLabel})` : ''}.`,
        nowIso,
      });
    }

    const updated = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);

    return {
      alreadyExpired: false,
      registration: updated,
      promotedCount: promoted.length,
    };
  });

  if (outcome.alreadyExpired) {
    throw new AppError(
      409,
      'INVITE_ALREADY_EXPIRED',
      'Lời mời xác nhận chỗ đã hết hạn trước đó.'
    );
  }

  return outcome;
}

export async function confirmInvite(
  db,
  { registrationId, userId, seatNo = null, now = new Date() }
) {
  const lookup = db
    .prepare('SELECT id, session_id, user_id FROM registrations WHERE id = ?')
    .get(registrationId);

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền xác nhận đăng ký này.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, () => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const reg = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);
    const session = db
      .prepare(
        `SELECT s.*, w.title as workshop_title
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(lookup.session_id);

    if (reg.status === 'EXPIRED') {
      return { expired: true };
    }

    if (reg.status !== 'INVITED') {
      throw new AppError(
        400,
        'NOT_INVITED',
        'Lượt đăng ký này không ở trạng thái chờ xác nhận lời mời.'
      );
    }

    const expiresMs = new Date(reg.invite_expires_at).getTime();
    if (nowMs > expiresMs) {
      sweepSessionExpiredInvitesInTx(db, lookup.session_id, now);
      return { expired: true };
    }

    checkScheduleConflictInTx(db, {
      userId,
      session,
      excludeRegistrationId: registrationId,
    });

    const guestSet = getGuestSeatSetInTx(db, lookup.session_id);
    let chosenSeatNo = reg.seat_no;

    if (seatNo !== null && seatNo !== undefined) {
      const requested = Number(seatNo);
      if (!Number.isInteger(requested) || requested < 1 || requested > session.capacity) {
        throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
      }
      if (guestSet.has(requested)) {
        throw new AppError(409, 'GUEST_SEAT', 'Ghế này dành cho khách mời.');
      }
      const conflictSeat = db
        .prepare(
          `SELECT id FROM registrations
           WHERE session_id = ?
             AND seat_no = ?
             AND id != ?
             AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
        )
        .get(lookup.session_id, requested, registrationId);
      if (conflictSeat) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
      }
      chosenSeatNo = requested;
    } else if (chosenSeatNo == null) {
      chosenSeatNo = getNextAvailableSeatNoInTx(
        db,
        lookup.session_id,
        session.capacity,
        null,
        guestSet
      );
    }

    try {
      db.prepare(
        `UPDATE registrations
         SET status = 'CONFIRMED',
             seat_no = ?,
             invite_expires_at = NULL,
             confirmed_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(chosenSeatNo, nowIso, nowIso, registrationId);
    } catch (err) {
      if (String(err?.message || '').includes('uq_session_seat_active')) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
      }
      throw err;
    }

    db.prepare(
      `INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, 'INVITED', 'CONFIRMED', ?, 'SV', 'Xác nhận lời mời giữ chỗ', ?)`
    ).run(registrationId, lookup.session_id, userId, userId, nowIso);

    db.prepare(
      `INSERT INTO notifications (
        user_id, session_id, registration_id, type, title, message, is_read, created_at
      )
      VALUES (?, ?, ?, 'REGISTRATION_CONFIRMED', ?, ?, 0, ?)`
    ).run(
      userId,
      lookup.session_id,
      registrationId,
      'Đã xác nhận chỗ tham dự',
      `Bạn đã xác nhận chỗ cho "${session.label}" (${session.workshop_title}). Địa điểm: ${session.location}, bắt đầu lúc ${formatViDateTime(session.start_at)}.`,
      nowIso
    );

    db.prepare(
      `UPDATE email_invitations
       SET status = 'ACCEPTED'
       WHERE registration_id = ?`
    ).run(registrationId);

    const svUser = db.prepare('SELECT full_name, email FROM users WHERE id = ?').get(userId);
    const cols = session.seat_cols || getDefaultGridCols(session.capacity);
    const seatLabel = chosenSeatNo ? formatSeatCode(chosenSeatNo, cols) : null;
    notifyOrganizersInTx(db, {
      sessionId: lookup.session_id,
      registrationId,
      type: 'INVITE_CONFIRMED',
      title: 'Sinh viên đã xác nhận lời mời',
      message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã xác nhận tham dự "${session.label}" (${session.workshop_title})${seatLabel ? ` tại ghế ${seatLabel}` : ''}.`,
      nowIso,
    });

    const updated = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);

    return { expired: false, registration: updated };
  });

  if (outcome.expired) {
    throw new AppError(
      409,
      'INVITE_EXPIRED',
      'Lời mời của bạn đã quá thời hạn xác nhận và được chuyển cho người kế tiếp.'
    );
  }

  return outcome;
}

export async function declineInvite(db, { registrationId, userId, now = new Date() }) {
  const lookup = db
    .prepare('SELECT id, session_id, user_id FROM registrations WHERE id = ?')
    .get(registrationId);

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền thao tác trên đăng ký này.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, () => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const reg = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);

    if (reg.status === 'EXPIRED') {
      return { expired: true };
    }

    if (reg.status !== 'INVITED') {
      throw new AppError(
        400,
        'NOT_INVITED',
        'Lượt đăng ký này không ở trạng thái chờ xác nhận lời mời.'
      );
    }

    if (nowMs > new Date(reg.invite_expires_at).getTime()) {
      sweepSessionExpiredInvitesInTx(db, lookup.session_id, now);
      return { expired: true };
    }

    const declinedSeatNo = reg.seat_no;

    db.prepare(
      `UPDATE registrations
       SET status = 'CANCELLED',
           seat_no = NULL,
           invite_expires_at = NULL,
           cancelled_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nowIso, nowIso, registrationId);

    db.prepare(
      `INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, 'INVITED', 'CANCELLED', ?, 'SV', 'Từ chối lời mời nhận chỗ', ?)`
    ).run(registrationId, lookup.session_id, userId, userId, nowIso);

    const promoted = promoteWaitlistInTx(db, lookup.session_id, now);
    db.prepare(
      `UPDATE email_invitations
       SET status = 'CANCELLED'
       WHERE registration_id = ?`
    ).run(registrationId);

    const svUser = db.prepare('SELECT full_name, email FROM users WHERE id = ?').get(userId);
    const sessInfo = db
      .prepare(
        `SELECT s.label, s.capacity, s.seat_cols, w.title as workshop_title
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(lookup.session_id);
    const cols = sessInfo?.seat_cols || getDefaultGridCols(sessInfo?.capacity || 20);
    const seatLabel = declinedSeatNo ? formatSeatCode(declinedSeatNo, cols) : null;
    notifyOrganizersInTx(db, {
      sessionId: lookup.session_id,
      registrationId,
      type: 'INVITE_DECLINED',
      title: 'Sinh viên đã từ chối lời mời',
      message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã từ chối lời mời tham dự "${sessInfo?.label || ''}" (${sessInfo?.workshop_title || ''})${seatLabel ? ` (ghế ${seatLabel})` : ''}.`,
      nowIso,
    });

    const updated = db
      .prepare('SELECT * FROM registrations WHERE id = ?')
      .get(registrationId);

    return { expired: false, registration: updated, promotedCount: promoted.length };
  });

  if (outcome.expired) {
    throw new AppError(
      409,
      'INVITE_EXPIRED',
      'Lời mời đã hết hạn trước khi bạn từ chối.'
    );
  }

  return outcome;
}

export async function listMyRegistrations(db, { userId, now = new Date() }) {
  await sweepAllAutomations(db, now);

  const rows = db
    .prepare(
      `SELECT
         r.*,
         s.label as session_label,
         s.start_at,
         s.end_at,
         s.reg_open_at,
         s.reg_close_at,
         s.location,
         s.capacity,
         s.seat_cols,
         w.id as workshop_id,
         w.title as workshop_title,
         w.description as workshop_description,
         w.speaker as workshop_speaker,
         w.status as workshop_status
       FROM registrations r
       JOIN sessions s ON s.id = r.session_id
       JOIN workshops w ON w.id = s.workshop_id
       WHERE r.user_id = ?
       ORDER BY
         CASE r.status
           WHEN 'INVITED' THEN 1
           WHEN 'CONFIRMED' THEN 2
           WHEN 'WAITLISTED' THEN 3
           WHEN 'ATTENDED' THEN 4
           WHEN 'NO_SHOW' THEN 5
           WHEN 'EXPIRED' THEN 6
           WHEN 'CANCELLED' THEN 7
         END ASC,
         r.created_at DESC`
    )
    .all(userId);

  return rows.map((row) => {
    const { phase, phaseLabel, displayStatus } = deriveSessionPhase(row, now);
    return {
      ...row,
      session_phase: phase,
      session_phase_label: phaseLabel,
      session_display_status: displayStatus,
    };
  });
}

export async function updateSession(
  db,
  { sessionId, actorId, patch, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();

    const current = db
      .prepare(
        `SELECT s.*, w.title as workshop_title, w.status as workshop_status
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!current) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    const resolvedLookups = resolveSessionLookupFields(db, patch, current);
    const mergedInput = {
      label: resolvedLookups.label,
      location: resolvedLookups.location,
      capacity: patch.capacity !== undefined ? patch.capacity : current.capacity,
      seat_rows: patch.seat_rows !== undefined ? patch.seat_rows : undefined,
      seat_cols: patch.seat_cols !== undefined ? patch.seat_cols : undefined,
      start_at: patch.start_at !== undefined ? patch.start_at : current.start_at,
      end_at: patch.end_at !== undefined ? patch.end_at : current.end_at,
      reg_open_at:
        patch.reg_open_at !== undefined ? patch.reg_open_at : current.reg_open_at,
      reg_close_at:
        patch.reg_close_at !== undefined ? patch.reg_close_at : current.reg_close_at,
      invite_window_minutes:
        patch.invite_window_minutes !== undefined
          ? patch.invite_window_minutes
          : current.invite_window_minutes,
    };

    const validated = validateSessionFields(mergedInput);

    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status IN ('CONFIRMED', 'ATTENDED', 'NO_SHOW') THEN 1 ELSE 0 END) as confirmed_seats,
           SUM(CASE WHEN status = 'INVITED' THEN 1 ELSE 0 END) as invited_seats
         FROM registrations
         WHERE session_id = ?`
      )
      .get(sessionId);

    const guestCount = db
      .prepare('SELECT COUNT(*) as cnt FROM guest_seats WHERE session_id = ?')
      .get(sessionId).cnt;

    const confirmedSeats = Number(counts.confirmed_seats || 0);
    const invitedSeats = Number(counts.invited_seats || 0);
    const occupiedSeats = confirmedSeats + invitedSeats + guestCount;

    if (validated.capacity < occupiedSeats) {
      throw new AppError(
        400,
        'CAPACITY_BELOW_OCCUPIED',
        `Không thể giảm sức chứa xuống ${validated.capacity} khi đang có ${occupiedSeats} chỗ đã xác nhận, giữ mời hoặc khách mời.`
      );
    }

    const maxGuestSeat = db
      .prepare('SELECT MAX(seat_no) as max_seat FROM guest_seats WHERE session_id = ?')
      .get(sessionId).max_seat;
    if (maxGuestSeat && validated.capacity < maxGuestSeat) {
      throw new AppError(
        400,
        'CAPACITY_BELOW_GUEST_SEAT',
        `Không thể giảm sức chứa xuống dưới vị trí ghế khách mời #${maxGuestSeat}.`
      );
    }

    const trackedFields = [
      'label',
      'start_at',
      'end_at',
      'reg_open_at',
      'reg_close_at',
      'location',
      'capacity',
      'invite_window_minutes',
    ];

    const changes = [];
    for (const field of trackedFields) {
      const oldVal = String(current[field]);
      const newVal = String(validated[field]);
      if (oldVal !== newVal) {
        changes.push({ field, oldVal, newVal });
      }
    }

    if (changes.length === 0) {
      return {
        session: current,
        changes: [],
        notifiedCount: 0,
        promotedCount: 0,
      };
    }

    db.prepare(
      `UPDATE sessions
       SET label = ?,
           start_at = ?,
           end_at = ?,
           reg_open_at = ?,
           reg_close_at = ?,
           location = ?,
           capacity = ?,
           seat_rows = ?,
           seat_cols = ?,
           invite_window_minutes = ?,
           attendance_finalized = CASE WHEN ? > ? THEN 0 ELSE attendance_finalized END,
           updated_at = ?
       WHERE id = ?`
    ).run(
      validated.label,
      validated.start_at,
      validated.end_at,
      validated.reg_open_at,
      validated.reg_close_at,
      validated.location,
      validated.capacity,
      validated.seat_rows,
      validated.seat_cols,
      validated.invite_window_minutes,
      validated.end_at,
      nowIso,
      nowIso,
      sessionId
    );

    if (validated.capacity < current.capacity) {
      compactSeatsAfterCapacityChangeInTx(db, sessionId, validated.capacity, nowIso);
    }

    const insertChangeStmt = db.prepare(`
      INSERT INTO session_changes (session_id, field_name, old_value, new_value, changed_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const ch of changes) {
      insertChangeStmt.run(sessionId, ch.field, ch.oldVal, ch.newVal, actorId, nowIso);
    }

    const hardCutoffIso = new Date(
      Math.min(
        new Date(validated.reg_close_at).getTime(),
        new Date(validated.start_at).getTime()
      )
    ).toISOString();

    db.prepare(
      `UPDATE registrations
       SET invite_expires_at = ?, updated_at = ?
       WHERE session_id = ?
         AND status = 'INVITED'
         AND invite_expires_at > ?`
    ).run(hardCutoffIso, nowIso, sessionId, hardCutoffIso);

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    const scheduleFieldsChanged = changes.filter((c) =>
      ['start_at', 'end_at', 'location'].includes(c.field)
    );

    let notifiedCount = 0;
    if (scheduleFieldsChanged.length > 0) {
      const summaryParts = scheduleFieldsChanged.map((c) => {
        if (c.field === 'start_at') {
          return `Giờ bắt đầu: ${formatViDateTime(c.oldVal)} → ${formatViDateTime(c.newVal)}`;
        }
        if (c.field === 'end_at') {
          return `Giờ kết thúc: ${formatViDateTime(c.oldVal)} → ${formatViDateTime(c.newVal)}`;
        }
        return `Địa điểm: "${c.oldVal}" → "${c.newVal}"`;
      });

      const recipients = db
        .prepare(
          `SELECT id, user_id
           FROM registrations
           WHERE session_id = ?
             AND status IN ('CONFIRMED', 'INVITED')`
        )
        .all(sessionId);

      const insertNotifStmt = db.prepare(`
        INSERT INTO notifications (
          user_id, session_id, registration_id, type, title, message, is_read, created_at
        )
        VALUES (?, ?, ?, 'SCHEDULE_CHANGED', ?, ?, 0, ?)
      `);

      for (const rec of recipients) {
        insertNotifStmt.run(
          rec.user_id,
          sessionId,
          rec.id,
          `Thay đổi lịch "${validated.label}"`,
          `Thông tin "${validated.label}" (${current.workshop_title}) vừa được cập nhật: ${summaryParts.join(' | ')}.`,
          nowIso
        );
        notifiedCount += 1;
      }
    }

    let promoted = [];
    if (
      validated.capacity > current.capacity ||
      validated.reg_close_at !== current.reg_close_at ||
      validated.start_at !== current.start_at
    ) {
      promoted = promoteWaitlistInTx(db, sessionId, now);
    }

    const updatedSession = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);

    return {
      session: updatedSession,
      changes,
      notifiedCount,
      promotedCount: promoted.length,
    };
  });
}

export async function getSessionDetailForBtc(db, { sessionId, now = new Date() }) {
  await withSessionTransaction(db, sessionId, () => {
    sweepSessionExpiredInvitesInTx(db, sessionId, now);
    sweepSessionEndedAttendanceInTx(db, sessionId, now);
  });

  const session = db
    .prepare(
      `SELECT
         s.*,
         w.title as workshop_title,
         w.description as workshop_description,
         w.speaker as workshop_speaker,
         w.status as workshop_status,
         (SELECT COUNT(*) FROM guest_seats gs WHERE gs.session_id = s.id) as guest_count,
         SUM(CASE WHEN r.status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmed_count,
         SUM(CASE WHEN r.status = 'INVITED' THEN 1 ELSE 0 END) as invited_count,
         SUM(CASE WHEN r.status = 'ATTENDED' THEN 1 ELSE 0 END) as attended_count,
         SUM(CASE WHEN r.status = 'NO_SHOW' THEN 1 ELSE 0 END) as no_show_count,
         SUM(CASE WHEN r.status = 'WAITLISTED' THEN 1 ELSE 0 END) as waitlisted_count,
         SUM(CASE WHEN r.status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_count,
         SUM(CASE WHEN r.status = 'EXPIRED' THEN 1 ELSE 0 END) as expired_count
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       LEFT JOIN registrations r ON r.session_id = s.id
       WHERE s.id = ?
       GROUP BY s.id`
    )
    .get(sessionId);

  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  const enrichedSession = enrichSessionMetrics(session, now);

  const guestSeats = db
    .prepare(
      `SELECT gs.*, u.full_name as creator_name
       FROM guest_seats gs
       LEFT JOIN users u ON u.id = gs.created_by
       WHERE gs.session_id = ?
       ORDER BY gs.seat_no ASC`
    )
    .all(sessionId);

  const allRegistrations = db
    .prepare(
      `SELECT
         r.*,
         u.full_name,
         u.email,
         u.student_code
       FROM registrations r
       JOIN users u ON u.id = r.user_id
       WHERE r.session_id = ?
       ORDER BY r.created_at ASC, r.id ASC`
    )
    .all(sessionId);

  const confirmedGroup = allRegistrations.filter((r) =>
    ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(r.status)
  );
  const invitedGroup = allRegistrations.filter((r) => r.status === 'INVITED');
  const waitlistedGroup = allRegistrations
    .filter((r) => r.status === 'WAITLISTED')
    .sort((a, b) => (a.waitlist_no ?? 999999) - (b.waitlist_no ?? 999999));
  const inactiveGroup = allRegistrations
    .filter((r) => ['CANCELLED', 'EXPIRED'].includes(r.status))
    .reverse();

  const totalRegistrations = allRegistrations.length;
  const seatHoldersCount = confirmedGroup.length;
  const attendedCount = enrichedSession.attended_count;
  const noShowCount = enrichedSession.no_show_count;
  const uncheckedCount = enrichedSession.confirmed_count;
  const cancelledCount = enrichedSession.cancelled_count;
  const expiredCount = enrichedSession.expired_count;
  const cancelledOrExpiredCount = cancelledCount + expiredCount;
  const dropOffCount = cancelledCount + expiredCount + noShowCount;
  const attendanceRate =
    seatHoldersCount > 0
      ? Number(((attendedCount / seatHoldersCount) * 100).toFixed(1))
      : 0;

  const sessionChanges = db
    .prepare(
      `SELECT sc.*, u.full_name as actor_name
       FROM session_changes sc
       JOIN users u ON u.id = sc.changed_by
       WHERE sc.session_id = ?
       ORDER BY sc.created_at DESC, sc.id DESC`
    )
    .all(sessionId);

  const registrationHistory = db
    .prepare(
      `SELECT
         rh.*,
         u.full_name as student_name,
         u.student_code,
         actor.full_name as actor_name
       FROM registration_history rh
       JOIN users u ON u.id = rh.user_id
       LEFT JOIN users actor ON actor.id = rh.actor_id
       WHERE rh.session_id = ?
       ORDER BY rh.created_at DESC, rh.id DESC
       LIMIT 200`
    )
    .all(sessionId);

  const emailInvitations = db
    .prepare(
      `SELECT
         ei.*,
         u.full_name,
         u.student_code,
         r.status as registration_status,
         r.seat_no as registration_seat_no
       FROM email_invitations ei
       LEFT JOIN users u ON u.id = ei.user_id
       LEFT JOIN registrations r ON r.id = ei.registration_id
       WHERE ei.session_id = ?
       ORDER BY ei.created_at DESC, ei.id DESC`
    )
    .all(sessionId);

  return {
    session: enrichedSession,
    guest_seats: guestSeats,
    email_invitations: emailInvitations,
    rosters: {
      confirmed: confirmedGroup,
      invited: invitedGroup,
      waitlisted: waitlistedGroup,
      inactive: inactiveGroup,
    },
    reconciliation: {
      capacity: enrichedSession.capacity,
      guest_seats: guestSeats.length,
      seat_holders: seatHoldersCount,
      attended: attendedCount,
      no_show: noShowCount,
      unchecked: uncheckedCount,
    },
    statistics: {
      total_registrations: totalRegistrations,
      seat_holders: seatHoldersCount,
      attended: attendedCount,
      no_show: noShowCount,
      unchecked: uncheckedCount,
      waitlisted: enrichedSession.waitlisted_count,
      invited: enrichedSession.invited_count,
      cancelled: cancelledCount,
      expired: expiredCount,
      cancelled_or_expired: cancelledOrExpiredCount,
      drop_off: dropOffCount,
      attendance_rate: attendanceRate,
    },
    session_changes: sessionChanges,
    registration_history: registrationHistory,
  };
}

export async function markAttendance(
  db,
  { sessionId, registrationId, status, actorId, now = new Date() }
) {
  if (!['ATTENDED', 'NO_SHOW', 'CONFIRMED'].includes(status)) {
    throw new AppError(
      400,
      'INVALID_ATTENDANCE_STATUS',
      'Trạng thái điểm danh không hợp lệ.'
    );
  }

  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();

    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    if (now.getTime() < new Date(session.start_at).getTime()) {
      throw new AppError(
        409,
        'ATTENDANCE_NOT_STARTED',
        'Chỉ có thể điểm danh khi ca workshop đang diễn ra hoặc đã kết thúc.'
      );
    }

    const reg = db
      .prepare('SELECT * FROM registrations WHERE id = ? AND session_id = ?')
      .get(registrationId, sessionId);

    if (!reg) {
      throw new AppError(
        400,
        'NOT_IN_SESSION',
        'Người dùng không thuộc danh sách đăng ký của ca này.'
      );
    }

    if (!['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(reg.status)) {
      throw new AppError(
        400,
        'NOT_CONFIRMED_SEAT',
        'Chỉ có thể điểm danh người đã có chỗ chính thức.'
      );
    }

    if (session.attendance_finalized === 1 && status === 'CONFIRMED') {
      throw new AppError(
        400,
        'ATTENDANCE_FINALIZED',
        'Ca đã chốt điểm danh, không thể hoàn tác về chưa điểm danh.'
      );
    }

    if (reg.status === status) {
      return reg;
    }

    const oldStatus = reg.status;
    const attendedAt = status === 'ATTENDED' ? nowIso : null;

    db.prepare(
      `UPDATE registrations
       SET status = ?,
           attended_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(status, attendedAt, nowIso, registrationId);

    const reasonText =
      status === 'ATTENDED'
        ? 'Điểm danh có mặt'
        : status === 'NO_SHOW'
        ? 'Đánh dấu vắng mặt'
        : 'Hoàn tác trạng thái điểm danh';

    db.prepare(
      `INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'BTC', ?, ?)`
    ).run(
      registrationId,
      sessionId,
      reg.user_id,
      oldStatus,
      status,
      actorId,
      reasonText,
      nowIso
    );

    return db.prepare('SELECT * FROM registrations WHERE id = ?').get(registrationId);
  });
}

export async function finalizeSessionAttendance(
  db,
  { sessionId, actorId, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();
    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    if (now.getTime() < new Date(session.start_at).getTime()) {
      throw new AppError(
        400,
        'SESSION_NOT_STARTED',
        'Chỉ có thể chốt điểm danh khi ca workshop đã bắt đầu.'
      );
    }

    const lingeringInvites = db
      .prepare(
        `SELECT id, user_id FROM registrations WHERE session_id = ? AND status = 'INVITED'`
      )
      .all(sessionId);

    for (const inv of lingeringInvites) {
      db.prepare(
        `UPDATE registrations SET status = 'EXPIRED', seat_no = NULL, invite_expires_at = NULL, updated_at = ? WHERE id = ?`
      ).run(nowIso, inv.id);
      db.prepare(
        `INSERT INTO registration_history (
          registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
        )
        VALUES (?, ?, ?, 'INVITED', 'EXPIRED', ?, 'BTC', 'Thu hồi lời mời chưa xác nhận khi chốt danh sách', ?)`
      ).run(inv.id, sessionId, inv.user_id, actorId, nowIso);
    }

    const unchecked = db
      .prepare(
        `SELECT id, user_id FROM registrations WHERE session_id = ? AND status = 'CONFIRMED'`
      )
      .all(sessionId);

    const markNoShowStmt = db.prepare(
      `UPDATE registrations SET status = 'NO_SHOW', updated_at = ? WHERE id = ?`
    );
    const historyStmt = db.prepare(`
      INSERT INTO registration_history (
        registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
      )
      VALUES (?, ?, ?, 'CONFIRMED', 'NO_SHOW', ?, 'BTC', 'Chốt danh sách vắng mặt', ?)
    `);

    for (const row of unchecked) {
      markNoShowStmt.run(nowIso, row.id);
      historyStmt.run(row.id, sessionId, row.user_id, actorId, nowIso);
    }

    db.prepare(
      `UPDATE sessions SET attendance_finalized = 1, updated_at = ? WHERE id = ?`
    ).run(nowIso, sessionId);

    return {
      markedNoShowCount: unchecked.length,
    };
  });
}

export async function getAllSessionsStatistics(db, { now = new Date() } = {}) {
  await sweepAllAutomations(db, now);

  const rows = db
    .prepare(
      `SELECT
         s.id as session_id,
         s.label as session_label,
         s.start_at,
         s.end_at,
         s.location,
         s.capacity,
         s.attendance_finalized,
         w.id as workshop_id,
         w.title as workshop_title,
         COUNT(r.id) as total_registrations,
         SUM(CASE WHEN r.status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmed_count,
         SUM(CASE WHEN r.status = 'INVITED' THEN 1 ELSE 0 END) as invited_count,
         SUM(CASE WHEN r.status = 'WAITLISTED' THEN 1 ELSE 0 END) as waitlisted_count,
         SUM(CASE WHEN r.status = 'ATTENDED' THEN 1 ELSE 0 END) as attended_count,
         SUM(CASE WHEN r.status = 'NO_SHOW' THEN 1 ELSE 0 END) as no_show_count,
         SUM(CASE WHEN r.status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_count,
         SUM(CASE WHEN r.status = 'EXPIRED' THEN 1 ELSE 0 END) as expired_count
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       LEFT JOIN registrations r ON r.session_id = s.id
       GROUP BY s.id
       ORDER BY s.start_at DESC, s.id DESC`
    )
    .all();

  return rows.map((row) => {
    const confirmed = Number(row.confirmed_count || 0);
    const attended = Number(row.attended_count || 0);
    const noShow = Number(row.no_show_count || 0);
    const cancelled = Number(row.cancelled_count || 0);
    const expired = Number(row.expired_count || 0);
    const waitlisted = Number(row.waitlisted_count || 0);
    const invited = Number(row.invited_count || 0);
    const totalRegistrations = Number(row.total_registrations || 0);

    const seatHolders = confirmed + attended + noShow;
    const cancelledOrExpired = cancelled + expired;
    const dropOff = cancelled + expired + noShow;
    const attendanceRate =
      seatHolders > 0 ? Number(((attended / seatHolders) * 100).toFixed(1)) : 0;

    return {
      session_id: row.session_id,
      session_label: row.session_label,
      workshop_id: row.workshop_id,
      workshop_title: row.workshop_title,
      start_at: row.start_at,
      end_at: row.end_at,
      location: row.location,
      capacity: row.capacity,
      attendance_finalized: row.attendance_finalized,
      total_registrations: totalRegistrations,
      seat_holders: seatHolders,
      confirmed,
      invited,
      waitlisted,
      attended,
      no_show: noShow,
      cancelled,
      expired,
      cancelled_or_expired: cancelledOrExpired,
      drop_off: dropOff,
      attendance_rate: attendanceRate,
    };
  });
}

export function listSessionTypes(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      includeInactive
        ? 'SELECT * FROM session_types ORDER BY id ASC'
        : 'SELECT * FROM session_types WHERE active = 1 ORDER BY id ASC'
    )
    .all();
}

export function createSessionType(db, { name }) {
  const clean =
    name !== undefined && name !== null ? String(name).trim().replace(/\s+/g, ' ') : '';
  if (!clean || clean.length < 2 || clean.length > 100 || !SPEAKER_LETTER_REGEX.test(clean)) {
    throw new AppError(
      400,
      'INVALID_SESSION_TYPE',
      'Tên ca phải từ 2–100 ký tự và chứa ít nhất một chữ cái.'
    );
  }
  try {
    const res = db
      .prepare('INSERT INTO session_types (name, active) VALUES (?, 1)')
      .run(clean);
    return db
      .prepare('SELECT * FROM session_types WHERE id = ?')
      .get(Number(res.lastInsertRowid));
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new AppError(409, 'DUPLICATE_SESSION_TYPE', 'Tên ca này đã tồn tại.');
    }
    throw err;
  }
}

export function updateSessionType(db, { id, name, active }) {
  const existing = db.prepare('SELECT * FROM session_types WHERE id = ?').get(id);
  if (!existing) {
    throw new AppError(404, 'SESSION_TYPE_NOT_FOUND', 'Không tìm thấy loại ca.');
  }
  const nextName =
    name !== undefined ? String(name).trim().replace(/\s+/g, ' ') : existing.name;
  if (
    !nextName ||
    nextName.length < 2 ||
    nextName.length > 100 ||
    !SPEAKER_LETTER_REGEX.test(nextName)
  ) {
    throw new AppError(
      400,
      'INVALID_SESSION_TYPE',
      'Tên ca phải từ 2–100 ký tự và chứa ít nhất một chữ cái.'
    );
  }
  const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  try {
    db.prepare('UPDATE session_types SET name = ?, active = ? WHERE id = ?').run(
      nextName,
      nextActive,
      id
    );
    return db.prepare('SELECT * FROM session_types WHERE id = ?').get(id);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new AppError(409, 'DUPLICATE_SESSION_TYPE', 'Tên ca này đã tồn tại.');
    }
    throw err;
  }
}

export function listLocations(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      includeInactive
        ? 'SELECT * FROM locations ORDER BY id ASC'
        : 'SELECT * FROM locations WHERE active = 1 ORDER BY id ASC'
    )
    .all();
}

export function createLocation(db, { name, capacity_hint = null }) {
  const clean =
    name !== undefined && name !== null ? String(name).trim().replace(/\s+/g, ' ') : '';
  if (!clean || clean.length < 2 || clean.length > 120 || !SPEAKER_LETTER_REGEX.test(clean)) {
    throw new AppError(
      400,
      'INVALID_LOCATION',
      'Tên địa điểm phải từ 2–120 ký tự và chứa ít nhất một chữ cái.'
    );
  }
  const hint =
    capacity_hint !== null && capacity_hint !== undefined && capacity_hint !== ''
      ? Number(capacity_hint)
      : null;
  if (hint !== null && (!Number.isInteger(hint) || hint < MIN_CAPACITY || hint > MAX_CAPACITY)) {
    throw new AppError(
      400,
      'INVALID_CAPACITY',
      `Sức chứa gợi ý phải từ ${MIN_CAPACITY} đến ${MAX_CAPACITY} chỗ.`
    );
  }
  try {
    const res = db
      .prepare('INSERT INTO locations (name, capacity_hint, active) VALUES (?, ?, 1)')
      .run(clean, hint);
    return db
      .prepare('SELECT * FROM locations WHERE id = ?')
      .get(Number(res.lastInsertRowid));
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new AppError(409, 'DUPLICATE_LOCATION', 'Địa điểm này đã tồn tại.');
    }
    throw err;
  }
}

export function updateLocation(db, { id, name, capacity_hint, active }) {
  const existing = db.prepare('SELECT * FROM locations WHERE id = ?').get(id);
  if (!existing) {
    throw new AppError(404, 'LOCATION_NOT_FOUND', 'Không tìm thấy địa điểm.');
  }
  const nextName =
    name !== undefined ? String(name).trim().replace(/\s+/g, ' ') : existing.name;
  if (
    !nextName ||
    nextName.length < 2 ||
    nextName.length > 120 ||
    !SPEAKER_LETTER_REGEX.test(nextName)
  ) {
    throw new AppError(
      400,
      'INVALID_LOCATION',
      'Tên địa điểm phải từ 2–120 ký tự và chứa ít nhất một chữ cái.'
    );
  }
  const nextHint =
    capacity_hint !== undefined
      ? capacity_hint === null || capacity_hint === ''
        ? null
        : Number(capacity_hint)
      : existing.capacity_hint;
  if (
    nextHint !== null &&
    (!Number.isInteger(nextHint) || nextHint < MIN_CAPACITY || nextHint > MAX_CAPACITY)
  ) {
    throw new AppError(
      400,
      'INVALID_CAPACITY',
      `Sức chứa gợi ý phải từ ${MIN_CAPACITY} đến ${MAX_CAPACITY} chỗ.`
    );
  }
  const nextActive = active !== undefined ? (active ? 1 : 0) : existing.active;
  try {
    db.prepare(
      'UPDATE locations SET name = ?, capacity_hint = ?, active = ? WHERE id = ?'
    ).run(nextName, nextHint, nextActive, id);
    return db.prepare('SELECT * FROM locations WHERE id = ?').get(id);
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      throw new AppError(409, 'DUPLICATE_LOCATION', 'Địa điểm này đã tồn tại.');
    }
    throw err;
  }
}

export function suggestStudentsForInvite(db, { query = '', sessionId = null } = {}) {
  const cleanQ = String(query || '').trim().toLowerCase();
  const like = `%${cleanQ}%`;

  const students = cleanQ
    ? db
        .prepare(
          `SELECT id, full_name, email, student_code
           FROM users
           WHERE role = 'SV'
             AND (
               LOWER(email) LIKE ?
               OR LOWER(full_name) LIKE ?
               OR LOWER(COALESCE(student_code, '')) LIKE ?
             )
           ORDER BY
             CASE WHEN LOWER(email) LIKE ? THEN 0 ELSE 1 END ASC,
             full_name ASC
           LIMIT 8`
        )
        .all(like, like, like, `${cleanQ}%`)
    : db
        .prepare(
          `SELECT id, full_name, email, student_code
           FROM users
           WHERE role = 'SV'
           ORDER BY id ASC
           LIMIT 8`
        )
        .all();

  if (!sessionId) {
    return students.map((s) => ({ ...s, session_status: null }));
  }

  const regRows = db
    .prepare(
      `SELECT user_id, status
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'WAITLISTED', 'ATTENDED', 'NO_SHOW')`
    )
    .all(sessionId);
  const regMap = new Map(regRows.map((r) => [r.user_id, r.status]));

  const emailRows = db
    .prepare(
      `SELECT LOWER(email) as email, status
       FROM email_invitations
       WHERE session_id = ?
         AND status IN ('SENT', 'ACCEPTED')`
    )
    .all(sessionId);
  const emailMap = new Map(emailRows.map((e) => [e.email, e.status]));

  return students.map((s) => ({
    ...s,
    session_status: regMap.get(s.id) || emailMap.get(s.email.toLowerCase()) || null,
  }));
}

export async function inviteByEmail(
  db,
  { sessionId, email, seatNo = null, actorId, now = new Date() }
) {
  const cleanEmail = email !== undefined && email !== null ? String(email).trim().toLowerCase() : '';
  if (
    !cleanEmail ||
    cleanEmail.length > 254 ||
    cleanEmail.includes('..') ||
    !EMAIL_REGEX.test(cleanEmail)
  ) {
    throw new AppError(400, 'INVALID_EMAIL', 'Địa chỉ email không đúng định dạng.');
  }

  let requestedSeatNo = null;
  if (seatNo !== undefined && seatNo !== null && String(seatNo).trim() !== '') {
    const parsedSeat = Number(seatNo);
    if (!Number.isInteger(parsedSeat) || parsedSeat < 1) {
      throw new AppError(400, 'INVALID_SEAT_NO', 'Số ghế mời không hợp lệ.');
    }
    requestedSeatNo = parsedSeat;
  }

  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const session = db
      .prepare(
        `SELECT s.*, w.title as workshop_title, w.status as workshop_status
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }
    if (session.workshop_status !== 'PUBLISHED') {
      throw new AppError(
        409,
        'WORKSHOP_NOT_PUBLISHED',
        'Chỉ có thể gửi lời mời cho workshop đã công khai.'
      );
    }
    if (nowMs >= new Date(session.end_at).getTime()) {
      throw new AppError(409, 'SESSION_ENDED', 'Ca workshop đã kết thúc.');
    }

    if (requestedSeatNo !== null && requestedSeatNo > session.capacity) {
      throw new AppError(
        400,
        'INVALID_SEAT_NO',
        `Số ghế mời phải nằm trong khoảng 1 đến ${session.capacity}.`
      );
    }

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    const existingEmailInvite = db
      .prepare('SELECT * FROM email_invitations WHERE session_id = ? AND LOWER(email) = ?')
      .get(sessionId, cleanEmail);

    const targetUser = db
      .prepare('SELECT id, full_name, email, role, student_code FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail);

    if (targetUser && targetUser.role !== 'SV') {
      throw new AppError(
        400,
        'NOT_STUDENT_EMAIL',
        'Chỉ có thể gửi lời mời tham dự đến email sinh viên.'
      );
    }

    if (existingEmailInvite) {
      const linkedReg = existingEmailInvite.registration_id
        ? db.prepare('SELECT * FROM registrations WHERE id = ?').get(existingEmailInvite.registration_id)
        : null;
      const isPendingInvite =
        existingEmailInvite.status === 'SENT' && (!linkedReg || linkedReg.status === 'INVITED');
      const isActiveAccepted =
        existingEmailInvite.status === 'ACCEPTED' &&
        linkedReg &&
        ['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(linkedReg.status);
      if (isPendingInvite || isActiveAccepted) {
        throw new AppError(
          409,
          'ALREADY_INVITED',
          `Email ${cleanEmail} đã được gửi lời mời cho ca này rồi.`
        );
      }
    }

    const guestSet = getGuestSeatSetInTx(db, sessionId);
    const usedSeatRows = db
      .prepare(
        `SELECT seat_no
         FROM registrations
         WHERE session_id = ?
           AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
      )
      .all(sessionId);
    const usedSeats = new Set(usedSeatRows.map((r) => r.seat_no).filter(Boolean));

    const pendingUnlinkedInvites = db
      .prepare(
        `SELECT id, preferred_seat_no
         FROM email_invitations
         WHERE session_id = ?
           AND status = 'SENT'
           AND registration_id IS NULL
           AND id != ?`
      )
      .all(sessionId, existingEmailInvite?.id || 0);
    const reservedPreferredSeats = new Set(
      pendingUnlinkedInvites.map((r) => r.preferred_seat_no).filter(Boolean)
    );

    const availableSlots =
      session.capacity - guestSet.size - usedSeatRows.length - pendingUnlinkedInvites.length;
    if (availableSlots <= 0) {
      throw new AppError(
        409,
        'OVER_CAPACITY',
        'Ca đã đủ chỗ, không thể gửi thêm lời mời giữ chỗ.'
      );
    }

    if (requestedSeatNo !== null) {
      if (guestSet.has(requestedSeatNo)) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế này đã được giữ cho khách mời.');
      }
      if (usedSeats.has(requestedSeatNo)) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế này đã có sinh viên giữ hoặc xác nhận.');
      }
      if (reservedPreferredSeats.has(requestedSeatNo)) {
        throw new AppError(
          409,
          'SEAT_TAKEN',
          'Ghế này đang được giữ cho một lời mời qua email khác.'
        );
      }
    }

    const pickFreeSeat = () => {
      if (requestedSeatNo !== null) return requestedSeatNo;
      for (let s = 1; s <= session.capacity; s += 1) {
        if (!guestSet.has(s) && !usedSeats.has(s) && !reservedPreferredSeats.has(s)) {
          return s;
        }
      }
      return null;
    };

    const windowMs = (session.invite_window_minutes || 1440) * 60 * 1000;
    const startMs = new Date(session.start_at).getTime();
    const endMs = new Date(session.end_at).getTime();
    const cutoffMs = startMs > nowMs ? startMs : endMs;
    const deadlineIso = new Date(Math.min(nowMs + windowMs, cutoffMs)).toISOString();

    let registrationId = null;
    let assignedSeatNo = pickFreeSeat();

    if (targetUser) {
      const existingReg = db
        .prepare(
          `SELECT * FROM registrations
           WHERE user_id = ?
             AND session_id = ?
             AND status IN ('WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW')`
        )
        .get(targetUser.id, sessionId);

      if (existingReg && existingReg.status !== 'WAITLISTED') {
        throw new AppError(
          409,
          'ALREADY_REGISTERED',
          `${targetUser.full_name} (${cleanEmail}) đã có chỗ hoặc đang được mời trong ca này.`
        );
      }

      checkScheduleConflictInTx(db, { userId: targetUser.id, session });

      if (!assignedSeatNo) {
        assignedSeatNo = getNextAvailableSeatNoInTx(
          db,
          sessionId,
          session.capacity,
          requestedSeatNo,
          guestSet
        );
      }

      if (existingReg && existingReg.status === 'WAITLISTED') {
        registrationId = existingReg.id;
        db.prepare(
          `UPDATE registrations
           SET status = 'INVITED',
               waitlist_no = NULL,
               seat_no = ?,
               invited_at = ?,
               invite_expires_at = ?,
               updated_at = ?
           WHERE id = ?`
        ).run(assignedSeatNo, nowIso, deadlineIso, nowIso, registrationId);

        db.prepare(
          `INSERT INTO registration_history (
            registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
          )
          VALUES (?, ?, ?, 'WAITLISTED', 'INVITED', ?, 'BTC', 'Ban tổ chức gửi lời mời qua email', ?)`
        ).run(registrationId, sessionId, targetUser.id, actorId, nowIso);

        resequenceWaitlistInTx(db, sessionId, nowIso);
      } else {
        const regRes = db
          .prepare(
            `INSERT INTO registrations (
              user_id, session_id, status, waitlist_no, seat_no, invite_expires_at,
              invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
            )
            VALUES (?, ?, 'INVITED', NULL, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
          )
          .run(targetUser.id, sessionId, assignedSeatNo, deadlineIso, nowIso, nowIso, nowIso);
        registrationId = Number(regRes.lastInsertRowid);

        db.prepare(
          `INSERT INTO registration_history (
            registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
          )
          VALUES (?, ?, ?, NULL, 'INVITED', ?, 'BTC', 'Ban tổ chức gửi lời mời qua email', ?)`
        ).run(registrationId, sessionId, targetUser.id, actorId, nowIso);
      }

      const cols = session.seat_cols || getDefaultGridCols(session.capacity);
      const seatLabel = assignedSeatNo ? formatSeatCode(assignedSeatNo, cols) : null;
      db.prepare(
        `INSERT INTO notifications (
          user_id, session_id, registration_id, type, title, message, is_read, created_at
        )
        VALUES (?, ?, ?, 'WAITLIST_INVITED', ?, ?, 0, ?)`
      ).run(
        targetUser.id,
        sessionId,
        registrationId,
        'Lời mời tham dự workshop qua email',
        `Ban tổ chức mời bạn tham dự "${session.label}" (${session.workshop_title})${seatLabel ? ` tại ghế ${seatLabel}` : ''}. Vui lòng xác nhận trước ${formatViDateTime(deadlineIso)}.`,
        nowIso
      );
    }

    let invitationId;
    if (existingEmailInvite) {
      db.prepare(
        `UPDATE email_invitations
         SET user_id = ?, registration_id = ?, preferred_seat_no = ?, status = 'SENT', invited_by = ?, created_at = ?
         WHERE id = ?`
      ).run(
        targetUser?.id || null,
        registrationId,
        assignedSeatNo,
        actorId,
        nowIso,
        existingEmailInvite.id
      );
      invitationId = existingEmailInvite.id;
    } else {
      const invRes = db
        .prepare(
          `INSERT INTO email_invitations (
            session_id, email, user_id, registration_id, preferred_seat_no, status, invited_by, created_at
          )
          VALUES (?, ?, ?, ?, ?, 'SENT', ?, ?)`
        )
        .run(
          sessionId,
          cleanEmail,
          targetUser?.id || null,
          registrationId,
          assignedSeatNo,
          actorId,
          nowIso
        );
      invitationId = Number(invRes.lastInsertRowid);
    }

    const invitation = db
      .prepare(
        `SELECT ei.*, u.full_name, u.student_code, r.status as registration_status, r.seat_no as registration_seat_no
         FROM email_invitations ei
         LEFT JOIN users u ON u.id = ei.user_id
         LEFT JOIN registrations r ON r.id = ei.registration_id
         WHERE ei.id = ?`
      )
      .get(invitationId);

    return {
      invitation,
      account_found: Boolean(targetUser),
      seat_no: assignedSeatNo,
    };
  });
}

export async function revokeEmailInvitation(
  db,
  { sessionId, inviteId, actorId, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();
    const inv = db
      .prepare('SELECT * FROM email_invitations WHERE id = ? AND session_id = ?')
      .get(inviteId, sessionId);

    if (!inv) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Không tìm thấy lời mời cần thu hồi.');
    }

    if (inv.registration_id) {
      const reg = db
        .prepare('SELECT * FROM registrations WHERE id = ?')
        .get(inv.registration_id);
      if (reg) {
        if (['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(reg.status)) {
          throw new AppError(
            409,
            'INVITE_ALREADY_ACCEPTED',
            'Sinh viên đã xác nhận chỗ, không thể thu hồi lời mời.'
          );
        }
        if (reg.status === 'INVITED') {
          db.prepare(
            `UPDATE registrations
             SET status = 'CANCELLED',
                 seat_no = NULL,
                 invite_expires_at = NULL,
                 cancelled_at = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(nowIso, nowIso, reg.id);

          db.prepare(
            `INSERT INTO registration_history (
              registration_id, session_id, user_id, old_status, new_status, actor_id, actor_type, reason, created_at
            )
            VALUES (?, ?, ?, 'INVITED', 'CANCELLED', ?, 'BTC', 'Ban tổ chức thu hồi lời mời qua email', ?)`
          ).run(reg.id, sessionId, reg.user_id, actorId, nowIso);

          promoteWaitlistInTx(db, sessionId, now);
        }
      }
    }

    db.prepare(
      `UPDATE email_invitations
       SET status = 'CANCELLED'
       WHERE id = ?`
    ).run(inviteId);

    const updated = db
      .prepare(
        `SELECT ei.*, u.full_name, u.student_code, r.status as registration_status, r.seat_no as registration_seat_no
         FROM email_invitations ei
         LEFT JOIN users u ON u.id = ei.user_id
         LEFT JOIN registrations r ON r.id = ei.registration_id
         WHERE ei.id = ?`
      )
      .get(inviteId);

    return { invitation: updated };
  });
}

export async function linkPendingEmailInvitationsForUser(
  db,
  { userId, email, now = new Date() }
) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;

  const pending = db
    .prepare(
      `SELECT ei.*, s.start_at, s.end_at, s.capacity, s.invite_window_minutes, s.label, w.title as workshop_title, w.status as workshop_status
       FROM email_invitations ei
       JOIN sessions s ON s.id = ei.session_id
       JOIN workshops w ON w.id = s.workshop_id
       WHERE LOWER(ei.email) = ?
         AND ei.user_id IS NULL
         AND ei.status = 'SENT'`
    )
    .all(cleanEmail);

  let linked = 0;
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  for (const item of pending) {
    if (item.workshop_status !== 'PUBLISHED' || nowMs >= new Date(item.end_at).getTime()) {
      continue;
    }
    await withSessionTransaction(db, item.session_id, () => {
      const guestSet = getGuestSeatSetInTx(db, item.session_id);
      const occupiedCount = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM registrations
           WHERE session_id = ? AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
        )
        .get(item.session_id).cnt;
      if (item.capacity - guestSet.size - occupiedCount <= 0) return;

      const seatNo = getNextAvailableSeatNoInTx(
        db,
        item.session_id,
        item.capacity,
        item.preferred_seat_no || null,
        guestSet
      );
      if (!seatNo) return;

      const windowMs = (item.invite_window_minutes || 1440) * 60 * 1000;
      const startMs = new Date(item.start_at).getTime();
      const endMs = new Date(item.end_at).getTime();
      const cutoffMs = startMs > nowMs ? startMs : endMs;
      const deadlineIso = new Date(Math.min(nowMs + windowMs, cutoffMs)).toISOString();

      const regRes = db
        .prepare(
          `INSERT INTO registrations (
            user_id, session_id, status, waitlist_no, seat_no, invite_expires_at,
            invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
          )
          VALUES (?, ?, 'INVITED', NULL, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
        )
        .run(userId, item.session_id, seatNo, deadlineIso, nowIso, nowIso, nowIso);
      const regId = Number(regRes.lastInsertRowid);

      db.prepare(
        `UPDATE email_invitations SET user_id = ?, registration_id = ? WHERE id = ?`
      ).run(userId, regId, item.id);

      db.prepare(
        `INSERT INTO notifications (
          user_id, session_id, registration_id, type, title, message, is_read, created_at
        )
        VALUES (?, ?, ?, 'WAITLIST_INVITED', ?, ?, 0, ?)`
      ).run(
        userId,
        item.session_id,
        regId,
        'Lời mời tham dự workshop qua email',
        `Ban tổ chức mời bạn tham dự "${item.label}" (${item.workshop_title}). Vui lòng xác nhận trước ${formatViDateTime(deadlineIso)}.`,
        nowIso
      );
      linked += 1;
    });
  }

  return linked;
}
