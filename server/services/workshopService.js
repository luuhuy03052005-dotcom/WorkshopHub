import {
  getDefaultGridCols,
  getNextSeq,
  stripMongoId,
  stripMongoIds,
} from '../db.js';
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

const ACTIVE_OCCUPIED_STATUSES = ['CONFIRMED', 'INVITED', 'ATTENDED', 'NO_SHOW'];
const ACTIVE_REG_STATUSES = ['CONFIRMED', 'INVITED', 'WAITLISTED', 'ATTENDED', 'NO_SHOW'];

export class AppError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function txOpts(txSession) {
  return txSession ? { session: txSession } : {};
}

function isDuplicateKeyError(err, indexHint = null) {
  if (err?.code !== 11000) return false;
  if (!indexHint) return true;
  const msg = String(err?.message || '');
  const keyFields = Object.keys(err?.keyPattern || {});
  return msg.includes(indexHint) || keyFields.includes(indexHint);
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

async function insertDoc(db, collName, payload, txSession = null) {
  const id = await getNextSeq(db, collName, txSession);
  const doc = { id, ...payload };
  await db.collection(collName).insertOne(doc, txOpts(txSession));
  return stripMongoId(doc);
}

async function insertHistoryInTx(
  db,
  txSession,
  {
    registration_id,
    session_id,
    user_id,
    old_status,
    new_status,
    actor_id = null,
    actor_type,
    reason,
    created_at,
  }
) {
  return insertDoc(
    db,
    'registration_history',
    {
      registration_id,
      session_id,
      user_id,
      old_status,
      new_status,
      actor_id,
      actor_type,
      reason,
      created_at,
    },
    txSession
  );
}

async function insertNotificationInTx(
  db,
  txSession,
  { user_id, session_id, registration_id = null, type, title, message, is_read = 0, created_at }
) {
  return insertDoc(
    db,
    'notifications',
    {
      user_id,
      session_id,
      registration_id,
      type,
      title,
      message,
      is_read,
      created_at,
    },
    txSession
  );
}

async function notifyOrganizersInTx(
  db,
  txSession,
  { sessionId, registrationId = null, type, title, message, nowIso }
) {
  const btcUsers = await db
    .collection('users')
    .find({ role: 'BTC' }, { projection: { id: 1 }, ...txOpts(txSession) })
    .toArray();
  for (const btc of btcUsers) {
    await insertNotificationInTx(db, txSession, {
      user_id: btc.id,
      session_id: sessionId,
      registration_id: registrationId,
      type,
      title,
      message,
      is_read: 0,
      created_at: nowIso,
    });
  }
}

async function getSessionWithWorkshopInTx(db, sessionId, txSession = null) {
  const session = await db
    .collection('sessions')
    .findOne({ id: Number(sessionId) }, txOpts(txSession));
  if (!session) return null;
  const workshop = await db
    .collection('workshops')
    .findOne({ id: session.workshop_id }, txOpts(txSession));
  return {
    ...stripMongoId(session),
    workshop_title: workshop?.title || '',
    workshop_status: workshop?.status || 'PUBLISHED',
    workshop_speaker: workshop?.speaker || '',
    workshop_description: workshop?.description || '',
  };
}

function summarizeSessionRegistrations(regs) {
  const counts = {
    total_registrations: regs.length,
    confirmed_count: 0,
    invited_count: 0,
    waitlisted_count: 0,
    attended_count: 0,
    no_show_count: 0,
    cancelled_count: 0,
    expired_count: 0,
  };
  for (const r of regs) {
    if (r.status === 'CONFIRMED') counts.confirmed_count += 1;
    else if (r.status === 'INVITED') counts.invited_count += 1;
    else if (r.status === 'WAITLISTED') counts.waitlisted_count += 1;
    else if (r.status === 'ATTENDED') counts.attended_count += 1;
    else if (r.status === 'NO_SHOW') counts.no_show_count += 1;
    else if (r.status === 'CANCELLED') counts.cancelled_count += 1;
    else if (r.status === 'EXPIRED') counts.expired_count += 1;
  }
  return counts;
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
      `Định dạng thời gian cho "${label}" không đúng chuẩn ISO.`
    );
  }
  return ms;
}

