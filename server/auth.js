import crypto from 'node:crypto';

const JWT_SECRET =
  process.env.JWT_SECRET || 'workshophub-production-secret-key-2026';
const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const keyBuffer = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuffer.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuffer, derived);
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input) {
  const padLength = (4 - (input.length % 4)) % 4;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLength);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function signToken(payload) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body = {
    ...payload,
    iat: nowSec,
    exp: nowSec + TOKEN_TTL_SECONDS,
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedBody = base64UrlEncode(JSON.stringify(body));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${encodedHeader}.${encodedBody}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${encodedHeader}.${encodedBody}.${signature}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedBody, signature] = parts;

  const expectedSig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${encodedHeader}.${encodedBody}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encodedBody));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

export function createAuthMiddleware(db) {
  const requireAuth = async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (!token) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Vui lòng đăng nhập để tiếp tục.',
        });
      }

      const decoded = verifyToken(token);
      if (!decoded || !decoded.sub) {
        return res.status(401).json({
          error: 'INVALID_TOKEN',
          message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
        });
      }

      const user = await db.collection('users').findOne(
        { id: Number(decoded.sub) },
        {
          projection: {
            _id: 0,
            id: 1,
            full_name: 1,
            email: 1,
            role: 1,
            student_code: 1,
          },
        }
      );

      if (!user) {
        return res.status(401).json({
          error: 'USER_NOT_FOUND',
          message: 'Tài khoản không tồn tại.',
        });
      }

      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };

  const requireRole = (...allowedRoles) => {
    return (req, res, next) => {
      if (!req.user) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Vui lòng đăng nhập.',
        });
      }
      if (!allowedRoles.includes(req.user.role)) {
        return res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Bạn không có quyền truy cập chức năng này.',
        });
      }
      next();
    };
  };

  return { requireAuth, requireRole };
}
