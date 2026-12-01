import { runImmediateTransaction, withSessionTransaction } from '../lock.js';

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

function parseValidTimestamp(value, label) {
  if (!value || typeof value !== 'string') {
    throw new AppError(400, 'INVALID_DATE', `Trường "${label}" không hợp lệ.`);
  }
  const ms = new Date(value).getTime();
  if (Number.isNaN(ms)) {
    throw new AppError(400, 'INVALID_DATE', `Định dạng thời gian của "${label}" không hợp lệ.`);
  }
  return ms;
}

export function validateSessionFields({
  label,
  location,
  capacity,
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
    throw new AppError(400, 'INVALID_LOCATION', 'Địa điểm tổ chức không được để trống.');
  }

  const capNum = Number(capacity);
  if (!Number.isInteger(capNum) || capNum <= 0) {
    throw new AppError(
      400,
      'INVALID_CAPACITY',
      'Sức chứa của ca phải là số nguyên lớn hơn 0.'
    );
  }

  const inviteWin = Number(invite_window_minutes);
  if (!Number.isInteger(inviteWin) || inviteWin <= 0) {
    throw new AppError(
      400,
      'INVALID_INVITE_WINDOW',
      'Thời hạn xác nhận lời mời phải là số nguyên phút lớn hơn 0.'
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
    invite_window_minutes: inviteWin,
    start_at: new Date(startMs).toISOString(),
    end_at: new Date(endMs).toISOString(),
    reg_open_at: new Date(openMs).toISOString(),
    reg_close_at: new Date(closeMs).toISOString(),
  };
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

function getNextAvailableSeatNoInTx(db, sessionId, capacity, preferredSeatNo = null) {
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

  const pref = Number(preferredSeatNo);
  if (
    Number.isInteger(pref) &&
    pref >= 1 &&
    pref <= capacity &&
    !used.has(pref)
  ) {
    return pref;
  }

  for (let s = 1; s <= capacity; s += 1) {
    if (!used.has(s)) {
      return s;
    }
  }
  return null;
}

function compactSeatsAfterCapacityChangeInTx(db, sessionId, newCapacity, nowIso) {
  const holders = db
    .prepare(
      `SELECT id, seat_no
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')
       ORDER BY created_at ASC, id ASC`
    )
    .all(sessionId);

  const usedValid = new Set();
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
      `SELECT s.*, w.title as workshop_title
       FROM sessions s
       JOIN workshops w ON w.id = s.workshop_id
       WHERE s.id = ?`
    )
    .get(sessionId);

  if (!session) return [];

  const deadlineIso = computeInviteDeadline(session, nowDate);
  if (!deadlineIso) {
    resequenceWaitlistInTx(db, sessionId, nowIso);
    return [];
  }

  const occupiedCount = db
    .prepare(
      `SELECT COUNT(*) as cnt
       FROM registrations
       WHERE session_id = ?
         AND status IN ('CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW')`
    )
    .get(sessionId).cnt;

  const availableSlots = session.capacity - occupiedCount;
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
    const seatNo = getNextAvailableSeatNoInTx(db, sessionId, session.capacity);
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
      `Ca "${session.label}" (${session.workshop_title}) vừa có chỗ trống dành cho bạn. Vui lòng xác nhận trước ${formatViDateTime(deadlineIso)}.`,
      nowIso
    );
    promoted.push({ id: cand.id, user_id: cand.user_id, seat_no: seatNo, invite_expires_at: deadlineIso });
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

  for (const row of expiredRows) {
    markExpiredStmt.run(nowIso, row.id);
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

export function enrichSessionMetrics(session, nowDate = new Date()) {
  const nowMs = nowDate.getTime();
  const openMs = new Date(session.reg_open_at).getTime();
  const closeMs = new Date(session.reg_close_at).getTime();
  const startMs = new Date(session.start_at).getTime();
  const endMs = new Date(session.end_at).getTime();

  const confirmedCount = Number(session.confirmed_count || 0);
  const invitedCount = Number(session.invited_count || 0);
  const attendedCount = Number(session.attended_count || 0);
  const noShowCount = Number(session.no_show_count || 0);
  const waitlistedCount = Number(session.waitlisted_count || 0);
  const cancelledCount = Number(session.cancelled_count || 0);
  const expiredCount = Number(session.expired_count || 0);

  const seatsHeld = confirmedCount + invitedCount + attendedCount + noShowCount;
  const remainingSeats = Math.max(0, session.capacity - seatsHeld);

  let phase = 'OPEN';
  let phaseLabel = 'Đang mở đăng ký';
  if (nowMs >= endMs) {
    phase = 'ENDED';
    phaseLabel = 'Đã kết thúc';
  } else if (nowMs >= startMs) {
    phase = 'ONGOING';
    phaseLabel = 'Đang diễn ra';
  } else if (nowMs < openMs) {
    phase = 'UPCOMING';
    phaseLabel = 'Sắp mở đăng ký';
  } else if (nowMs >= closeMs) {
    phase = 'CLOSED';
    phaseLabel = 'Đã đóng đăng ký';
  }

  return {
    ...session,
    confirmed_count: confirmedCount,
    invited_count: invitedCount,
    attended_count: attendedCount,
    no_show_count: noShowCount,
    waitlisted_count: waitlistedCount,
    cancelled_count: cancelledCount,
    expired_count: expiredCount,
    seats_held: seatsHeld,
    remaining_seats: remainingSeats,
    phase,
    phase_label: phaseLabel,
    is_registration_open: phase === 'OPEN',
  };
}

export async function listWorkshopsWithSessions(db, { userId = null, now = new Date() } = {}) {
  await sweepAllAutomations(db, now);

  const workshops = db
    .prepare(
      `SELECT w.*, u.full_name as creator_name
       FROM workshops w
       JOIN users u ON u.id = w.created_by
       ORDER BY w.created_at DESC, w.id DESC`
    )
    .all();

  const sessions = db
    .prepare(
      `SELECT
         s.*,
         SUM(CASE WHEN r.status = 'CONFIRMED' THEN 1 ELSE 0 END) as confirmed_count,
         SUM(CASE WHEN r.status = 'INVITED' THEN 1 ELSE 0 END) as invited_count,
         SUM(CASE WHEN r.status = 'ATTENDED' THEN 1 ELSE 0 END) as attended_count,
         SUM(CASE WHEN r.status = 'NO_SHOW' THEN 1 ELSE 0 END) as no_show_count,
         SUM(CASE WHEN r.status = 'WAITLISTED' THEN 1 ELSE 0 END) as waitlisted_count,
         SUM(CASE WHEN r.status = 'CANCELLED' THEN 1 ELSE 0 END) as cancelled_count,
         SUM(CASE WHEN r.status = 'EXPIRED' THEN 1 ELSE 0 END) as expired_count
       FROM sessions s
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
      const isActive = ['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(
        reg.status
      );
      if (!existing || isActive) {
        if (
          !existing ||
          !['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(existing.status)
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

  const sessionsByWorkshop = new Map();
  for (const rawSession of sessions) {
    const enriched = enrichSessionMetrics(rawSession, now);
    enriched.my_registration = userRegBySession.get(rawSession.id) || null;
    enriched.occupied_seats = occupiedBySession.get(rawSession.id) || [];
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

export function createWorkshop(db, { actorId, title, description, speaker, sessions = [], now = new Date() }) {
  if (!title || !String(title).trim()) {
    throw new AppError(400, 'INVALID_TITLE', 'Tên workshop không được để trống.');
  }
  if (!description || !String(description).trim()) {
    throw new AppError(400, 'INVALID_DESCRIPTION', 'Nội dung workshop không được để trống.');
  }
  if (!speaker || !String(speaker).trim()) {
    throw new AppError(400, 'INVALID_SPEAKER', 'Người trình bày không được để trống.');
  }

  const validatedSessions = Array.isArray(sessions)
    ? sessions.map((s) => validateSessionFields(s))
    : [];

  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    const wsRes = db
      .prepare(
        `INSERT INTO workshops (title, description, speaker, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(title).trim(),
        String(description).trim(),
        String(speaker).trim(),
        actorId,
        nowIso,
        nowIso
      );

    const workshopId = Number(wsRes.lastInsertRowid);

    const insertSession = db.prepare(`
      INSERT INTO sessions (
        workshop_id, label, start_at, end_at, reg_open_at, reg_close_at,
        location, capacity, invite_window_minutes, attendance_finalized, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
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
        vs.invite_window_minutes,
        nowIso,
        nowIso
      );
      createdSessions.push({ id: Number(sRes.lastInsertRowid), ...vs });
    }

    return {
      id: workshopId,
      title: String(title).trim(),
      description: String(description).trim(),
      speaker: String(speaker).trim(),
      sessions: createdSessions,
    };
  });
}

export function updateWorkshop(db, { workshopId, title, description, speaker, now = new Date() }) {
  const existing = db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  if (!existing) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const nextTitle = title !== undefined ? String(title).trim() : existing.title;
  const nextDescription =
    description !== undefined ? String(description).trim() : existing.description;
  const nextSpeaker = speaker !== undefined ? String(speaker).trim() : existing.speaker;

  if (!nextTitle) {
    throw new AppError(400, 'INVALID_TITLE', 'Tên workshop không được để trống.');
  }
  if (!nextDescription) {
    throw new AppError(400, 'INVALID_DESCRIPTION', 'Nội dung workshop không được để trống.');
  }
  if (!nextSpeaker) {
    throw new AppError(400, 'INVALID_SPEAKER', 'Người trình bày không được để trống.');
  }

  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    db.prepare(
      `UPDATE workshops
       SET title = ?, description = ?, speaker = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextTitle, nextDescription, nextSpeaker, nowIso, workshopId);

    return db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  });
}

export function deleteWorkshop(db, { workshopId }) {
  const existing = db.prepare('SELECT * FROM workshops WHERE id = ?').get(workshopId);
  if (!existing) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  return runImmediateTransaction(db, () => {
    db.prepare('DELETE FROM workshops WHERE id = ?').run(workshopId);
    return { deleted: true, id: workshopId };
  });
}

export async function deleteSession(db, { sessionId }) {
  const existing = db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId);
  if (!existing) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  return withSessionTransaction(db, sessionId, () => {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return { deleted: true, id: sessionId };
  });
}