export function intervalsOverlap(aStart, aEnd, bStart, bEnd) {
  const s1 = new Date(aStart).getTime();
  const e1 = new Date(aEnd).getTime();
  const s2 = new Date(bStart).getTime();
  const e2 = new Date(bEnd).getTime();
  return s1 < e2 && s2 < e1;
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
      'Người trình bày phải gồm ít nhất 2 từ chữ cái hợp lệ (VD: TS. Nguyễn An).'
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
      'Tên workshop phải gồm ít nhất 2 từ có nghĩa (từ 5–200 ký tự).'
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

export async function resolveSessionLookupFields(db, payload = {}, existingSession = null) {
  let resolvedLabel = existingSession ? existingSession.label : null;
  if (
    payload.session_type_id !== undefined &&
    payload.session_type_id !== null &&
    payload.session_type_id !== ''
  ) {
    const typeRow = await db
      .collection('session_types')
      .findOne({ id: Number(payload.session_type_id) });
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
      const typeRow = await db
        .collection('session_types')
        .findOne({ name: trimmed, active: 1 });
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
  if (
    payload.location_id !== undefined &&
    payload.location_id !== null &&
    payload.location_id !== ''
  ) {
    const locRow = await db
      .collection('locations')
      .findOne({ id: Number(payload.location_id) });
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
      const locRow = await db
        .collection('locations')
        .findOne({ name: trimmed, active: 1 });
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
    throw new AppError(400, 'END_BEFORE_START', 'Giờ kết thúc phải sau giờ bắt đầu ca.');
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

async function getGuestSeatSetInTx(db, sessionId, txSession = null) {
  const rows = await db
    .collection('guest_seats')
    .find({ session_id: Number(sessionId) }, { projection: { seat_no: 1 }, ...txOpts(txSession) })
    .toArray();
  return new Set(rows.map((r) => r.seat_no));
}

async function resequenceWaitlistInTx(db, sessionId, nowIso, txSession = null) {
  const waiting = await db
    .collection('registrations')
    .find(
      { session_id: Number(sessionId), status: 'WAITLISTED' },
      { projection: { id: 1, waitlist_no: 1 }, ...txOpts(txSession) }
    )
    .sort({ created_at: 1, id: 1 })
    .toArray();

  for (let idx = 0; idx < waiting.length; idx += 1) {
    const targetNo = idx + 1;
    if (waiting[idx].waitlist_no !== targetNo) {
      await db
        .collection('registrations')
        .updateOne(
          { id: waiting[idx].id },
          { $set: { waitlist_no: targetNo, updated_at: nowIso } },
          txOpts(txSession)
        );
    }
  }
}

function computeInviteDeadline(session, nowDate) {
  const nowMs = nowDate.getTime();
  const windowMs = (session.invite_window_minutes || 1440) * 60 * 1000;
  const closeMs = new Date(session.reg_close_at).getTime();
  const startMs = new Date(session.start_at).getTime();
  const cutoffMs = Math.min(closeMs, startMs);

  if (nowMs >= cutoffMs) return null;
  return new Date(Math.min(nowMs + windowMs, cutoffMs)).toISOString();
}

async function getNextAvailableSeatNoInTx(
  db,
  sessionId,
  capacity,
  preferredSeatNo = null,
  guestSet = null,
  txSession = null
) {
  const usedRows = await db
    .collection('registrations')
    .find(
      {
        session_id: Number(sessionId),
        status: { $in: ACTIVE_OCCUPIED_STATUSES },
        seat_no: { $ne: null },
      },
      { projection: { seat_no: 1 }, ...txOpts(txSession) }
    )
    .toArray();

  const used = new Set(usedRows.map((r) => r.seat_no));
  const guests = guestSet || (await getGuestSeatSetInTx(db, sessionId, txSession));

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

async function compactSeatsAfterCapacityChangeInTx(
  db,
  sessionId,
  newCapacity,
  nowIso,
  txSession = null
) {
  const guestSet = await getGuestSeatSetInTx(db, sessionId, txSession);
  const holders = await db
    .collection('registrations')
    .find(
      { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
      { projection: { id: 1, seat_no: 1 }, ...txOpts(txSession) }
    )
    .sort({ created_at: 1, id: 1 })
    .toArray();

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

  await db
    .collection('registrations')
    .updateMany(
      { id: { $in: needReassign.map((h) => h.id) } },
      { $set: { seat_no: null } },
      txOpts(txSession)
    );

  let nextSeat = 1;
  for (const h of needReassign) {
    while (usedValid.has(nextSeat)) nextSeat += 1;
    await db
      .collection('registrations')
      .updateOne(
        { id: h.id },
        { $set: { seat_no: nextSeat, updated_at: nowIso } },
        txOpts(txSession)
      );
    usedValid.add(nextSeat);
  }
}

export async function promoteWaitlistInTx(
  db,
  sessionId,
  nowDate = new Date(),
  txSession = null
) {
  const nowIso = nowDate.toISOString();
  const session = await getSessionWithWorkshopInTx(db, sessionId, txSession);

  if (!session || session.workshop_status !== 'PUBLISHED') return [];

  const deadlineIso = computeInviteDeadline(session, nowDate);
  if (!deadlineIso) {
    await resequenceWaitlistInTx(db, sessionId, nowIso, txSession);
    return [];
  }

  const guestSet = await getGuestSeatSetInTx(db, sessionId, txSession);
  const occupiedCount = await db
    .collection('registrations')
    .countDocuments(
      { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
      txOpts(txSession)
    );

  const availableSlots = session.capacity - guestSet.size - occupiedCount;
  if (availableSlots <= 0) {
    await resequenceWaitlistInTx(db, sessionId, nowIso, txSession);
    return [];
  }

  const candidates = await db
    .collection('registrations')
    .find(
      { session_id: Number(sessionId), status: 'WAITLISTED' },
      { projection: { id: 1, user_id: 1, waitlist_no: 1 }, ...txOpts(txSession) }
    )
    .sort({ created_at: 1, id: 1 })
    .limit(availableSlots)
    .toArray();

  if (candidates.length === 0) return [];

  const promoted = [];
  for (const cand of candidates) {
    const seatNo = await getNextAvailableSeatNoInTx(
      db,
      sessionId,
      session.capacity,
      null,
      guestSet,
      txSession
    );
    await db.collection('registrations').updateOne(
      { id: cand.id },
      {
        $set: {
          status: 'INVITED',
          waitlist_no: null,
          seat_no: seatNo,
          invited_at: nowIso,
          invite_expires_at: deadlineIso,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );
    await insertHistoryInTx(db, txSession, {
      registration_id: cand.id,
      session_id: Number(sessionId),
      user_id: cand.user_id,
      old_status: 'WAITLISTED',
      new_status: 'INVITED',
      actor_id: null,
      actor_type: 'SYSTEM',
      reason: `Mời nhận chỗ từ vị trí chờ #${cand.waitlist_no ?? '?'} (hạn xác nhận: ${formatViDateTime(deadlineIso)})`,
      created_at: nowIso,
    });
    await insertNotificationInTx(db, txSession, {
      user_id: cand.user_id,
      session_id: Number(sessionId),
      registration_id: cand.id,
      type: 'WAITLIST_INVITED',
      title: 'Lời mời xác nhận chỗ tham dự',
      message: `Ca "${session.label}" (${session.workshop_title}) vừa có chỗ trống dành cho bạn. Vui lòng chọn ghế và xác nhận trước ${formatViDateTime(deadlineIso)}.`,
      created_at: nowIso,
    });
    promoted.push({
      id: cand.id,
      user_id: cand.user_id,
      seat_no: seatNo,
      invite_expires_at: deadlineIso,
    });
  }

  await resequenceWaitlistInTx(db, sessionId, nowIso, txSession);
  return promoted;
}

export async function sweepSessionExpiredInvitesInTx(
  db,
  sessionId,
  nowDate = new Date(),
  txSession = null
) {
  const nowIso = nowDate.toISOString();
  const session = await getSessionWithWorkshopInTx(db, sessionId, txSession);
  if (!session) return { expired: [], promoted: [] };

  const expiredRows = await db
    .collection('registrations')
    .find(
      {
        session_id: Number(sessionId),
        status: 'INVITED',
        invite_expires_at: { $lte: nowIso },
      },
      { projection: { id: 1, user_id: 1, invite_expires_at: 1 }, ...txOpts(txSession) }
    )
    .sort({ invite_expires_at: 1, id: 1 })
    .toArray();

  if (expiredRows.length === 0) {
    return { expired: [], promoted: [] };
  }

  for (const row of expiredRows) {
    await db.collection('registrations').updateOne(
      { id: row.id },
      {
        $set: {
          status: 'EXPIRED',
          seat_no: null,
          invite_expires_at: null,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );
    await db
      .collection('email_invitations')
      .updateMany(
        { registration_id: row.id, status: 'SENT' },
        { $set: { status: 'EXPIRED' } },
        txOpts(txSession)
      );
    await insertHistoryInTx(db, txSession, {
      registration_id: row.id,
      session_id: Number(sessionId),
      user_id: row.user_id,
      old_status: 'INVITED',
      new_status: 'EXPIRED',
      actor_id: null,
      actor_type: 'SYSTEM',
      reason: `Hết hạn xác nhận lời mời (${formatViDateTime(row.invite_expires_at)})`,
      created_at: nowIso,
    });
    await insertNotificationInTx(db, txSession, {
      user_id: row.user_id,
      session_id: Number(sessionId),
      registration_id: row.id,
      type: 'INVITE_EXPIRED',
      title: 'Lời mời xác nhận chỗ đã hết hạn',
      message: `Thời hạn xác nhận cho ca "${session.label}" (${session.workshop_title}) đã kết thúc. Chỗ trống đã được chuyển cho người chờ tiếp theo.`,
      created_at: nowIso,
    });
  }

  const promoted = await promoteWaitlistInTx(db, sessionId, nowDate, txSession);
  return { expired: expiredRows, promoted };
}

export async function sweepSessionEndedAttendanceInTx(
  db,
  sessionId,
  nowDate = new Date(),
  txSession = null
) {
  const nowIso = nowDate.toISOString();
  const session = await db
    .collection('sessions')
    .findOne({ id: Number(sessionId) }, txOpts(txSession));
  if (!session) return 0;

  if (new Date(session.end_at).getTime() > nowDate.getTime()) {
    return 0;
  }

  const remainingConfirmed = await db
    .collection('registrations')
    .find(
      { session_id: Number(sessionId), status: 'CONFIRMED' },
      { projection: { id: 1, user_id: 1 }, ...txOpts(txSession) }
    )
    .toArray();

  for (const row of remainingConfirmed) {
    await db
      .collection('registrations')
      .updateOne(
        { id: row.id },
        { $set: { status: 'NO_SHOW', updated_at: nowIso } },
        txOpts(txSession)
      );
    await insertHistoryInTx(db, txSession, {
      registration_id: row.id,
      session_id: Number(sessionId),
      user_id: row.user_id,
      old_status: 'CONFIRMED',
      new_status: 'NO_SHOW',
      actor_id: null,
      actor_type: 'SYSTEM',
      reason: 'Vắng mặt khi kết thúc ca',
      created_at: nowIso,
    });
  }

  if (session.attendance_finalized === 0) {
    await db
      .collection('sessions')
      .updateOne(
        { id: Number(sessionId) },
        { $set: { attendance_finalized: 1, updated_at: nowIso } },
        txOpts(txSession)
      );
  }

  return remainingConfirmed.length;
}

export async function sweepAllAutomations(db, nowDate = new Date()) {
  const nowIso = nowDate.toISOString();

  const dueInviteSessions = await db
    .collection('registrations')
    .distinct('session_id', { status: 'INVITED', invite_expires_at: { $lte: nowIso } });

  const endedUnfinalizedSessions = (
    await db
      .collection('sessions')
      .find({ end_at: { $lte: nowIso }, attendance_finalized: 0 }, { projection: { id: 1 } })
      .toArray()
  ).map((s) => s.id);

  const sessionIds = [...new Set([...dueInviteSessions, ...endedUnfinalizedSessions])];

  let totalExpired = 0;
  let totalPromoted = 0;
  let totalNoShow = 0;

  for (const sessionId of sessionIds) {
    await withSessionTransaction(db, sessionId, async (txSession) => {
      const { expired, promoted } = await sweepSessionExpiredInvitesInTx(
        db,
        sessionId,
        nowDate,
        txSession
      );
      const noShowCount = await sweepSessionEndedAttendanceInTx(
        db,
        sessionId,
        nowDate,
        txSession
      );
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
    ...stripMongoId(session),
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

  const workshopQuery = userId ? { status: { $ne: 'DRAFT' } } : {};
  const workshopsRaw = await db
    .collection('workshops')
    .find(workshopQuery)
    .sort({ created_at: -1, id: -1 })
    .toArray();

  const creatorIds = [...new Set(workshopsRaw.map((w) => w.created_by))];
  const usersRows =
    creatorIds.length > 0
      ? await db
          .collection('users')
          .find({ id: { $in: creatorIds } }, { projection: { id: 1, full_name: 1 } })
          .toArray()
      : [];
  const creatorMap = new Map(usersRows.map((u) => [u.id, u.full_name]));

  const workshopMap = new Map(workshopsRaw.map((w) => [w.id, w]));

  const sessionsRaw = await db
    .collection('sessions')
    .find({})
    .sort({ start_at: 1, id: 1 })
    .toArray();

  const allRegs = await db
    .collection('registrations')
    .find(
      {},
      { projection: { id: 1, session_id: 1, user_id: 1, status: 1, seat_no: 1, waitlist_no: 1, invite_expires_at: 1, invited_at: 1, confirmed_at: 1, attended_at: 1, cancelled_at: 1, created_at: 1, updated_at: 1 } }
    )
    .toArray();

  const regsBySession = new Map();
  for (const r of allRegs) {
    if (!regsBySession.has(r.session_id)) regsBySession.set(r.session_id, []);
    regsBySession.get(r.session_id).push(r);
  }

  const allGuestRows = await db
    .collection('guest_seats')
    .find({}, { projection: { _id: 0, session_id: 1, seat_no: 1, guest_name: 1, note: 1 } })
    .sort({ seat_no: 1 })
    .toArray();

  const guestsBySession = new Map();
  for (const g of allGuestRows) {
    if (!guestsBySession.has(g.session_id)) guestsBySession.set(g.session_id, []);
    guestsBySession.get(g.session_id).push({
      seat_no: g.seat_no,
      guest_name: g.guest_name,
      note: g.note,
    });
  }

  const userRegBySession = new Map();
  if (userId) {
    const userRegs = allRegs
      .filter((r) => r.user_id === userId)
      .sort((a, b) => b.id - a.id);
    for (const reg of userRegs) {
      const existing = userRegBySession.get(reg.session_id);
      const isActive = ACTIVE_REG_STATUSES.includes(reg.status);
      if (!existing || isActive) {
        if (!existing || !ACTIVE_REG_STATUSES.includes(existing.status)) {
          userRegBySession.set(reg.session_id, stripMongoId(reg));
        }
      }
    }
  }

  const sessionsByWorkshop = new Map();
  for (const s of sessionsRaw) {
    const ws = workshopMap.get(s.workshop_id);
    const sessionRegs = regsBySession.get(s.id) || [];
    const guestList = guestsBySession.get(s.id) || [];
    const counts = summarizeSessionRegistrations(sessionRegs);

    const occupiedSeats = sessionRegs
      .filter((r) => ACTIVE_OCCUPIED_STATUSES.includes(r.status) && r.seat_no != null)
      .sort((a, b) => a.seat_no - b.seat_no)
      .map((r) => ({
        seat_no: r.seat_no,
        kind: r.status === 'INVITED' ? 'INVITED' : 'CONFIRMED',
      }));

    const enriched = enrichSessionMetrics(
      {
        ...stripMongoId(s),
        workshop_status: ws?.status || 'PUBLISHED',
        guest_count: guestList.length,
        ...counts,
      },
      now
    );
    enriched.my_registration = userRegBySession.get(s.id) || null;
    enriched.occupied_seats = occupiedSeats;
    enriched.guest_seats = guestList;

    if (!sessionsByWorkshop.has(s.workshop_id)) sessionsByWorkshop.set(s.workshop_id, []);
    sessionsByWorkshop.get(s.workshop_id).push(enriched);
  }

  return workshopsRaw.map((ws) => ({
    ...stripMongoId(ws),
    creator_name: creatorMap.get(ws.created_by) || '',
    sessions: sessionsByWorkshop.get(ws.id) || [],
  }));
}

export async function createWorkshop(
  db,
  { actorId, title, description, speaker, status = 'PUBLISHED', sessions = [], now = new Date() }
) {
  const cleanTitle = assertValidWorkshopTitle(title);
  const cleanDescription = assertValidWorkshopDescription(description);
  const cleanSpeaker = assertValidSpeaker(speaker);

  if (!['DRAFT', 'PUBLISHED', 'CANCELLED'].includes(status)) {
    throw new AppError(400, 'INVALID_STATUS', 'Trạng thái workshop không hợp lệ.');
  }

  const validatedSessions = [];
  if (Array.isArray(sessions)) {
    for (const s of sessions) {
      const resolved = await resolveSessionLookupFields(db, s);
      validatedSessions.push(validateSessionFields({ ...s, ...resolved }));
    }
  }

  const nowIso = now.toISOString();

  return runImmediateTransaction(db, async (txSession) => {
    const wsDoc = await insertDoc(
      db,
      'workshops',
      {
        title: cleanTitle,
        description: cleanDescription,
        speaker: cleanSpeaker,
        status,
        created_by: actorId,
        created_at: nowIso,
        updated_at: nowIso,
      },
      txSession
    );

    const createdSessions = [];
    for (const vs of validatedSessions) {
      const sDoc = await insertDoc(
        db,
        'sessions',
        {
          workshop_id: wsDoc.id,
          ...vs,
          attendance_finalized: 0,
          _tx_seq: 0,
          created_at: nowIso,
          updated_at: nowIso,
        },
        txSession
      );
      createdSessions.push(sDoc);
    }

    return {
      ...wsDoc,
      sessions: createdSessions,
    };
  });
}

export async function updateWorkshop(
  db,
  { workshopId, title, description, speaker, status, now = new Date() }
) {
  const existing = await db.collection('workshops').findOne({ id: Number(workshopId) });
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

  return runImmediateTransaction(db, async (txSession) => {
    await db.collection('workshops').updateOne(
      { id: Number(workshopId) },
      {
        $set: {
          title: nextTitle,
          description: nextDescription,
          speaker: nextSpeaker,
          status: nextStatus,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );
    const updated = await db
      .collection('workshops')
      .findOne({ id: Number(workshopId) }, txOpts(txSession));
    return stripMongoId(updated);
  });
}

async function cascadeDeleteSessionsInTx(db, sessionIds, txSession) {
  if (!sessionIds.length) return;
  const filter = { session_id: { $in: sessionIds } };
  await Promise.all([
    db.collection('guest_seats').deleteMany(filter, txOpts(txSession)),
    db.collection('email_invitations').deleteMany(filter, txOpts(txSession)),
    db.collection('registrations').deleteMany(filter, txOpts(txSession)),
    db.collection('registration_history').deleteMany(filter, txOpts(txSession)),
    db.collection('session_changes').deleteMany(filter, txOpts(txSession)),
    db.collection('notifications').deleteMany(filter, txOpts(txSession)),
  ]);
}

export async function deleteWorkshop(db, { workshopId, now = new Date() }) {
  const existing = await db.collection('workshops').findOne({ id: Number(workshopId) });
  if (!existing) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const sessions = await db
    .collection('sessions')
    .find({ workshop_id: Number(workshopId) })
    .toArray();

  const nowMs = now.getTime();
  if (existing.status === 'PUBLISHED') {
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

  const sessionIds = sessions.map((s) => s.id);
  return runImmediateTransaction(db, async (txSession) => {
    await cascadeDeleteSessionsInTx(db, sessionIds, txSession);
    await db
      .collection('sessions')
      .deleteMany({ workshop_id: Number(workshopId) }, txOpts(txSession));
    await db
      .collection('workshops')
      .deleteOne({ id: Number(workshopId) }, txOpts(txSession));
    return { deleted: true, id: Number(workshopId) };
  });
}

export async function deleteSession(db, { sessionId, now = new Date() }) {
  const existing = await getSessionWithWorkshopInTx(db, sessionId);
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

  return withSessionTransaction(db, sessionId, async (txSession) => {
    await cascadeDeleteSessionsInTx(db, [Number(sessionId)], txSession);
    await db
      .collection('sessions')
      .deleteOne({ id: Number(sessionId) }, txOpts(txSession));
    return { deleted: true, id: Number(sessionId) };
  });
}

export async function createSession(db, { workshopId, payload, now = new Date() }) {
  const workshop = await db
    .collection('workshops')
    .findOne({ id: Number(workshopId) }, { projection: { id: 1, status: 1 } });
  if (!workshop) {
    throw new AppError(404, 'WORKSHOP_NOT_FOUND', 'Không tìm thấy workshop.');
  }

  const resolved = await resolveSessionLookupFields(db, payload);
  const vs = validateSessionFields({ ...payload, ...resolved });
  const nowIso = now.toISOString();

  return runImmediateTransaction(db, async (txSession) => {
    const sDoc = await insertDoc(
      db,
      'sessions',
      {
        workshop_id: Number(workshopId),
        ...vs,
        attendance_finalized: 0,
        _tx_seq: 0,
        created_at: nowIso,
        updated_at: nowIso,
      },
      txSession
    );
    return enrichSessionMetrics(
      { ...sDoc, workshop_status: workshop.status },
      now
    );
  });
}

export async function getSessionSeats(db, { sessionId, userId, now = new Date() }) {
  await withSessionTransaction(db, sessionId, async (txSession) => {
    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);
  });

  const session = await getSessionWithWorkshopInTx(db, sessionId);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  const regs = await db
    .collection('registrations')
    .find(
      {
        session_id: Number(sessionId),
        status: { $in: ACTIVE_OCCUPIED_STATUSES },
        seat_no: { $ne: null },
      },
      { projection: { seat_no: 1, user_id: 1, status: 1 } }
    )
    .toArray();

  const guests = await db
    .collection('guest_seats')
    .find(
      { session_id: Number(sessionId) },
      { projection: { seat_no: 1, guest_name: 1, note: 1 } }
    )
    .toArray();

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

  return withSessionTransaction(db, sessionId, async (txSession) => {
    const session = await getSessionWithWorkshopInTx(db, sessionId, txSession);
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

    const occupiedByStudent = await db.collection('registrations').findOne(
      {
        session_id: Number(sessionId),
        seat_no: numSeat,
        status: { $in: ACTIVE_OCCUPIED_STATUSES },
      },
      txOpts(txSession)
    );
    if (occupiedByStudent) {
      throw new AppError(409, 'SEAT_TAKEN', 'Ghế này đang được giữ bởi sinh viên.');
    }

    const existingGuest = await db
      .collection('guest_seats')
      .findOne({ session_id: Number(sessionId), seat_no: numSeat }, txOpts(txSession));
    if (existingGuest) {
      throw new AppError(409, 'GUEST_SEAT_EXISTS', 'Ghế này đã được đánh dấu là khách mời.');
    }

    const regUsedCount = await db
      .collection('registrations')
      .countDocuments(
        { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
        txOpts(txSession)
      );
    const guestCount = await db
      .collection('guest_seats')
      .countDocuments({ session_id: Number(sessionId) }, txOpts(txSession));

    if (regUsedCount + guestCount >= session.capacity) {
      throw new AppError(409, 'OVER_CAPACITY', 'Không còn chỗ trống trong sức chứa của ca.');
    }

    return insertDoc(
      db,
      'guest_seats',
      {
        session_id: Number(sessionId),
        seat_no: numSeat,
        guest_name: cleanGuestName,
        note: cleanNote || null,
        created_by: actorId,
        created_at: now.toISOString(),
      },
      txSession
    );
  });
}

export async function removeGuestSeat(db, { sessionId, seatNo, now = new Date() }) {
  const numSeat = Number(seatNo);
  if (!Number.isInteger(numSeat) || numSeat < 1) {
    throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
  }

  return withSessionTransaction(db, sessionId, async (txSession) => {
    const session = await db
      .collection('sessions')
      .findOne({ id: Number(sessionId) }, txOpts(txSession));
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

    const existing = await db
      .collection('guest_seats')
      .findOne({ session_id: Number(sessionId), seat_no: numSeat }, txOpts(txSession));
    if (!existing) {
      throw new AppError(404, 'GUEST_SEAT_NOT_FOUND', 'Không tìm thấy ghế khách mời này.');
    }

    await db
      .collection('guest_seats')
      .deleteOne({ id: existing.id }, txOpts(txSession));
    return { deleted: true, seat_no: numSeat };
  });
}

async function checkScheduleConflictInTx(
  db,
  { userId, session, excludeRegistrationId = null, txSession = null }
) {
  const activeRegs = await db
    .collection('registrations')
    .find(
      {
        user_id: Number(userId),
        status: { $in: ACTIVE_OCCUPIED_STATUSES },
        session_id: { $ne: Number(session.id) },
      },
      txOpts(txSession)
    )
    .toArray();

  for (const reg of activeRegs) {
    if (excludeRegistrationId && reg.id === excludeRegistrationId) continue;
    const otherSession = await getSessionWithWorkshopInTx(db, reg.session_id, txSession);
    if (!otherSession) continue;
    if (
      intervalsOverlap(
        session.start_at,
        session.end_at,
        otherSession.start_at,
        otherSession.end_at
      )
    ) {
      throw new AppError(
        409,
        'SCHEDULE_CONFLICT',
        `Trùng khung giờ với ca "${otherSession.label}" (${otherSession.workshop_title}). Bạn không thể giữ hai ca giao nhau về thời gian.`
      );
    }
  }
}

export async function registerForSession(
  db,
  { userId, sessionId, preferredSeatNo = null, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const session = await getSessionWithWorkshopInTx(db, sessionId, txSession);
    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);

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

    const existingActive = await db.collection('registrations').findOne(
      {
        user_id: Number(userId),
        session_id: Number(sessionId),
        status: { $in: ACTIVE_REG_STATUSES },
      },
      txOpts(txSession)
    );
    if (existingActive) {
      throw new AppError(409, 'ALREADY_REGISTERED', 'Bạn đã đăng ký ca này rồi.');
    }

    await checkScheduleConflictInTx(db, { userId, session, txSession });

    const guestSet = await getGuestSeatSetInTx(db, sessionId, txSession);
    const usedRows = await db
      .collection('registrations')
      .find(
        {
          session_id: Number(sessionId),
          status: { $in: ACTIVE_OCCUPIED_STATUSES },
          seat_no: { $ne: null },
        },
        { projection: { seat_no: 1 }, ...txOpts(txSession) }
      )
      .toArray();
    const usedSet = new Set(usedRows.map((r) => r.seat_no));

    const seatsHeld = await db
      .collection('registrations')
      .countDocuments(
        { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
        txOpts(txSession)
      );

    const waitlistedCount = await db
      .collection('registrations')
      .countDocuments(
        { session_id: Number(sessionId), status: 'WAITLISTED' },
        txOpts(txSession)
      );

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
          : await getNextAvailableSeatNoInTx(
              db,
              sessionId,
              session.capacity,
              null,
              guestSet,
              txSession
            );

      let registration;
      try {
        registration = await insertDoc(
          db,
          'registrations',
          {
            user_id: Number(userId),
            session_id: Number(sessionId),
            status: 'CONFIRMED',
            waitlist_no: null,
            seat_no: assignedSeatNo,
            invite_expires_at: null,
            invited_at: null,
            confirmed_at: nowIso,
            attended_at: null,
            cancelled_at: null,
            created_at: nowIso,
            updated_at: nowIso,
          },
          txSession
        );
      } catch (err) {
        if (isDuplicateKeyError(err, 'uq_session_seat_active')) {
          throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
        }
        throw err;
      }

      await insertHistoryInTx(db, txSession, {
        registration_id: registration.id,
        session_id: Number(sessionId),
        user_id: Number(userId),
        old_status: null,
        new_status: 'CONFIRMED',
        actor_id: Number(userId),
        actor_type: 'SV',
        reason: 'Đăng ký chỗ thành công',
        created_at: nowIso,
      });

      await insertNotificationInTx(db, txSession, {
        user_id: Number(userId),
        session_id: Number(sessionId),
        registration_id: registration.id,
        type: 'REGISTRATION_CONFIRMED',
        title: 'Đăng ký tham dự thành công',
        message: `Bạn đã có chỗ tại "${session.label}" (${session.workshop_title}). Địa điểm: ${session.location}, bắt đầu lúc ${formatViDateTime(session.start_at)}.`,
        created_at: nowIso,
      });

      return { registration, message: 'Đã có chỗ' };
    }

    const nextWaitlistNo = waitlistedCount + 1;
    const registration = await insertDoc(
      db,
      'registrations',
      {
        user_id: Number(userId),
        session_id: Number(sessionId),
        status: 'WAITLISTED',
        waitlist_no: nextWaitlistNo,
        seat_no: null,
        invite_expires_at: null,
        invited_at: null,
        confirmed_at: null,
        attended_at: null,
        cancelled_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      },
      txSession
    );

    await insertHistoryInTx(db, txSession, {
      registration_id: registration.id,
      session_id: Number(sessionId),
      user_id: Number(userId),
      old_status: null,
      new_status: 'WAITLISTED',
      actor_id: Number(userId),
      actor_type: 'SV',
      reason: `Vào danh sách chờ vị trí #${nextWaitlistNo}`,
      created_at: nowIso,
    });

    return {
      registration,
      message: `Bạn đứng thứ ${nextWaitlistNo}`,
    };
  });
}

export async function cancelRegistration(db, { registrationId, userId, now = new Date() }) {
  const lookup = await db
    .collection('registrations')
    .findOne({ id: Number(registrationId) });

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền hủy đăng ký của người khác.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, async (txSession) => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    await sweepSessionExpiredInvitesInTx(db, lookup.session_id, now, txSession);

    const reg = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));
    const session = await getSessionWithWorkshopInTx(db, lookup.session_id, txSession);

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

    await db.collection('registrations').updateOne(
      { id: Number(registrationId) },
      {
        $set: {
          status: 'CANCELLED',
          waitlist_no: null,
          seat_no: null,
          invite_expires_at: null,
          cancelled_at: nowIso,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );

    const reasonMap = {
      WAITLISTED: 'Rời danh sách chờ',
      INVITED: 'Hủy lời mời nhận chỗ',
      CONFIRMED: 'Hủy chỗ đã đăng ký',
    };

    await insertHistoryInTx(db, txSession, {
      registration_id: Number(registrationId),
      session_id: lookup.session_id,
      user_id: userId,
      old_status: oldStatus,
      new_status: 'CANCELLED',
      actor_id: userId,
      actor_type: 'SV',
      reason: reasonMap[oldStatus],
      created_at: nowIso,
    });

    let promoted = [];
    if (oldStatus === 'WAITLISTED') {
      await resequenceWaitlistInTx(db, lookup.session_id, nowIso, txSession);
    } else {
      promoted = await promoteWaitlistInTx(db, lookup.session_id, now, txSession);
    }

    const emailInviteUpdate = await db
      .collection('email_invitations')
      .updateMany(
        { registration_id: Number(registrationId) },
        { $set: { status: 'CANCELLED' } },
        txOpts(txSession)
      );

    if (oldStatus === 'INVITED') {
      const svUser = await db
        .collection('users')
        .findOne({ id: userId }, { projection: { full_name: 1, email: 1 }, ...txOpts(txSession) });
      const cols = session.seat_cols || getDefaultGridCols(session.capacity);
      const seatLabel = oldSeatNo ? formatSeatCode(oldSeatNo, cols) : null;
      const prefix =
        emailInviteUpdate.modifiedCount > 0 || emailInviteUpdate.matchedCount > 0
          ? 'hủy lời mời qua email'
          : 'hủy lời mời giữ chỗ';
      await notifyOrganizersInTx(db, txSession, {
        sessionId: lookup.session_id,
        registrationId: Number(registrationId),
        type: 'INVITE_DECLINED',
        title: 'Sinh viên từ chối / hủy lời mời',
        message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã ${prefix} cho "${session.label}"${seatLabel ? ` (ghế ${seatLabel})` : ''}.`,
        nowIso,
      });
    }

    const updated = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));

    return {
      alreadyExpired: false,
      registration: stripMongoId(updated),
      promotedCount: promoted.length,
    };
  });

  if (outcome.alreadyExpired) {
    throw new AppError(409, 'ALREADY_EXPIRED', 'Lời mời của bạn đã hết hạn trước đó.');
  }

  return outcome;
}

export async function confirmInvite(
  db,
  { registrationId, userId, seatNo = null, now = new Date() }
) {
  const lookup = await db
    .collection('registrations')
    .findOne({ id: Number(registrationId) });

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền xác nhận đăng ký này.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, async (txSession) => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const reg = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));
    const session = await getSessionWithWorkshopInTx(db, lookup.session_id, txSession);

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
      await sweepSessionExpiredInvitesInTx(db, lookup.session_id, now, txSession);
      return { expired: true };
    }

    await checkScheduleConflictInTx(db, {
      userId,
      session,
      excludeRegistrationId: Number(registrationId),
      txSession,
    });

    const guestSet = await getGuestSeatSetInTx(db, lookup.session_id, txSession);
    let chosenSeatNo = reg.seat_no;

    if (seatNo !== null && seatNo !== undefined) {
      const requested = Number(seatNo);
      if (!Number.isInteger(requested) || requested < 1 || requested > session.capacity) {
        throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
      }
      if (guestSet.has(requested)) {
        throw new AppError(409, 'GUEST_SEAT', 'Ghế này dành cho khách mời.');
      }
      const conflictSeat = await db.collection('registrations').findOne(
        {
          session_id: lookup.session_id,
          seat_no: requested,
          id: { $ne: Number(registrationId) },
          status: { $in: ACTIVE_OCCUPIED_STATUSES },
        },
        txOpts(txSession)
      );
      if (conflictSeat) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
      }
      chosenSeatNo = requested;
    } else if (chosenSeatNo == null) {
      chosenSeatNo = await getNextAvailableSeatNoInTx(
        db,
        lookup.session_id,
        session.capacity,
        null,
        guestSet,
        txSession
      );
    }

    try {
      await db.collection('registrations').updateOne(
        { id: Number(registrationId) },
        {
          $set: {
            status: 'CONFIRMED',
            seat_no: chosenSeatNo,
            invite_expires_at: null,
            confirmed_at: nowIso,
            updated_at: nowIso,
          },
        },
        txOpts(txSession)
      );
    } catch (err) {
      if (isDuplicateKeyError(err, 'uq_session_seat_active')) {
        throw new AppError(409, 'SEAT_TAKEN', 'Ghế đã có người chọn.');
      }
      throw err;
    }

    await insertHistoryInTx(db, txSession, {
      registration_id: Number(registrationId),
      session_id: lookup.session_id,
      user_id: userId,
      old_status: 'INVITED',
      new_status: 'CONFIRMED',
      actor_id: userId,
      actor_type: 'SV',
      reason: 'Xác nhận lời mời giữ chỗ',
      created_at: nowIso,
    });

    await insertNotificationInTx(db, txSession, {
      user_id: userId,
      session_id: lookup.session_id,
      registration_id: Number(registrationId),
      type: 'REGISTRATION_CONFIRMED',
      title: 'Đã xác nhận chỗ tham dự',
      message: `Bạn đã xác nhận chỗ cho "${session.label}" (${session.workshop_title}). Địa điểm: ${session.location}, bắt đầu lúc ${formatViDateTime(session.start_at)}.`,
      created_at: nowIso,
    });

    await db
      .collection('email_invitations')
      .updateMany(
        { registration_id: Number(registrationId) },
        { $set: { status: 'ACCEPTED' } },
        txOpts(txSession)
      );

    const svUser = await db
      .collection('users')
      .findOne({ id: userId }, { projection: { full_name: 1, email: 1 }, ...txOpts(txSession) });
    const cols = session.seat_cols || getDefaultGridCols(session.capacity);
    const seatLabel = chosenSeatNo ? formatSeatCode(chosenSeatNo, cols) : null;
    await notifyOrganizersInTx(db, txSession, {
      sessionId: lookup.session_id,
      registrationId: Number(registrationId),
      type: 'INVITE_CONFIRMED',
      title: 'Sinh viên đã xác nhận lời mời',
      message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã xác nhận tham dự "${session.label}" (${session.workshop_title})${seatLabel ? ` tại ghế ${seatLabel}` : ''}.`,
      nowIso,
    });

    const updated = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));

    return { expired: false, registration: stripMongoId(updated) };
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
  const lookup = await db
    .collection('registrations')
    .findOne({ id: Number(registrationId) });

  if (!lookup) {
    throw new AppError(404, 'REGISTRATION_NOT_FOUND', 'Không tìm thấy lượt đăng ký.');
  }
  if (lookup.user_id !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Bạn không có quyền thao tác trên đăng ký này.');
  }

  const outcome = await withSessionTransaction(db, lookup.session_id, async (txSession) => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const reg = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));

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
      await sweepSessionExpiredInvitesInTx(db, lookup.session_id, now, txSession);
      return { expired: true };
    }

    const declinedSeatNo = reg.seat_no;

    await db.collection('registrations').updateOne(
      { id: Number(registrationId) },
      {
        $set: {
          status: 'CANCELLED',
          seat_no: null,
          invite_expires_at: null,
          cancelled_at: nowIso,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );

    await insertHistoryInTx(db, txSession, {
      registration_id: Number(registrationId),
      session_id: lookup.session_id,
      user_id: userId,
      old_status: 'INVITED',
      new_status: 'CANCELLED',
      actor_id: userId,
      actor_type: 'SV',
      reason: 'Từ chối lời mời nhận chỗ',
      created_at: nowIso,
    });

    const promoted = await promoteWaitlistInTx(db, lookup.session_id, now, txSession);
    await db
      .collection('email_invitations')
      .updateMany(
        { registration_id: Number(registrationId) },
        { $set: { status: 'CANCELLED' } },
        txOpts(txSession)
      );

    const svUser = await db
      .collection('users')
      .findOne({ id: userId }, { projection: { full_name: 1, email: 1 }, ...txOpts(txSession) });
    const session = await getSessionWithWorkshopInTx(db, lookup.session_id, txSession);
    const cols = session?.seat_cols || getDefaultGridCols(session?.capacity || 20);
    const seatLabel = declinedSeatNo ? formatSeatCode(declinedSeatNo, cols) : null;
    await notifyOrganizersInTx(db, txSession, {
      sessionId: lookup.session_id,
      registrationId: Number(registrationId),
      type: 'INVITE_DECLINED',
      title: 'Sinh viên đã từ chối lời mời',
      message: `${svUser?.full_name || 'Sinh viên'} (${svUser?.email || ''}) đã từ chối lời mời tham dự "${session?.label || ''}" (${session?.workshop_title || ''})${seatLabel ? ` (ghế ${seatLabel})` : ''}.`,
      nowIso,
    });

    const updated = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));

    return {
      expired: false,
      registration: stripMongoId(updated),
      promotedCount: promoted.length,
    };
  });

  if (outcome.expired) {
    throw new AppError(409, 'INVITE_EXPIRED', 'Lời mời đã hết hạn trước khi bạn từ chối.');
  }

  return outcome;
}

export async function listMyRegistrations(db, { userId, now = new Date() }) {
  await sweepAllAutomations(db, now);

  const regs = await db
    .collection('registrations')
    .find({ user_id: Number(userId) })
    .toArray();
  if (regs.length === 0) return [];

  const sessionIds = [...new Set(regs.map((r) => r.session_id))];
  const sessions = await db
    .collection('sessions')
    .find({ id: { $in: sessionIds } })
    .toArray();
  const sessionMap = new Map(sessions.map((s) => [s.id, s]));

  const workshopIds = [...new Set(sessions.map((s) => s.workshop_id))];
  const workshops = await db
    .collection('workshops')
    .find({ id: { $in: workshopIds } })
    .toArray();
  const workshopMap = new Map(workshops.map((w) => [w.id, w]));

  const statusOrder = {
    INVITED: 1,
    CONFIRMED: 2,
    WAITLISTED: 3,
    ATTENDED: 4,
    NO_SHOW: 5,
    EXPIRED: 6,
    CANCELLED: 7,
  };

  regs.sort((a, b) => {
    const diff = (statusOrder[a.status] || 99) - (statusOrder[b.status] || 99);
    if (diff !== 0) return diff;
    return String(b.created_at).localeCompare(String(a.created_at));
  });

  return regs.map((reg) => {
    const session = sessionMap.get(reg.session_id) || {};
    const workshop = workshopMap.get(session.workshop_id) || {};
    const combined = {
      ...stripMongoId(reg),
      session_label: session.label,
      start_at: session.start_at,
      end_at: session.end_at,
      reg_open_at: session.reg_open_at,
      reg_close_at: session.reg_close_at,
      location: session.location,
      capacity: session.capacity,
      seat_cols: session.seat_cols,
      workshop_id: workshop.id,
      workshop_title: workshop.title,
      workshop_description: workshop.description,
      workshop_speaker: workshop.speaker,
      workshop_status: workshop.status,
    };
    const { phase, phaseLabel, displayStatus } = deriveSessionPhase(combined, now);
    return {
      ...combined,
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
  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();

    const current = await getSessionWithWorkshopInTx(db, sessionId, txSession);
    if (!current) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
    }

    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);

    const resolvedLookups = await resolveSessionLookupFields(db, patch, current);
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

    const occupiedRegs = await db
      .collection('registrations')
      .countDocuments(
        { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
        txOpts(txSession)
      );
    const guests = await db
      .collection('guest_seats')
      .find({ session_id: Number(sessionId) }, { projection: { seat_no: 1 }, ...txOpts(txSession) })
      .toArray();
    const occupiedSeats = occupiedRegs + guests.length;

    if (validated.capacity < occupiedSeats) {
      throw new AppError(
        400,
        'CAPACITY_BELOW_OCCUPIED',
        `Không thể giảm sức chứa xuống ${validated.capacity} khi đang có ${occupiedSeats} chỗ đã xác nhận, giữ mời hoặc khách mời.`
      );
    }

    const maxGuestSeat = guests.reduce((mx, g) => Math.max(mx, g.seat_no), 0);
    if (maxGuestSeat > 0 && validated.capacity < maxGuestSeat) {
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

    const nextFinalized =
      validated.end_at > nowIso ? 0 : current.attendance_finalized;

    await db.collection('sessions').updateOne(
      { id: Number(sessionId) },
      {
        $set: {
          ...validated,
          attendance_finalized: nextFinalized,
          updated_at: nowIso,
        },
      },
      txOpts(txSession)
    );

    if (validated.capacity < current.capacity) {
      await compactSeatsAfterCapacityChangeInTx(
        db,
        sessionId,
        validated.capacity,
        nowIso,
        txSession
      );
    }

    for (const ch of changes) {
      await insertDoc(
        db,
        'session_changes',
        {
          session_id: Number(sessionId),
          field_name: ch.field,
          old_value: ch.oldVal,
          new_value: ch.newVal,
          changed_by: actorId,
          created_at: nowIso,
        },
        txSession
      );
    }

    const hardCutoffIso = new Date(
      Math.min(
        new Date(validated.reg_close_at).getTime(),
        new Date(validated.start_at).getTime()
      )
    ).toISOString();

    await db.collection('registrations').updateMany(
      {
        session_id: Number(sessionId),
        status: 'INVITED',
        invite_expires_at: { $gt: hardCutoffIso },
      },
      { $set: { invite_expires_at: hardCutoffIso, updated_at: nowIso } },
      txOpts(txSession)
    );

    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);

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

      const recipients = await db
        .collection('registrations')
        .find(
          { session_id: Number(sessionId), status: { $in: ['CONFIRMED', 'INVITED'] } },
          { projection: { id: 1, user_id: 1 }, ...txOpts(txSession) }
        )
        .toArray();

      for (const rec of recipients) {
        await insertNotificationInTx(db, txSession, {
          user_id: rec.user_id,
          session_id: Number(sessionId),
          registration_id: rec.id,
          type: 'SCHEDULE_CHANGED',
          title: `Thay đổi lịch "${validated.label}"`,
          message: `Thông tin "${validated.label}" (${current.workshop_title}) vừa được cập nhật: ${summaryParts.join(' | ')}.`,
          created_at: nowIso,
        });
        notifiedCount += 1;
      }
    }

    let promoted = [];
    if (
      validated.capacity > current.capacity ||
      validated.reg_close_at !== current.reg_close_at ||
      validated.start_at !== current.start_at
    ) {
      promoted = await promoteWaitlistInTx(db, sessionId, now, txSession);
    }

    const updatedSession = await db
      .collection('sessions')
      .findOne({ id: Number(sessionId) }, txOpts(txSession));

    return {
      session: stripMongoId(updatedSession),
      changes,
      notifiedCount,
      promotedCount: promoted.length,
    };
  });
}

export async function getSessionDetailForBtc(db, { sessionId, now = new Date() }) {
  await withSessionTransaction(db, sessionId, async (txSession) => {
    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);
    await sweepSessionEndedAttendanceInTx(db, sessionId, now, txSession);
  });

  const session = await getSessionWithWorkshopInTx(db, sessionId);
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Không tìm thấy ca workshop.');
  }

  const [
    guestSeatsRaw,
    allRegsRaw,
    changesRaw,
    historyRaw,
    emailInvitesRaw,
  ] = await Promise.all([
    db.collection('guest_seats').find({ session_id: Number(sessionId) }).sort({ seat_no: 1 }).toArray(),
    db.collection('registrations').find({ session_id: Number(sessionId) }).sort({ created_at: 1, id: 1 }).toArray(),
    db.collection('session_changes').find({ session_id: Number(sessionId) }).sort({ created_at: -1, id: -1 }).toArray(),
    db.collection('registration_history').find({ session_id: Number(sessionId) }).sort({ created_at: -1, id: -1 }).limit(200).toArray(),
    db.collection('email_invitations').find({ session_id: Number(sessionId) }).sort({ created_at: -1, id: -1 }).toArray(),
  ]);

  const userIds = new Set();
  for (const g of guestSeatsRaw) if (g.created_by) userIds.add(g.created_by);
  for (const r of allRegsRaw) userIds.add(r.user_id);
  for (const sc of changesRaw) userIds.add(sc.changed_by);
  for (const rh of historyRaw) {
    userIds.add(rh.user_id);
    if (rh.actor_id) userIds.add(rh.actor_id);
  }
  for (const ei of emailInvitesRaw) if (ei.user_id) userIds.add(ei.user_id);

  const usersList =
    userIds.size > 0
      ? await db
          .collection('users')
          .find(
            { id: { $in: [...userIds] } },
            { projection: { id: 1, full_name: 1, email: 1, student_code: 1 } }
          )
          .toArray()
      : [];
  const userMap = new Map(usersList.map((u) => [u.id, u]));
  const regMap = new Map(allRegsRaw.map((r) => [r.id, r]));

  const counts = summarizeSessionRegistrations(allRegsRaw);
  const enrichedSession = enrichSessionMetrics(
    {
      ...session,
      guest_count: guestSeatsRaw.length,
      ...counts,
    },
    now
  );

  const guestSeats = guestSeatsRaw.map((gs) => ({
    ...stripMongoId(gs),
    creator_name: gs.created_by ? userMap.get(gs.created_by)?.full_name || null : null,
  }));

  const allRegistrations = allRegsRaw.map((r) => {
    const u = userMap.get(r.user_id) || {};
    return {
      ...stripMongoId(r),
      full_name: u.full_name || '',
      email: u.email || '',
      student_code: u.student_code ?? null,
    };
  });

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

  const sessionChanges = changesRaw.map((sc) => ({
    ...stripMongoId(sc),
    actor_name: userMap.get(sc.changed_by)?.full_name || '',
  }));

  const registrationHistory = historyRaw.map((rh) => {
    const stu = userMap.get(rh.user_id) || {};
    const actor = rh.actor_id ? userMap.get(rh.actor_id) : null;
    return {
      ...stripMongoId(rh),
      student_name: stu.full_name || '',
      student_code: stu.student_code ?? null,
      actor_name: actor?.full_name || null,
    };
  });

  const emailInvitations = emailInvitesRaw.map((ei) => {
    const stu = ei.user_id ? userMap.get(ei.user_id) : null;
    const reg = ei.registration_id ? regMap.get(ei.registration_id) : null;
    return {
      ...stripMongoId(ei),
      full_name: stu?.full_name || null,
      student_code: stu?.student_code ?? null,
      registration_status: reg?.status || null,
      registration_seat_no: reg?.seat_no ?? null,
    };
  });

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
      total_registrations: allRegistrations.length,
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

  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();

    const session = await db
      .collection('sessions')
      .findOne({ id: Number(sessionId) }, txOpts(txSession));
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

    const reg = await db
      .collection('registrations')
      .findOne(
        { id: Number(registrationId), session_id: Number(sessionId) },
        txOpts(txSession)
      );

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
      return stripMongoId(reg);
    }

    const oldStatus = reg.status;
    const attendedAt = status === 'ATTENDED' ? nowIso : null;

    await db.collection('registrations').updateOne(
      { id: Number(registrationId) },
      { $set: { status, attended_at: attendedAt, updated_at: nowIso } },
      txOpts(txSession)
    );

    const reasonText =
      status === 'ATTENDED'
        ? 'Điểm danh có mặt'
        : status === 'NO_SHOW'
        ? 'Đánh dấu vắng mặt'
        : 'Hoàn tác trạng thái điểm danh';

    await insertHistoryInTx(db, txSession, {
      registration_id: Number(registrationId),
      session_id: Number(sessionId),
      user_id: reg.user_id,
      old_status: oldStatus,
      new_status: status,
      actor_id: actorId,
      actor_type: 'BTC',
      reason: reasonText,
      created_at: nowIso,
    });

    const updated = await db
      .collection('registrations')
      .findOne({ id: Number(registrationId) }, txOpts(txSession));
    return stripMongoId(updated);
  });
}

export async function finalizeSessionAttendance(
  db,
  { sessionId, actorId, now = new Date() }
) {
  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();
    const session = await db
      .collection('sessions')
      .findOne({ id: Number(sessionId) }, txOpts(txSession));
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

    const lingeringInvites = await db
      .collection('registrations')
      .find(
        { session_id: Number(sessionId), status: 'INVITED' },
        { projection: { id: 1, user_id: 1 }, ...txOpts(txSession) }
      )
      .toArray();

    for (const inv of lingeringInvites) {
      await db.collection('registrations').updateOne(
        { id: inv.id },
        {
          $set: {
            status: 'EXPIRED',
            seat_no: null,
            invite_expires_at: null,
            updated_at: nowIso,
          },
        },
        txOpts(txSession)
      );
      await db
        .collection('email_invitations')
        .updateMany(
          { registration_id: inv.id, status: 'SENT' },
          { $set: { status: 'EXPIRED' } },
          txOpts(txSession)
        );
      await insertHistoryInTx(db, txSession, {
        registration_id: inv.id,
        session_id: Number(sessionId),
        user_id: inv.user_id,
        old_status: 'INVITED',
        new_status: 'EXPIRED',
        actor_id: actorId,
        actor_type: 'BTC',
        reason: 'Thu hồi lời mời chưa xác nhận khi chốt danh sách',
        created_at: nowIso,
      });
    }

    const unchecked = await db
      .collection('registrations')
      .find(
        { session_id: Number(sessionId), status: 'CONFIRMED' },
        { projection: { id: 1, user_id: 1 }, ...txOpts(txSession) }
      )
      .toArray();

    for (const row of unchecked) {
      await db
        .collection('registrations')
        .updateOne(
          { id: row.id },
          { $set: { status: 'NO_SHOW', updated_at: nowIso } },
          txOpts(txSession)
        );
      await insertHistoryInTx(db, txSession, {
        registration_id: row.id,
        session_id: Number(sessionId),
        user_id: row.user_id,
        old_status: 'CONFIRMED',
        new_status: 'NO_SHOW',
        actor_id: actorId,
        actor_type: 'BTC',
        reason: 'Chốt danh sách vắng mặt',
        created_at: nowIso,
      });
    }

    await db
      .collection('sessions')
      .updateOne(
        { id: Number(sessionId) },
        { $set: { attendance_finalized: 1, updated_at: nowIso } },
        txOpts(txSession)
      );

    return { markedNoShowCount: unchecked.length };
  });
}

export async function getAllSessionsStatistics(db, { now = new Date() } = {}) {
  await sweepAllAutomations(db, now);

  const [sessions, workshops, regs] = await Promise.all([
    db.collection('sessions').find({}).sort({ start_at: -1, id: -1 }).toArray(),
    db.collection('workshops').find({}, { projection: { id: 1, title: 1 } }).toArray(),
    db.collection('registrations').find({}, { projection: { session_id: 1, status: 1 } }).toArray(),
  ]);

  const wsMap = new Map(workshops.map((w) => [w.id, w.title]));
  const regsBySession = new Map();
  for (const r of regs) {
    if (!regsBySession.has(r.session_id)) regsBySession.set(r.session_id, []);
    regsBySession.get(r.session_id).push(r);
  }

  return sessions.map((s) => {
    const counts = summarizeSessionRegistrations(regsBySession.get(s.id) || []);
    const confirmed = counts.confirmed_count;
    const attended = counts.attended_count;
    const noShow = counts.no_show_count;
    const cancelled = counts.cancelled_count;
    const expired = counts.expired_count;
    const waitlisted = counts.waitlisted_count;
    const invited = counts.invited_count;

    const seatHolders = confirmed + attended + noShow;
    const cancelledOrExpired = cancelled + expired;
    const dropOff = cancelled + expired + noShow;
    const attendanceRate =
      seatHolders > 0 ? Number(((attended / seatHolders) * 100).toFixed(1)) : 0;

    return {
      session_id: s.id,
      session_label: s.label,
      workshop_id: s.workshop_id,
      workshop_title: wsMap.get(s.workshop_id) || '',
      start_at: s.start_at,
      end_at: s.end_at,
      location: s.location,
      capacity: s.capacity,
      attendance_finalized: s.attendance_finalized,
      total_registrations: counts.total_registrations,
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

export async function listSessionTypes(db, { includeInactive = false } = {}) {
  const filter = includeInactive ? {} : { active: 1 };
  const rows = await db
    .collection('session_types')
    .find(filter)
    .sort({ id: 1 })
    .toArray();
  return stripMongoIds(rows);
}

export async function createSessionType(db, { name }) {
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
    return await insertDoc(db, 'session_types', { name: clean, active: 1 });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, 'DUPLICATE_SESSION_TYPE', 'Tên ca này đã tồn tại.');
    }
    throw err;
  }
}

export async function updateSessionType(db, { id, name, active }) {
  const existing = await db.collection('session_types').findOne({ id: Number(id) });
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
    await db
      .collection('session_types')
      .updateOne({ id: Number(id) }, { $set: { name: nextName, active: nextActive } });
    return stripMongoId(
      await db.collection('session_types').findOne({ id: Number(id) })
    );
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, 'DUPLICATE_SESSION_TYPE', 'Tên ca này đã tồn tại.');
    }
    throw err;
  }
}

