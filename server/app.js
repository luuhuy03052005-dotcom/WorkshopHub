import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import {
  createAuthMiddleware,
  hashPassword,
  signToken,
  verifyPassword,
} from './auth.js';
import {
  AppError,
  cancelRegistration,
  confirmInvite,
  createSession,
  createWorkshop,
  declineInvite,
  deleteSession,
  deleteWorkshop,
  finalizeSessionAttendance,
  getAllSessionsStatistics,
  getSessionDetailForBtc,
  listMyRegistrations,
  listWorkshopsWithSessions,
  markAttendance,
  registerForSession,
  sweepAllAutomations,
  updateSession,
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

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const { email, password } = req.body || {};
      if (!email || !password) {
        throw new AppError(400, 'MISSING_CREDENTIALS', 'Vui lòng nhập email và mật khẩu.');
      }

      const user = db
        .prepare('SELECT * FROM users WHERE email = ?')
        .get(String(email).trim());

      if (!user || !verifyPassword(String(password), user.password_hash)) {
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

      if (!full_name || !String(full_name).trim()) {
        throw new AppError(400, 'INVALID_NAME', 'Vui lòng nhập họ và tên.');
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
        throw new AppError(400, 'INVALID_EMAIL', 'Địa chỉ email không hợp lệ.');
      }
      if (!password || String(password).length < 6) {
        throw new AppError(
          400,
          'WEAK_PASSWORD',
          'Mật khẩu phải có ít nhất 6 ký tự.'
        );
      }

      const normalizedEmail = String(email).trim().toLowerCase();
      const existing = db
        .prepare('SELECT id FROM users WHERE email = ?')
        .get(normalizedEmail);
      if (existing) {
        throw new AppError(409, 'EMAIL_EXISTS', 'Email này đã được đăng ký.');
      }

      const nowIso = getNow().toISOString();
      const hash = hashPassword(String(password));
      const cleanName = String(full_name).trim();
      const cleanCode = student_code ? String(student_code).trim() : null;

      const result = db
        .prepare(
          `INSERT INTO users (full_name, email, password_hash, role, student_code, created_at)
           VALUES (?, ?, ?, 'SV', ?, ?)`
        )
        .run(cleanName, normalizedEmail, hash, cleanCode, nowIso);

      const userId = Number(result.lastInsertRowid);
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
      const unreadCount = db
        .prepare(
          'SELECT COUNT(*) as cnt FROM notifications WHERE user_id = ? AND is_read = 0'
        )
        .get(req.user.id).cnt;

      res.json({
        user: req.user,
        unread_notifications: unreadCount,
        server_time: getNow().toISOString(),
      });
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
      const result = await confirmInvite(db, {
        registrationId,
        userId: req.user.id,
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
      const { title, description, speaker, sessions } = req.body || {};
      const created = createWorkshop(db, {
        actorId: req.user.id,
        title,
        description,
        speaker,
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
      const { title, description, speaker } = req.body || {};
      const updated = updateWorkshop(db, {
        workshopId,
        title,
        description,
        speaker,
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
      const result = deleteWorkshop(db, { workshopId });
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
      const result = await deleteSession(db, { sessionId });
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
      const session = createSession(db, {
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
      const items = db
        .prepare(
          `SELECT *
           FROM notifications
           WHERE user_id = ?
           ORDER BY created_at DESC, id DESC
           LIMIT 100`
        )
        .all(req.user.id);

      const unreadCount = items.reduce((acc, item) => acc + (item.is_read === 0 ? 1 : 0), 0);
      res.json({ unread_count: unreadCount, notifications: items });
    })
  );

  app.post(
    '/api/notifications/:id/read',
    requireAuth,
    asyncHandler(async (req, res) => {
      const notifId = Number(req.params.id);
      db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(
        notifId,
        req.user.id
      );
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/notifications/read-all',
    requireAuth,
    asyncHandler(async (req, res) => {
      db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(
        req.user.id
      );
      res.json({ ok: true });
    })
  );

  const distPath = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.use((err, req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
      });
    }

    const msg = String(err?.message || '');
    if (msg.includes('idx_reg_active_user_session') || msg.includes('UNIQUE constraint failed')) {
      return res.status(409).json({
        error: 'ALREADY_REGISTERED',
        message: 'Bạn đã đăng ký ca này rồi.',
      });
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
