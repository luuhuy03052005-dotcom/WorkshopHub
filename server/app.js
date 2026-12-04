import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { getNextSeq, stripMongoId, stripMongoIds } from './db.js';
import {
  createAuthMiddleware,
  hashPassword,
  signToken,
  verifyPassword,
} from './auth.js';
import {
  AppError,
  addGuestSeat,
  cancelRegistration,
  confirmInvite,
  createLocation,
  createSession,
  createSessionType,
  createWorkshop,
  declineInvite,
  deleteSession,
  deleteWorkshop,
  finalizeSessionAttendance,
  getAllSessionsStatistics,
  getSessionDetailForBtc,
  getSessionSeats,
  inviteByEmail,
  linkPendingEmailInvitationsForUser,
  listLocations,
  listMyRegistrations,
  listSessionTypes,
  listWorkshopsWithSessions,
  markAttendance,
  registerForSession,
  removeGuestSeat,
  revokeEmailInvitation,
  suggestStudentsForInvite,
  sweepAllAutomations,
  updateLocation,
  updateSession,
  updateSessionType,
  updateWorkshop,
} from './services/workshopService.js';

export function createApp({ db, getNow = () => new Date() }) {
  const app = express();
  const { requireAuth, requireRole } = createAuthMiddleware(db);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const asyncHandler = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, server_time: getNow().toISOString() });
  });

  const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  const FULL_NAME_LETTER_REGEX = /\p{L}/u;
  const FULL_NAME_ALLOWED_REGEX = /^[\p{L}\s'.-]+$/u;
  const STUDENT_CODE_REGEX = /^[A-Za-z0-9_-]{4,20}$/;

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const { email, password } = req.body || {};
      const cleanEmail = email !== undefined && email !== null ? String(email).trim() : '';
      const rawPassword = password !== undefined && password !== null ? String(password) : '';

      if (!cleanEmail || !rawPassword) {
        throw new AppError(400, 'MISSING_CREDENTIALS', 'Vui lòng nhập email và mật khẩu.');
      }
      if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.includes('..') || cleanEmail.length > 254) {
        throw new AppError(400, 'INVALID_EMAIL', 'Địa chỉ email không đúng định dạng.');
      }

      const user = await db
        .collection('users')
        .findOne({ email_lower: cleanEmail.toLowerCase() });

      if (!user || !verifyPassword(rawPassword, user.password_hash)) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email hoặc mật khẩu không chính xác.');
      }

      await sweepAllAutomations(db, getNow());

      const token = signToken({
        sub: user.id,
        email: user.email,
        role: user.role,
        full_name: user.full_name,
      });

      res.json({
        token,
        user: {
          id: user.id,
          full_name: user.full_name,
          email: user.email,
          role: user.role,
          student_code: user.student_code,
        },
      });
    })
  );

  app.post(
    '/api/auth/register',
    asyncHandler(async (req, res) => {
      const { full_name, email, password, student_code } = req.body || {};
      const cleanName =
        full_name !== undefined && full_name !== null
          ? String(full_name).trim().replace(/\s+/g, ' ')
          : '';
      const normalizedEmail =
        email !== undefined && email !== null ? String(email).trim().toLowerCase() : '';
      const rawPassword = password !== undefined && password !== null ? String(password) : '';
      const cleanCode =
        student_code !== undefined && student_code !== null
          ? String(student_code).trim().toUpperCase()
          : '';

      if (
        !cleanName ||
        cleanName.length < 2 ||
        cleanName.length > 100 ||
        !FULL_NAME_LETTER_REGEX.test(cleanName) ||
        !FULL_NAME_ALLOWED_REGEX.test(cleanName)
      ) {
        throw new AppError(
          400,
          'INVALID_NAME',
          'Họ và tên phải từ 2–100 ký tự, chỉ gồm chữ cái và khoảng trắng (không chứa số hoặc ký tự đặc biệt).'
        );
      }
      if (
        !cleanCode ||
        !STUDENT_CODE_REGEX.test(cleanCode) ||
        !/\d/.test(cleanCode)
      ) {
        throw new AppError(
          400,
          'INVALID_STUDENT_CODE',
          'Mã số sinh viên phải gồm 4–20 ký tự chữ/số và có ít nhất 1 chữ số (VD: SE000000).'
        );
      }
      if (
        !normalizedEmail ||
        normalizedEmail.length > 254 ||
        normalizedEmail.includes('..') ||
        !EMAIL_REGEX.test(normalizedEmail)
      ) {
        throw new AppError(400, 'INVALID_EMAIL', 'Địa chỉ email không hợp lệ.');
      }
      if (
        !rawPassword ||
        rawPassword.length < 6 ||
        rawPassword.length > 128 ||
        /\s/.test(rawPassword)
      ) {
        throw new AppError(
          400,
          'WEAK_PASSWORD',
          'Mật khẩu phải từ 6–128 ký tự và không chứa khoảng trắng.'
        );
      }

      const existing = await db
        .collection('users')
        .findOne({ email_lower: normalizedEmail }, { projection: { id: 1 } });
      if (existing) {
        throw new AppError(409, 'EMAIL_EXISTS', 'Email này đã được đăng ký.');
      }

      const nowIso = getNow().toISOString();
      const hash = hashPassword(rawPassword);

      const userId = await getNextSeq(db, 'users');
      await db.collection('users').insertOne({
        id: userId,
        full_name: cleanName,
        email: normalizedEmail,
        email_lower: normalizedEmail,
        password_hash: hash,
        role: 'SV',
        student_code: cleanCode,
        created_at: nowIso,
      });
      await linkPendingEmailInvitationsForUser(db, {
        userId,
        email: normalizedEmail,
        now: getNow(),
      });
      const token = signToken({
        sub: userId,
        email: normalizedEmail,
        role: 'SV',
        full_name: cleanName,
      });

      res.status(201).json({
        token,
        user: {
          id: userId,
          full_name: cleanName,
          email: normalizedEmail,
          role: 'SV',
          student_code: cleanCode,
        },
      });
    })
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      await sweepAllAutomations(db, getNow());
      const unreadCount = await db
        .collection('notifications')
        .countDocuments({ user_id: req.user.id, is_read: 0 });

      res.json({
        user: req.user,
        unread_notifications: unreadCount,
        server_time: getNow().toISOString(),
      });
    })
  );

  app.get(
    '/api/session-types',
    requireAuth,
    asyncHandler(async (req, res) => {
      const includeInactive = req.user.role === 'BTC' && req.query.all === '1';
      res.json({ session_types: await listSessionTypes(db, { includeInactive }) });
    })
  );

  app.post(
    '/api/session-types',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const created = await createSessionType(db, { name: req.body?.name });
      res.status(201).json({ session_type: created });
    })
  );

  app.patch(
    '/api/session-types/:id',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, 'INVALID_ID', 'Mã loại ca không hợp lệ.');
      }
      const updated = await updateSessionType(db, {
        id,
        name: req.body?.name,
        active: req.body?.active,
      });
      res.json({ session_type: updated });
    })
  );

  app.get(
    '/api/locations',
    requireAuth,
    asyncHandler(async (req, res) => {
      const includeInactive = req.user.role === 'BTC' && req.query.all === '1';
      res.json({ locations: await listLocations(db, { includeInactive }) });
    })
  );

  app.post(
    '/api/locations',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const created = await createLocation(db, {
        name: req.body?.name,
        capacity_hint: req.body?.capacity_hint,
      });
      res.status(201).json({ location: created });
    })
  );

  app.patch(
    '/api/locations/:id',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        throw new AppError(400, 'INVALID_ID', 'Mã địa điểm không hợp lệ.');
      }
      const updated = await updateLocation(db, {
        id,
        name: req.body?.name,
        capacity_hint: req.body?.capacity_hint,
        active: req.body?.active,
      });
      res.json({ location: updated });
    })
  );

  app.get(
    '/api/workshops',
    requireAuth,
    asyncHandler(async (req, res) => {
      const workshops = await listWorkshopsWithSessions(db, {
        userId: req.user.role === 'SV' ? req.user.id : null,
        now: getNow(),
      });
      res.json({ workshops, server_time: getNow().toISOString() });
    })
  );

  app.get(
    '/api/sessions/:sessionId/seats',
    requireAuth,
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const result = await getSessionSeats(db, {
        sessionId,
        userId: req.user.id,
        now: getNow(),
      });
      res.json({ ...result, server_time: getNow().toISOString() });
    })
  );

  app.post(
    '/api/sessions/:sessionId/register',
    requireAuth,
    requireRole('SV'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }

      const rawSeat = req.body?.seat_no;
      const preferredSeatNo =
        rawSeat !== undefined && rawSeat !== null ? Number(rawSeat) : null;

      const result = await registerForSession(db, {
        userId: req.user.id,
        sessionId,
        preferredSeatNo,
        now: getNow(),
      });

      res.status(201).json(result);
    })
  );

  app.get(
    '/api/my-registrations',
    requireAuth,
    requireRole('SV'),
    asyncHandler(async (req, res) => {
      const registrations = await listMyRegistrations(db, {
        userId: req.user.id,
        now: getNow(),
      });
      res.json({ registrations, server_time: getNow().toISOString() });
    })
  );

  const handleCancel = asyncHandler(async (req, res) => {
    const registrationId = Number(req.params.registrationId);
    if (!Number.isInteger(registrationId) || registrationId <= 0) {
      throw new AppError(400, 'INVALID_REGISTRATION_ID', 'Mã đăng ký không hợp lệ.');
    }
    const result = await cancelRegistration(db, {
      registrationId,
      userId: req.user.id,
      now: getNow(),
    });
    res.json(result);
  });

  app.post(
    '/api/registrations/:registrationId/cancel',
    requireAuth,
    requireRole('SV'),
    handleCancel
  );
  app.delete(
    '/api/registrations/:registrationId',
    requireAuth,
    requireRole('SV'),
    handleCancel
  );

  app.post(
    '/api/registrations/:registrationId/confirm',
    requireAuth,
    requireRole('SV'),
    asyncHandler(async (req, res) => {
      const registrationId = Number(req.params.registrationId);
      if (!Number.isInteger(registrationId) || registrationId <= 0) {
        throw new AppError(400, 'INVALID_REGISTRATION_ID', 'Mã đăng ký không hợp lệ.');
      }
      const rawSeat = req.body?.seat_no;
      const seatNo =
        rawSeat !== undefined && rawSeat !== null ? Number(rawSeat) : null;
      const result = await confirmInvite(db, {
        registrationId,
        userId: req.user.id,
        seatNo,
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.post(
    '/api/registrations/:registrationId/decline',
    requireAuth,
    requireRole('SV'),
    asyncHandler(async (req, res) => {
      const registrationId = Number(req.params.registrationId);
      if (!Number.isInteger(registrationId) || registrationId <= 0) {
        throw new AppError(400, 'INVALID_REGISTRATION_ID', 'Mã đăng ký không hợp lệ.');
      }
      const result = await declineInvite(db, {
        registrationId,
        userId: req.user.id,
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.post(
    '/api/workshops',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const { title, description, speaker, status, sessions } = req.body || {};
      const created = await createWorkshop(db, {
        actorId: req.user.id,
        title,
        description,
        speaker,
        status,
        sessions,
        now: getNow(),
      });
      res.status(201).json({ workshop: created });
    })
  );

  app.patch(
    '/api/workshops/:workshopId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const workshopId = Number(req.params.workshopId);
      if (!Number.isInteger(workshopId) || workshopId <= 0) {
        throw new AppError(400, 'INVALID_WORKSHOP_ID', 'Mã workshop không hợp lệ.');
      }
      const { title, description, speaker, status } = req.body || {};
      const updated = await updateWorkshop(db, {
        workshopId,
        title,
        description,
        speaker,
        status,
        now: getNow(),
      });
      res.json({ workshop: updated });
    })
  );

  app.delete(
    '/api/workshops/:workshopId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const workshopId = Number(req.params.workshopId);
      if (!Number.isInteger(workshopId) || workshopId <= 0) {
        throw new AppError(400, 'INVALID_WORKSHOP_ID', 'Mã workshop không hợp lệ.');
      }
      const result = await deleteWorkshop(db, { workshopId, now: getNow() });
      res.json(result);
    })
  );

  app.delete(
    '/api/sessions/:sessionId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const result = await deleteSession(db, { sessionId, now: getNow() });
      res.json(result);
    })
  );

  app.post(
    '/api/workshops/:workshopId/sessions',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const workshopId = Number(req.params.workshopId);
      if (!Number.isInteger(workshopId) || workshopId <= 0) {
        throw new AppError(400, 'INVALID_WORKSHOP_ID', 'Mã workshop không hợp lệ.');
      }
      const session = await createSession(db, {
        workshopId,
        payload: req.body || {},
        now: getNow(),
      });
      res.status(201).json({ session });
    })
  );

  app.patch(
    '/api/sessions/:sessionId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const result = await updateSession(db, {
        sessionId,
        actorId: req.user.id,
        patch: req.body || {},
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.get(
    '/api/btc/sessions/:sessionId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const detail = await getSessionDetailForBtc(db, {
        sessionId,
        now: getNow(),
      });
      res.json({ ...detail, server_time: getNow().toISOString() });
    })
  );

  app.get(
    '/api/btc/users/suggest',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const q = req.query.q || '';
      const sessionId = req.query.sessionId ? Number(req.query.sessionId) : null;
      const students = await suggestStudentsForInvite(db, {
        query: q,
        sessionId: Number.isInteger(sessionId) && sessionId > 0 ? sessionId : null,
      });
      res.json({ students });
    })
  );

  app.post(
    '/api/btc/sessions/:sessionId/invite-email',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const result = await inviteByEmail(db, {
        sessionId,
        email: req.body?.email,
        seatNo: req.body?.seat_no ?? null,
        actorId: req.user.id,
        now: getNow(),
      });
      res.status(201).json(result);
    })
  );

  app.delete(
    '/api/btc/sessions/:sessionId/invite-email/:inviteId',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      const inviteId = Number(req.params.inviteId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      if (!Number.isInteger(inviteId) || inviteId <= 0) {
        throw new AppError(400, 'INVALID_INVITE_ID', 'Mã lời mời không hợp lệ.');
      }
      const result = await revokeEmailInvitation(db, {
        sessionId,
        inviteId,
        actorId: req.user.id,
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.post(
    '/api/btc/sessions/:sessionId/guest-seats',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const guestSeat = await addGuestSeat(db, {
        sessionId,
        seatNo: req.body?.seat_no,
        guestName: req.body?.guest_name,
        note: req.body?.note,
        actorId: req.user.id,
        now: getNow(),
      });
      res.status(201).json({ guest_seat: guestSeat });
    })
  );

  app.delete(
    '/api/btc/sessions/:sessionId/guest-seats/:seatNo',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      const seatNo = Number(req.params.seatNo);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      if (!Number.isInteger(seatNo) || seatNo <= 0) {
        throw new AppError(400, 'INVALID_SEAT', 'Số ghế không hợp lệ.');
      }
      const result = await removeGuestSeat(db, {
        sessionId,
        seatNo,
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.post(
    '/api/btc/sessions/:sessionId/attendance',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      const registrationId = Number(req.body?.registration_id);
      const status = req.body?.status;

      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      if (!Number.isInteger(registrationId) || registrationId <= 0) {
        throw new AppError(400, 'INVALID_REGISTRATION_ID', 'Mã đăng ký không hợp lệ.');
      }

      const updated = await markAttendance(db, {
        sessionId,
        registrationId,
        status,
        actorId: req.user.id,
        now: getNow(),
      });

      res.json({ registration: updated });
    })
  );

  app.post(
    '/api/btc/sessions/:sessionId/finalize-attendance',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        throw new AppError(400, 'INVALID_SESSION_ID', 'Mã ca không hợp lệ.');
      }
      const result = await finalizeSessionAttendance(db, {
        sessionId,
        actorId: req.user.id,
        now: getNow(),
      });
      res.json(result);
    })
  );

  app.get(
    '/api/btc/statistics',
    requireAuth,
    requireRole('BTC'),
    asyncHandler(async (req, res) => {
      const stats = await getAllSessionsStatistics(db, { now: getNow() });
      res.json({ sessions: stats, server_time: getNow().toISOString() });
    })
  );

  app.get(
    '/api/notifications',
    requireAuth,
    asyncHandler(async (req, res) => {
      await sweepAllAutomations(db, getNow());
      const itemsRaw = await db
        .collection('notifications')
        .find({ user_id: req.user.id })
        .sort({ created_at: -1, id: -1 })
        .limit(100)
        .toArray();
      const items = stripMongoIds(itemsRaw);

      const unreadCount = items.reduce((acc, item) => acc + (item.is_read === 0 ? 1 : 0), 0);
      res.json({ unread_count: unreadCount, notifications: items });
    })
  );

  app.post(
    '/api/notifications/:id/read',
    requireAuth,
    asyncHandler(async (req, res) => {
      const notifId = Number(req.params.id);
      await db
        .collection('notifications')
        .updateOne({ id: notifId, user_id: req.user.id }, { $set: { is_read: 1 } });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/notifications/read-all',
    requireAuth,
    asyncHandler(async (req, res) => {
      await db
        .collection('notifications')
        .updateMany({ user_id: req.user.id }, { $set: { is_read: 1 } });
      res.json({ ok: true });
    })
  );

  if (!process.env.VERCEL) {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) return next();
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.use((err, req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
      });
    }

    const msg = String(err?.message || '');
    if (err?.code === 11000 || msg.includes('uq_session_seat_active')) {
      if (msg.includes('uq_session_seat_active')) {
        return res.status(409).json({
          error: 'SEAT_TAKEN',
          message: 'Ghế đã có người chọn.',
        });
      }
      if (msg.includes('idx_reg_active_user_session')) {
        return res.status(409).json({
          error: 'ALREADY_REGISTERED',
          message: 'Bạn đã đăng ký ca này rồi.',
        });
      }
    }
    if (msg.includes('OVER_CAPACITY')) {
      return res.status(409).json({
        error: 'OVER_CAPACITY',
        message: 'Ca đã đủ số lượng đăng ký.',
      });
    }
    if (msg.includes('CAPACITY_BELOW_OCCUPIED')) {
      return res.status(400).json({
        error: 'CAPACITY_BELOW_OCCUPIED',
        message: 'Không thể giảm sức chứa xuống dưới số chỗ đang giữ.',
      });
    }

    console.error('[API Error]', err);
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại.',
    });
  });

  return app;
}