export async function listLocations(db, { includeInactive = false } = {}) {
  const filter = includeInactive ? {} : { active: 1 };
  const rows = await db
    .collection('locations')
    .find(filter)
    .sort({ id: 1 })
    .toArray();
  return stripMongoIds(rows);
}

export async function createLocation(db, { name, capacity_hint = null }) {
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
    return await insertDoc(db, 'locations', {
      name: clean,
      capacity_hint: hint,
      active: 1,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, 'DUPLICATE_LOCATION', 'Địa điểm này đã tồn tại.');
    }
    throw err;
  }
}

export async function updateLocation(db, { id, name, capacity_hint, active }) {
  const existing = await db.collection('locations').findOne({ id: Number(id) });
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
    await db
      .collection('locations')
      .updateOne(
        { id: Number(id) },
        { $set: { name: nextName, capacity_hint: nextHint, active: nextActive } }
      );
    return stripMongoId(
      await db.collection('locations').findOne({ id: Number(id) })
    );
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw new AppError(409, 'DUPLICATE_LOCATION', 'Địa điểm này đã tồn tại.');
    }
    throw err;
  }
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function suggestStudentsForInvite(db, { query = '', sessionId = null } = {}) {
  const cleanQ = String(query || '').trim().toLowerCase();

  let students;
  if (cleanQ) {
    const regex = new RegExp(escapeRegex(cleanQ), 'i');
    const matched = await db
      .collection('users')
      .find(
        {
          role: 'SV',
          $or: [{ email: regex }, { full_name: regex }, { student_code: regex }],
        },
        { projection: { _id: 0, id: 1, full_name: 1, email: 1, student_code: 1 } }
      )
      .toArray();
    matched.sort((a, b) => {
      const aStarts = a.email.toLowerCase().startsWith(cleanQ) ? 0 : 1;
      const bStarts = b.email.toLowerCase().startsWith(cleanQ) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.full_name.localeCompare(b.full_name, 'vi');
    });
    students = matched.slice(0, 8);
  } else {
    students = await db
      .collection('users')
      .find(
        { role: 'SV' },
        { projection: { _id: 0, id: 1, full_name: 1, email: 1, student_code: 1 } }
      )
      .sort({ id: 1 })
      .limit(8)
      .toArray();
  }

  if (!sessionId) {
    return students.map((s) => ({ ...s, session_status: null }));
  }

  const [regRows, emailRows] = await Promise.all([
    db
      .collection('registrations')
      .find(
        { session_id: Number(sessionId), status: { $in: ACTIVE_REG_STATUSES } },
        { projection: { user_id: 1, status: 1 } }
      )
      .toArray(),
    db
      .collection('email_invitations')
      .find(
        { session_id: Number(sessionId), status: { $in: ['SENT', 'ACCEPTED'] } },
        { projection: { email_lower: 1, email: 1, status: 1 } }
      )
      .toArray(),
  ]);

  const regMap = new Map(regRows.map((r) => [r.user_id, r.status]));
  const emailMap = new Map(
    emailRows.map((e) => [e.email_lower || e.email.toLowerCase(), e.status])
  );

  return students.map((s) => ({
    ...s,
    session_status: regMap.get(s.id) || emailMap.get(s.email.toLowerCase()) || null,
  }));
}