export function createSession(db, { workshopId, payload, now = new Date() }) {
  const workshop = db.prepare('SELECT id FROM workshops WHERE id = ?').get(workshopId);
  if (!workshop) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const vs = validateSessionFields(payload);
  const nowIso = now.toISOString();

  return runImmediateTransaction(db, () => {
    const res = db
      .prepare(
        `INSERT INTO sessions (
          workshop_id, label, start_at, end_at, reg_open_at, reg_close_at,
          location, capacity, invite_window_minutes, attendance_finalized, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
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
        vs.invite_window_minutes,
        nowIso,
        nowIso
      );

    const sessionId = Number(res.lastInsertRowid);
    const created = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    return enrichSessionMetrics(created, now);
  });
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
        `SELECT s.*, w.title as workshop_title
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    const openMs = new Date(session.reg_open_at).getTime();
    const closeMs = new Date(session.reg_close_at).getTime();
    const startMs = new Date(session.start_at).getTime();

    if (nowMs < openMs) {
      throw new AppError(400, 'REGISTRATION_NOT_OPEN', 'Ca này chưa mở đăng ký.');
    }
    if (nowMs >= closeMs || nowMs >= startMs) {
      throw new AppError(400, 'REGISTRATION_CLOSED', 'Ca này đã đóng đăng ký.');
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

    const availableSeats = session.capacity - seatsHeld;

    if (availableSeats > 0 && waitlistedCount === 0) {
      const assignedSeatNo = getNextAvailableSeatNoInTx(
        db,
        sessionId,
        session.capacity,
        preferredSeatNo
      );
      const res = db
        .prepare(
          `INSERT INTO registrations (
            user_id, session_id, status, waitlist_no, seat_no, invite_expires_at,
            invited_at, confirmed_at, attended_at, cancelled_at, created_at, updated_at
          )
          VALUES (?, ?, 'CONFIRMED', NULL, ?, NULL, NULL, ?, NULL, NULL, ?, ?)`
        )
        .run(userId, sessionId, assignedSeatNo, nowIso, nowIso, nowIso);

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

export async function confirmInvite(db, { registrationId, userId, now = new Date() }) {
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

    db.prepare(
      `UPDATE registrations
       SET status = 'CONFIRMED',
           invite_expires_at = NULL,
           confirmed_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nowIso, nowIso, registrationId);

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

  return db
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
         w.id as workshop_id,
         w.title as workshop_title,
         w.speaker as workshop_speaker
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
}

export async function updateSession(db, { sessionId, actorId, patch, now = new Date() }) {
  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();

    const current = db
      .prepare(
        `SELECT s.*, w.title as workshop_title
         FROM sessions s
         JOIN workshops w ON w.id = s.workshop_id
         WHERE s.id = ?`
      )
      .get(sessionId);

    if (!current) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    sweepSessionExpiredInvitesInTx(db, sessionId, now);

    const mergedInput = {
      label: patch.label !== undefined ? patch.label : current.label,
      location: patch.location !== undefined ? patch.location : current.location,
      capacity: patch.capacity !== undefined ? patch.capacity : current.capacity,
      start_at: patch.start_at !== undefined ? patch.start_at : current.start_at,
      end_at: patch.end_at !== undefined ? patch.end_at : current.end_at,
      reg_open_at: patch.reg_open_at !== undefined ? patch.reg_open_at : current.reg_open_at,
      reg_close_at: patch.reg_close_at !== undefined ? patch.reg_close_at : current.reg_close_at,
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

    const confirmedSeats = Number(counts.confirmed_seats || 0);
    const invitedSeats = Number(counts.invited_seats || 0);
    const occupiedSeats = confirmedSeats + invitedSeats;

    if (validated.capacity < occupiedSeats) {
      throw new AppError(
        400,
        'CAPACITY_BELOW_OCCUPIED',
        `Không thể giảm sức chứa xuống ${validated.capacity} khi đang có ${occupiedSeats} chỗ đã xác nhận hoặc đang giữ lời mời.`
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

  return {
    session: enrichedSession,
    rosters: {
      confirmed: confirmedGroup,
      invited: invitedGroup,
      waitlisted: waitlistedGroup,
      inactive: inactiveGroup,
    },
    reconciliation: {
      capacity: enrichedSession.capacity,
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
    throw new AppError(400, 'INVALID_ATTENDANCE_STATUS', 'Trạng thái điểm danh không hợp lệ.');
  }

  return withSessionTransaction(db, sessionId, () => {
    const nowIso = now.toISOString();

    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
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
    ).run(registrationId, sessionId, reg.user_id, oldStatus, status, actorId, reasonText, nowIso);

    return db.prepare('SELECT * FROM registrations WHERE id = ?').get(registrationId);
  });
}

export async function finalizeSessionAttendance(db, { sessionId, actorId, now = new Date() }) {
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
      cancelled_or_expired: cancelled + expired,
      drop_off: dropOff,
      attendance_rate: attendanceRate,
    };
  });
}