async function getHydratedInvitation(db, inviteId, txSession = null) {
  const ei = await db
    .collection('email_invitations')
    .findOne({ id: Number(inviteId) }, txOpts(txSession));
  if (!ei) return null;
  const stu = ei.user_id
    ? await db
        .collection('users')
        .findOne(
          { id: ei.user_id },
          { projection: { full_name: 1, student_code: 1 }, ...txOpts(txSession) }
        )
    : null;
  const reg = ei.registration_id
    ? await db
        .collection('registrations')
        .findOne(
          { id: ei.registration_id },
          { projection: { status: 1, seat_no: 1 }, ...txOpts(txSession) }
        )
    : null;
  return {
    ...stripMongoId(ei),
    full_name: stu?.full_name || null,
    student_code: stu?.student_code ?? null,
    registration_status: reg?.status || null,
    registration_seat_no: reg?.seat_no ?? null,
  };
}

export async function inviteByEmail(
  db,
  { sessionId, email, seatNo = null, actorId, now = new Date() }
) {
  const cleanEmail =
    email !== undefined && email !== null ? String(email).trim().toLowerCase() : '';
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

  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();

    const session = await getSessionWithWorkshopInTx(db, sessionId, txSession);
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

    await sweepSessionExpiredInvitesInTx(db, sessionId, now, txSession);

    const existingEmailInvite = await db
      .collection('email_invitations')
      .findOne({ session_id: Number(sessionId), email_lower: cleanEmail }, txOpts(txSession));

    const targetUser = await db
      .collection('users')
      .findOne(
        { email_lower: cleanEmail },
        { projection: { id: 1, full_name: 1, email: 1, role: 1, student_code: 1 }, ...txOpts(txSession) }
      );

    if (targetUser && targetUser.role !== 'SV') {
      throw new AppError(
        400,
        'NOT_STUDENT_EMAIL',
        'Chỉ có thể gửi lời mời tham dự đến email sinh viên.'
      );
    }

    if (existingEmailInvite) {
      const linkedReg = existingEmailInvite.registration_id
        ? await db
            .collection('registrations')
            .findOne({ id: existingEmailInvite.registration_id }, txOpts(txSession))
        : null;
      const isPendingInvite =
        existingEmailInvite.status === 'SENT' &&
        (!linkedReg || linkedReg.status === 'INVITED');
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

    const guestSet = await getGuestSeatSetInTx(db, sessionId, txSession);
    const usedSeatRows = await db
      .collection('registrations')
      .find(
        { session_id: Number(sessionId), status: { $in: ACTIVE_OCCUPIED_STATUSES } },
        { projection: { seat_no: 1 }, ...txOpts(txSession) }
      )
      .toArray();
    const usedSeats = new Set(usedSeatRows.map((r) => r.seat_no).filter(Boolean));

    const pendingUnlinkedInvites = await db
      .collection('email_invitations')
      .find(
        {
          session_id: Number(sessionId),
          status: 'SENT',
          registration_id: null,
          id: { $ne: existingEmailInvite?.id || 0 },
        },
        { projection: { id: 1, preferred_seat_no: 1 }, ...txOpts(txSession) }
      )
      .toArray();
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
      const existingReg = await db.collection('registrations').findOne(
        {
          user_id: targetUser.id,
          session_id: Number(sessionId),
          status: { $in: ACTIVE_REG_STATUSES },
        },
        txOpts(txSession)
      );

      if (existingReg && existingReg.status !== 'WAITLISTED') {
        throw new AppError(
          409,
          'ALREADY_REGISTERED',
          `${targetUser.full_name} (${cleanEmail}) đã có chỗ hoặc đang được mời trong ca này.`
        );
      }

      await checkScheduleConflictInTx(db, { userId: targetUser.id, session, txSession });

      if (!assignedSeatNo) {
        assignedSeatNo = await getNextAvailableSeatNoInTx(
          db,
          sessionId,
          session.capacity,
          requestedSeatNo,
          guestSet,
          txSession
        );
      }

      if (existingReg && existingReg.status === 'WAITLISTED') {
        registrationId = existingReg.id;
        await db.collection('registrations').updateOne(
          { id: registrationId },
          {
            $set: {
              status: 'INVITED',
              waitlist_no: null,
              seat_no: assignedSeatNo,
              invited_at: nowIso,
              invite_expires_at: deadlineIso,
              updated_at: nowIso,
            },
          },
          txOpts(txSession)
        );
        await insertHistoryInTx(db, txSession, {
          registration_id: registrationId,
          session_id: Number(sessionId),
          user_id: targetUser.id,
          old_status: 'WAITLISTED',
          new_status: 'INVITED',
          actor_id: actorId,
          actor_type: 'BTC',
          reason: 'Ban tổ chức gửi lời mời qua email',
          created_at: nowIso,
        });
        await resequenceWaitlistInTx(db, sessionId, nowIso, txSession);
      } else {
        const regDoc = await insertDoc(
          db,
          'registrations',
          {
            user_id: targetUser.id,
            session_id: Number(sessionId),
            status: 'INVITED',
            waitlist_no: null,
            seat_no: assignedSeatNo,
            invite_expires_at: deadlineIso,
            invited_at: nowIso,
            confirmed_at: null,
            attended_at: null,
            cancelled_at: null,
            created_at: nowIso,
            updated_at: nowIso,
          },
          txSession
        );
        registrationId = regDoc.id;
        await insertHistoryInTx(db, txSession, {
          registration_id: registrationId,
          session_id: Number(sessionId),
          user_id: targetUser.id,
          old_status: null,
          new_status: 'INVITED',
          actor_id: actorId,
          actor_type: 'BTC',
          reason: 'Ban tổ chức gửi lời mời qua email',
          created_at: nowIso,
        });
      }

      const cols = session.seat_cols || getDefaultGridCols(session.capacity);
      const seatLabel = assignedSeatNo ? formatSeatCode(assignedSeatNo, cols) : null;
      await insertNotificationInTx(db, txSession, {
        user_id: targetUser.id,
        session_id: Number(sessionId),
        registration_id: registrationId,
        type: 'WAITLIST_INVITED',
        title: 'Lời mời tham dự workshop qua email',
        message: `Ban tổ chức mời bạn tham dự "${session.label}" (${session.workshop_title})${seatLabel ? ` tại ghế ${seatLabel}` : ''}. Vui lòng xác nhận trước ${formatViDateTime(deadlineIso)}.`,
        created_at: nowIso,
      });
    }

    let invitationId;
    if (existingEmailInvite) {
      await db.collection('email_invitations').updateOne(
        { id: existingEmailInvite.id },
        {
          $set: {
            user_id: targetUser?.id || null,
            registration_id: registrationId,
            preferred_seat_no: assignedSeatNo,
            status: 'SENT',
            invited_by: actorId,
            created_at: nowIso,
          },
        },
        txOpts(txSession)
      );
      invitationId = existingEmailInvite.id;
    } else {
      const invDoc = await insertDoc(
        db,
        'email_invitations',
        {
          session_id: Number(sessionId),
          email: cleanEmail,
          email_lower: cleanEmail,
          user_id: targetUser?.id || null,
          registration_id: registrationId,
          preferred_seat_no: assignedSeatNo,
          status: 'SENT',
          invited_by: actorId,
          created_at: nowIso,
        },
        txSession
      );
      invitationId = invDoc.id;
    }

    const invitation = await getHydratedInvitation(db, invitationId, txSession);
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
  return withSessionTransaction(db, sessionId, async (txSession) => {
    const nowIso = now.toISOString();
    const inv = await db
      .collection('email_invitations')
      .findOne({ id: Number(inviteId), session_id: Number(sessionId) }, txOpts(txSession));

    if (!inv) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Không tìm thấy lời mời cần thu hồi.');
    }

    if (inv.registration_id) {
      const reg = await db
        .collection('registrations')
        .findOne({ id: inv.registration_id }, txOpts(txSession));
      if (reg) {
        if (['CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(reg.status)) {
          throw new AppError(
            409,
            'INVITE_ALREADY_ACCEPTED',
            'Sinh viên đã xác nhận chỗ, không thể thu hồi lời mời.'
          );
        }
        if (reg.status === 'INVITED') {
          await db.collection('registrations').updateOne(
            { id: reg.id },
            {
              $set: {
                status: 'CANCELLED',
                seat_no: null,
                invite_expires_at: null,
                cancelled_at: nowIso,
                updated_at: nowIso,
              },
            },
            txOpts(txSession)
          );
          await insertHistoryInTx(db, txSession, {
            registration_id: reg.id,
            session_id: Number(sessionId),
            user_id: reg.user_id,
            old_status: 'INVITED',
            new_status: 'CANCELLED',
            actor_id: actorId,
            actor_type: 'BTC',
            reason: 'Ban tổ chức thu hồi lời mời qua email',
            created_at: nowIso,
          });
          await promoteWaitlistInTx(db, sessionId, now, txSession);
        }
      }
    }

    await db
      .collection('email_invitations')
      .updateOne(
        { id: Number(inviteId) },
        { $set: { status: 'CANCELLED' } },
        txOpts(txSession)
      );

    const updated = await getHydratedInvitation(db, inviteId, txSession);
    return { invitation: updated };
  });
}

export async function linkPendingEmailInvitationsForUser(
  db,
  { userId, email, now = new Date() }
) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return 0;

  const pending = await db
    .collection('email_invitations')
    .find({ email_lower: cleanEmail, user_id: null, status: 'SENT' })
    .toArray();

  let linked = 0;
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  for (const item of pending) {
    const sess = await getSessionWithWorkshopInTx(db, item.session_id);
    if (!sess || sess.workshop_status !== 'PUBLISHED' || nowMs >= new Date(sess.end_at).getTime()) {
      continue;
    }

    await withSessionTransaction(db, item.session_id, async (txSession) => {
      const guestSet = await getGuestSeatSetInTx(db, item.session_id, txSession);
      const occupiedCount = await db
        .collection('registrations')
        .countDocuments(
          { session_id: item.session_id, status: { $in: ACTIVE_OCCUPIED_STATUSES } },
          txOpts(txSession)
        );
      if (sess.capacity - guestSet.size - occupiedCount <= 0) return;

      const seatNo = await getNextAvailableSeatNoInTx(
        db,
        item.session_id,
        sess.capacity,
        item.preferred_seat_no || null,
        guestSet,
        txSession
      );
      if (!seatNo) return;

      const windowMs = (sess.invite_window_minutes || 1440) * 60 * 1000;
      const startMs = new Date(sess.start_at).getTime();
      const endMs = new Date(sess.end_at).getTime();
      const cutoffMs = startMs > nowMs ? startMs : endMs;
      const deadlineIso = new Date(Math.min(nowMs + windowMs, cutoffMs)).toISOString();

      const regDoc = await insertDoc(
        db,
        'registrations',
        {
          user_id: Number(userId),
          session_id: item.session_id,
          status: 'INVITED',
          waitlist_no: null,
          seat_no: seatNo,
          invite_expires_at: deadlineIso,
          invited_at: nowIso,
          confirmed_at: null,
          attended_at: null,
          cancelled_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        },
        txSession
      );

      await db.collection('email_invitations').updateOne(
        { id: item.id },
        { $set: { user_id: Number(userId), registration_id: regDoc.id } },
        txOpts(txSession)
      );

      await insertNotificationInTx(db, txSession, {
        user_id: Number(userId),
        session_id: item.session_id,
        registration_id: regDoc.id,
        type: 'WAITLIST_INVITED',
        title: 'Lời mời tham dự workshop qua email',
        message: `Ban tổ chức mời bạn tham dự "${sess.label}" (${sess.workshop_title}). Vui lòng xác nhận trước ${formatViDateTime(deadlineIso)}.`,
        created_at: nowIso,
      });

      linked += 1;
    });
  }

  return linked;
}
