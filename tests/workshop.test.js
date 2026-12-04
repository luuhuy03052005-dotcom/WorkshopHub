import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { connectDatabase, getNextSeq } from '../server/db.js';
import { hashPassword, signToken } from '../server/auth.js';
import { createApp } from '../server/app.js';
import { createAutomationScheduler } from '../server/scheduler.js';

const TYPE_1 = 'Ca 1 — Sáng Thứ Bảy';
const TYPE_2 = 'Ca 2 — Chiều Thứ Bảy';
const LOC_1 = 'Phòng B1-201';
const LOC_2 = 'Phòng Seminar C4-201';

/**
 * Spin up an isolated MongoDB database + Express HTTP server with controllable clock.
 */
async function setupTestHarness(mongoUri, dbName, initialTimeIso = '2026-12-01T08:00:00.000Z') {
  let currentNow = new Date(initialTimeIso);
  const getNow = () => new Date(currentNow.getTime());
  const advanceMinutes = (mins) => {
    currentNow = new Date(currentNow.getTime() + mins * 60 * 1000);
    return getNow();
  };

  const db = await connectDatabase({ uri: mongoUri, dbName });
  const app = createApp({ db, getNow });
  const scheduler = createAutomationScheduler(db, { intervalMs: 60_000, getNow });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const pwdHash = hashPassword('password123');

  async function createUser({ name, email, role = 'SV', code = null }) {
    const id = await getNextSeq(db, 'users');
    await db.collection('users').insertOne({
      id,
      full_name: name,
      email,
      email_lower: email.toLowerCase(),
      password_hash: pwdHash,
      role,
      student_code: code,
      created_at: getNow().toISOString(),
    });
    const token = signToken({ sub: id, email, role, full_name: name });
    return { id, name, email, role, token };
  }

  async function api(path, { method = 'GET', token = null, body = undefined } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  async function close() {
    scheduler.stop();
    await new Promise((resolve) => server.close(resolve));
    await db.dropDatabase().catch(() => {});
    await db.close();
  }

  return { db, baseUrl, api, createUser, getNow, advanceMinutes, scheduler, close };
}

describe('Hệ thống điều phối đăng ký Workshop (PRD & Design Spec)', () => {
  let replSet = null;
  let mongoUri = process.env.TEST_MONGODB_URI || '';
  let testSeq = 0;
  let ctx;

  before(async () => {
    if (!mongoUri) {
      replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      mongoUri = replSet.getUri();
    }
  });

  after(async () => {
    if (replSet) {
      await replSet.stop();
    }
  });

  beforeEach(async () => {
    testSeq += 1;
    const dbName = `ws_test_${crypto.randomUUID().slice(0, 8)}_${testSeq}`;
    ctx = await setupTestHarness(mongoUri, dbName, '2026-12-01T08:00:00.000Z');
  });

  afterEach(async () => {
    if (ctx) await ctx.close();
  });

  it('F01 & NFR03: Phân quyền chặt chẽ phía server giữa Sinh viên (SV) và Ban tổ chức (BTC)', async () => {
    const btc = await ctx.createUser({ name: 'BTC Admin', email: 'btc@test.vn', role: 'BTC' });
    const sv = await ctx.createUser({ name: 'Sinh Viên 1', email: 'sv1@test.vn', role: 'SV' });

    const unauth = await ctx.api('/api/workshops');
    assert.equal(unauth.status, 401);

    const svCreateWs = await ctx.api('/api/workshops', {
      method: 'POST',
      token: sv.token,
      body: { title: 'WS', description: 'Mô tả', speaker: 'Diễn giả' },
    });
    assert.equal(svCreateWs.status, 403);

    const btcCreateWs = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Kiến trúc',
        description: 'Nội dung chi tiết',
        speaker: 'TS. Nguyễn An',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-02T08:00:00.000Z',
            start_at: '2026-12-02T09:00:00.000Z',
            end_at: '2026-12-02T11:00:00.000Z',
          },
        ],
      },
    });
    assert.equal(btcCreateWs.status, 201);
    const sessionId = btcCreateWs.data.workshop.sessions[0].id;

    const svBtcRoster = await ctx.api(`/api/btc/sessions/${sessionId}`, { token: sv.token });
    assert.equal(svBtcRoster.status, 403);
    const svBtcStats = await ctx.api('/api/btc/statistics', { token: sv.token });
    assert.equal(svBtcStats.status, 403);

    const btcRegister = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: btc.token,
    });
    assert.equal(btcRegister.status, 403);
  });

  it('Spec §7 (1-4, 13): Kiểm tra ràng buộc capacity>=20, duration>=120m, speaker có chữ, seat_rows*cols>=cap, dropdown lookups', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv = await ctx.createUser({ name: 'SV', email: 'sv@test.vn', role: 'SV' });

    // Người trình bày chỉ gồm số/ký tự -> 400 INVALID_SPEAKER
    const badSpeaker = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Kiểm thử',
        description: 'Nội dung kiểm thử đầy đủ',
        speaker: '12345---',
      },
    });
    assert.equal(badSpeaker.status, 400);
    assert.equal(badSpeaker.data.error, 'INVALID_SPEAKER');

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Kiểm thử',
        description: 'Nội dung kiểm thử đầy đủ',
        speaker: 'TS. Trần Ánh',
      },
    });
    assert.equal(wsRes.status, 201);
    const wsId = wsRes.data.workshop.id;

    // 1. Sức chứa 19 (< 20) -> 400 INVALID_CAPACITY
    const badCap = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: TYPE_1,
        location: LOC_1,
        capacity: 19,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(badCap.status, 400);
    assert.equal(badCap.data.error, 'INVALID_CAPACITY');

    // 2. Thời lượng 119 phút (< 120 phút) -> 400 DURATION_TOO_SHORT
    const badDur = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: TYPE_1,
        location: LOC_1,
        capacity: 20,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T10:59:00.000Z',
      },
    });
    assert.equal(badDur.status, 400);
    assert.equal(badDur.data.error, 'DURATION_TOO_SHORT');

    // 3. Lưới ghế nhỏ hơn sức chứa (4*4 = 16 < 20) -> 400 INVALID_SEAT_GRID
    const badGrid = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: TYPE_1,
        location: LOC_1,
        capacity: 20,
        seat_rows: 4,
        seat_cols: 4,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(badGrid.status, 400);
    assert.equal(badGrid.data.error, 'INVALID_SEAT_GRID');

    // 4. Nhập tự do ngoài danh mục session_types / locations -> 400
    const badLookup = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: 'Ca tự chế ngoài danh mục',
        location: LOC_1,
        capacity: 20,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(badLookup.status, 400);
    assert.equal(badLookup.data.error, 'INVALID_SESSION_TYPE');

    // 5. SV không được tạo lookup -> 403; BTC tạo và sử dụng được -> 201
    const svCreateLoc = await ctx.api('/api/locations', {
      method: 'POST',
      token: sv.token,
      body: { name: 'Hội trường Test' },
    });
    assert.equal(svCreateLoc.status, 403);

    const btcCreateLoc = await ctx.api('/api/locations', {
      method: 'POST',
      token: btc.token,
      body: { name: 'Hội trường Mới E1', capacity_hint: 30 },
    });
    assert.equal(btcCreateLoc.status, 201);

    // 6. Hợp lệ đúng biên: capacity=20, duration=120 phút -> 201
    const okSess = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: TYPE_1,
        location: 'Hội trường Mới E1',
        capacity: 20,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(okSess.status, 201);
  });

  it('F11 & Spec §7.9 (R1): Bắn 50 request đồng thời vào ca còn 1 chỗ cuối & tranh chấp ghế cụ thể (partial UNIQUE)', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Tải Cao',
        description: 'Kiểm thử chống tranh ghế cuối',
        speaker: 'TS. Trần Bình',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
          {
            label: TYPE_2,
            location: LOC_2,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T13:00:00.000Z',
            start_at: '2026-12-03T14:00:00.000Z',
            end_at: '2026-12-03T16:00:00.000Z',
          },
        ],
      },
    });

    const session50Race = wsRes.data.workshop.sessions[0].id;
    const sessionSeatRace = wsRes.data.workshop.sessions[1].id;

    // 19 người vào trước -> còn đúng 1 chỗ cuối
    for (let i = 1; i <= 19; i++) {
      const priorSv = await ctx.createUser({ name: `Prior ${i}`, email: `prior${i}@test.vn` });
      const r = await ctx.api(`/api/sessions/${session50Race}/register`, {
        method: 'POST',
        token: priorSv.token,
      });
      assert.equal(r.status, 201);
      assert.equal(r.data.registration.status, 'CONFIRMED');
    }

    const contenders = await Promise.all(
      Array.from({ length: 50 }, (_, idx) =>
        ctx.createUser({ name: `Contender ${idx + 1}`, email: `c${idx + 1}@test.vn` })
      )
    );

    const results50 = await Promise.all(
      contenders.map((u) =>
        ctx.api(`/api/sessions/${session50Race}/register`, {
          method: 'POST',
          token: u.token,
        })
      )
    );

    assert.equal(results50.every((r) => r.status === 201), true);
    const winners = results50.filter((r) => r.data.registration.status === 'CONFIRMED');
    const waiters = results50.filter((r) => r.data.registration.status === 'WAITLISTED');
    assert.equal(winners.length, 1);
    assert.equal(waiters.length, 49);

    const waitlistNumbers = waiters
      .map((r) => r.data.registration.waitlist_no)
      .sort((a, b) => a - b);
    assert.deepEqual(
      waitlistNumbers,
      Array.from({ length: 49 }, (_, i) => i + 1)
    );

    const detail = await ctx.api(`/api/btc/sessions/${session50Race}`, { token: btc.token });
    assert.equal(detail.data.rosters.confirmed.length, 20);
    assert.equal(detail.data.rosters.waitlisted.length, 49);

    // Kịch bản tranh chấp cùng 1 ghế cụ thể (seat_no = 5): 1 người 201 CONFIRMED, người thứ hai 409 SEAT_TAKEN
    const svX = await ctx.createUser({ name: 'SV X', email: 'svx@test.vn' });
    const svY = await ctx.createUser({ name: 'SV Y', email: 'svy@test.vn' });
    const [rX, rY] = await Promise.all([
      ctx.api(`/api/sessions/${sessionSeatRace}/register`, {
        method: 'POST',
        token: svX.token,
        body: { seat_no: 5 },
      }),
      ctx.api(`/api/sessions/${sessionSeatRace}/register`, {
        method: 'POST',
        token: svY.token,
        body: { seat_no: 5 },
      }),
    ]);
    const codes = [rX.status, rY.status].sort();
    assert.deepEqual(codes, [201, 409]);
  });

  it('Spec §7.5 (R2, R3): Chặn trùng khung giờ nửa mở [start_at, end_at) nhưng cho phép ca liền kề', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv = await ctx.createUser({ name: 'SV Overlap', email: 'svov@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Trùng Giờ',
        description: 'Kiểm thử overlap',
        speaker: 'TS. Nam',
        sessions: [
          {
            label: TYPE_1, // 09:00 - 11:00
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
          {
            label: TYPE_2, // 10:00 - 12:00 (giao với 09:00 - 11:00)
            location: LOC_2,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T10:00:00.000Z',
            end_at: '2026-12-03T12:00:00.000Z',
          },
          {
            label: 'Ca Sáng (08:30 – 11:00)', // 11:00 - 13:00 (liền kề -> KHÔNG trùng!)
            location: LOC_2,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T11:00:00.000Z',
            end_at: '2026-12-03T13:00:00.000Z',
          },
        ],
      },
    });

    const [sMorning, sOverlap, sBackToBack] = wsRes.data.workshop.sessions;

    const r1 = await ctx.api(`/api/sessions/${sMorning.id}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 1 },
    });
    assert.equal(r1.status, 201);

    // Giao nhau -> 409 SCHEDULE_CONFLICT kèm tên ca trùng
    const rConflict = await ctx.api(`/api/sessions/${sOverlap.id}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 1 },
    });
    assert.equal(rConflict.status, 409);
    assert.equal(rConflict.data.error, 'SCHEDULE_CONFLICT');
    assert.match(rConflict.data.message, /Ca 1 — Sáng Thứ Bảy/);

    // Liền kề 11:00 -> 13:00 -> 201 thành công
    const rAdj = await ctx.api(`/api/sessions/${sBackToBack.id}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 1 },
    });
    assert.equal(rAdj.status, 201);
  });

  it('Spec §7.6 (R4): Ghế khách mời chỉ sửa được trước reg_open_at, trừ vào số ghế SV và cấm SV chọn', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv = await ctx.createUser({ name: 'SV', email: 'sv@test.vn', role: 'SV' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Khách Mời',
        description: 'Kiểm thử guest seats',
        speaker: 'TS. Lê Minh',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T09:00:00.000Z', // mở sau 60 phút
            reg_close_at: '2026-12-02T08:00:00.000Z',
            start_at: '2026-12-02T09:00:00.000Z',
            end_at: '2026-12-02T11:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // Đánh dấu ghế #1 và #2 là khách mời khi chưa mở đăng ký -> 201
    const g1 = await ctx.api(`/api/btc/sessions/${sessionId}/guest-seats`, {
      method: 'POST',
      token: btc.token,
      body: { seat_no: 1, guest_name: 'TS. Khách Mời A' },
    });
    assert.equal(g1.status, 201);

    const g2 = await ctx.api(`/api/btc/sessions/${sessionId}/guest-seats`, {
      method: 'POST',
      token: btc.token,
      body: { seat_no: 2, guest_name: 'Bà Khách Mời B' },
    });
    assert.equal(g2.status, 201);

    // Số ghế SV còn lại = 20 - 2 = 18
    const listBefore = await ctx.api('/api/workshops', { token: sv.token });
    const sessInfo = listBefore.data.workshops[0].sessions[0];
    assert.equal(sessInfo.student_capacity, 18);
    assert.equal(sessInfo.remaining_seats, 18);
    assert.equal(sessInfo.phase_label, 'Chưa mở đăng ký');

    // SV cố đặt trước khi mở đăng ký -> 409 REGISTRATION_NOT_OPEN
    const earlyClaim = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 3 },
    });
    assert.equal(earlyClaim.status, 409);

    // Tua qua 09:00Z (đã mở đăng ký)
    ctx.advanceMinutes(65);

    // BTC thêm/xóa ghế khách mời sau khi mở đăng ký -> 409 GUEST_SEATS_LOCKED!
    const lateGuestAdd = await ctx.api(`/api/btc/sessions/${sessionId}/guest-seats`, {
      method: 'POST',
      token: btc.token,
      body: { seat_no: 3, guest_name: 'Khách trễ' },
    });
    assert.equal(lateGuestAdd.status, 409);
    assert.equal(lateGuestAdd.data.error, 'GUEST_SEATS_LOCKED');

    const lateGuestDel = await ctx.api(`/api/btc/sessions/${sessionId}/guest-seats/1`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(lateGuestDel.status, 409);

    // SV cố chọn ghế khách mời #1 -> 409 GUEST_SEAT
    const claimGuestSeat = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 1 },
    });
    assert.equal(claimGuestSeat.status, 409);
    assert.equal(claimGuestSeat.data.error, 'GUEST_SEAT');

    // SV chọn ghế trống #3 -> 201 CONFIRMED
    const claimFree = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv.token,
      body: { seat_no: 3 },
    });
    assert.equal(claimFree.status, 201);
  });

  it('LN3 (F05, F06, F12, F13, F14): Hủy chỗ, mời FIFO, chọn lại ghế khi xác nhận, hết hạn tự động', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const holders = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        ctx.createUser({ name: `Holder ${i + 1}`, email: `h${i + 1}@test.vn` })
      )
    );
    const sv2 = await ctx.createUser({ name: 'SV 2', email: 'sv2@test.vn' });
    const sv3 = await ctx.createUser({ name: 'SV 3', email: 'sv3@test.vn' });
    const sv4 = await ctx.createUser({ name: 'SV 4', email: 'sv4@test.vn' });
    const sv5 = await ctx.createUser({ name: 'SV 5', email: 'sv5@test.vn' });
    const sv6 = await ctx.createUser({ name: 'SV 6', email: 'sv6@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Hàng Chờ',
        description: 'Kiểm thử vòng đời hàng chờ',
        speaker: 'TS. Phạm Cường',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            invite_window_minutes: 1440,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-05T08:00:00.000Z',
            start_at: '2026-12-05T09:00:00.000Z',
            end_at: '2026-12-05T11:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // Lấp đầy 20 ghế
    const holderRegs = [];
    for (const h of holders) {
      const res = await ctx.api(`/api/sessions/${sessionId}/register`, {
        method: 'POST',
        token: h.token,
      });
      assert.equal(res.data.registration.status, 'CONFIRMED');
      holderRegs.push(res.data.registration);
    }

    // sv2..sv5 vào hàng chờ #1..#4
    ctx.advanceMinutes(1);
    const r2 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv2.token });
    ctx.advanceMinutes(1);
    const r3 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv3.token });
    ctx.advanceMinutes(1);
    const r4 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv4.token });
    ctx.advanceMinutes(1);
    const r5 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv5.token });

    assert.equal(r2.data.registration.waitlist_no, 1);
    assert.equal(r3.data.registration.waitlist_no, 2);
    assert.equal(r4.data.registration.waitlist_no, 3);
    assert.equal(r5.data.registration.waitlist_no, 4);

    // SV3 (#2) rời hàng chờ -> SV4 lên #2
    await ctx.api(`/api/registrations/${r3.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv3.token,
    });
    const mySv4AfterLeave = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4AfterLeave.data.registrations[0].waitlist_no, 2);

    // 2 người có chỗ hủy -> tạo 2 ghế trống (ghế #1 và #2), SV2 & SV4 được mời
    await ctx.api(`/api/registrations/${holderRegs[0].id}/cancel`, {
      method: 'POST',
      token: holders[0].token,
    });
    const mySv2Invited = await ctx.api('/api/my-registrations', { token: sv2.token });
    assert.equal(mySv2Invited.data.registrations[0].status, 'INVITED');

    // Khi SV2 đang giữ lời mời, SV6 mới đến phải vào cuối hàng chờ
    const r6 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv6.token,
    });
    assert.equal(r6.data.registration.status, 'WAITLISTED');
    assert.equal(r6.data.registration.waitlist_no, 3);

    // SV2 từ chối -> SV4 sang INVITED
    await ctx.api(`/api/registrations/${r2.data.registration.id}/decline`, {
      method: 'POST',
      token: sv2.token,
    });
    const mySv4Invited = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4Invited.data.registrations[0].status, 'INVITED');

    // Tua qua 24h + 1p -> job nền tự chuyển SV4 sang EXPIRED và mời SV5
    ctx.advanceMinutes(1441);
    const sweepRes = await ctx.scheduler.runOnce();
    assert.equal(sweepRes.totalExpired, 1);
    assert.equal(sweepRes.totalPromoted, 1);

    const mySv4Expired = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4Expired.data.registrations[0].status, 'EXPIRED');

    // Thêm 1 ghế trống nữa: holders[1] hủy -> sv6 (chờ cuối cùng) được mời vào ghế #2;
    // holders[2] hủy (hàng chờ đã hết) -> ghế #3 thực sự trống để sv5 chọn lại khi xác nhận!
    await ctx.api(`/api/registrations/${holderRegs[1].id}/cancel`, {
      method: 'POST',
      token: holders[1].token,
    });
    await ctx.api(`/api/registrations/${holderRegs[2].id}/cancel`, {
      method: 'POST',
      token: holders[2].token,
    });
    const confirmSv5 = await ctx.api(`/api/registrations/${r5.data.registration.id}/confirm`, {
      method: 'POST',
      token: sv5.token,
      body: { seat_no: 3 },
    });
    assert.equal(confirmSv5.status, 200);
    assert.equal(confirmSv5.data.registration.status, 'CONFIRMED');
    assert.equal(confirmSv5.data.registration.seat_no, 3);
  });

  it('F09, F14, BR07, BR08: Đổi lịch, chặn giảm sức chứa dưới 20 hoặc dưới số người giữ chỗ, tăng sức chứa tự mời', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const svList = await Promise.all(
      Array.from({ length: 22 }, (_, i) =>
        ctx.createUser({ name: `SV ${i + 1}`, email: `svl${i + 1}@test.vn` })
      )
    );
    const svOtherB = await ctx.createUser({ name: 'SV Ca B', email: 'svcb@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Đổi Lịch',
        description: 'Kiểm thử đổi lịch & thông báo',
        speaker: 'TS. Lê Dũng',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-04T08:00:00.000Z',
            start_at: '2026-12-04T09:00:00.000Z',
            end_at: '2026-12-04T11:00:00.000Z',
          },
          {
            label: TYPE_2,
            location: LOC_2,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-04T13:00:00.000Z',
            start_at: '2026-12-04T14:00:00.000Z',
            end_at: '2026-12-04T16:00:00.000Z',
          },
        ],
      },
    });

    const sessionA = wsRes.data.workshop.sessions[0].id;
    const sessionB = wsRes.data.workshop.sessions[1].id;

    for (const sv of svList) {
      await ctx.api(`/api/sessions/${sessionA}/register`, {
        method: 'POST',
        token: sv.token,
      });
      ctx.advanceMinutes(1);
    }
    await ctx.api(`/api/sessions/${sessionB}/register`, {
      method: 'POST',
      token: svOtherB.token,
    });

    // Tăng sức chứa lên 22 -> tự động mời 2 người đang chờ (svList[20], svList[21])
    const expandRes = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: { capacity: 22 },
    });
    assert.equal(expandRes.status, 200);
    assert.equal(expandRes.data.promotedCount, 2);

    // Giảm sức chứa xuống 21 khi đang có 22 người giữ chỗ -> 400 CAPACITY_BELOW_OCCUPIED
    const badReduce = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: { capacity: 21 },
    });
    assert.equal(badReduce.status, 400);
    assert.equal(badReduce.data.error, 'CAPACITY_BELOW_OCCUPIED');

    // Đổi giờ & địa điểm Ca A -> thông báo đúng 22 người của Ca A, 0 thông báo cho SV Ca B
    const updateRes = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: {
        location: LOC_2,
        start_at: '2026-12-04T09:30:00.000Z',
        end_at: '2026-12-04T11:30:00.000Z',
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.notifiedCount, 22);

    const notifB = await ctx.api('/api/notifications', { token: svOtherB.token });
    assert.equal(
      notifB.data.notifications.filter((n) => n.type === 'SCHEDULE_CHANGED').length,
      0
    );
  });

  it('Spec §6 & §7.7 (R8): Chặn xóa workshop/ca Đang diễn ra (409) và chỉ mở điểm danh từ Đang diễn ra trở đi (409 trước giờ)', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv1 = await ctx.createUser({ name: 'SV 1', email: 'sv1@test.vn' });
    const sv2 = await ctx.createUser({ name: 'SV 2', email: 'sv2@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Điểm Danh & Xóa',
        description: 'Kiểm thử điểm danh và delete guard',
        speaker: 'TS. Vũ Hoàng',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-01T10:00:00.000Z',
            start_at: '2026-12-01T10:30:00.000Z',
            end_at: '2026-12-01T12:30:00.000Z',
          },
        ],
      },
    });
    const wsId = wsRes.data.workshop.id;
    const sessionId = wsRes.data.workshop.sessions[0].id;

    const r1 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv1.token,
    });
    const r2 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv2.token,
    });

    // Trước khi bắt đầu (08:00 < 10:30) -> điểm danh bị chặn 409!
    const earlyCheck = await ctx.api(`/api/btc/sessions/${sessionId}/attendance`, {
      method: 'POST',
      token: btc.token,
      body: { registration_id: r1.data.registration.id, status: 'ATTENDED' },
    });
    assert.equal(earlyCheck.status, 409);
    assert.equal(earlyCheck.data.error, 'ATTENDANCE_NOT_STARTED');

    // Tua tới 11:00Z (ONGOING: 10:30 <= 11:00 < 12:30)
    ctx.advanceMinutes(180);

    // Xóa ca hoặc xóa workshop đang diễn ra -> 409 CANNOT_DELETE_ONGOING!
    const delSessOngoing = await ctx.api(`/api/sessions/${sessionId}`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(delSessOngoing.status, 409);
    assert.equal(delSessOngoing.data.error, 'CANNOT_DELETE_ONGOING');

    const delWsOngoing = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(delWsOngoing.status, 409);
    assert.equal(delWsOngoing.data.error, 'CANNOT_DELETE_ONGOING');

    // Điểm danh khi đang diễn ra -> 200
    const okCheck = await ctx.api(`/api/btc/sessions/${sessionId}/attendance`, {
      method: 'POST',
      token: btc.token,
      body: { registration_id: r1.data.registration.id, status: 'ATTENDED' },
    });
    assert.equal(okCheck.status, 200);
    assert.equal(okCheck.data.registration.status, 'ATTENDED');

    // Tua qua 12:30Z -> ENDED: sv2 tự chuyển NO_SHOW, và có thể xóa workshop đã kết thúc!
    ctx.advanceMinutes(120);
    const detail = await ctx.api(`/api/btc/sessions/${sessionId}`, { token: btc.token });
    assert.equal(detail.data.session.phase_label, 'Đã kết thúc');
    assert.equal(detail.data.reconciliation.attended, 1);
    assert.equal(detail.data.reconciliation.no_show, 1);

    // SV xem Đăng ký của tôi thấy được trạng thái Đã kết thúc + số ghế
    const mySv1 = await ctx.api('/api/my-registrations', { token: sv1.token });
    assert.equal(mySv1.data.registrations[0].session_phase_label, 'Đã kết thúc');
    assert.ok(mySv1.data.registrations[0].seat_no >= 1);

    // Xóa workshop sau khi đã kết thúc -> 200
    const delEnded = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(delEnded.status, 200);
  });

  it('Validation ô nhập liệu: Đăng ký tài khoản SV, tạo workshop, sức chứa trần & khách mời', async () => {
    // 1. Họ tên toàn số hoặc ký tự đặc biệt -> 400 INVALID_NAME
    const badName = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: '12345',
        student_code: 'SE123456',
        email: 'badname@student.edu.vn',
        password: 'password123',
      },
    });
    assert.equal(badName.status, 400);
    assert.equal(badName.data.error, 'INVALID_NAME');

    // 2. MSSV rỗng hoặc chứa ký tự đặc biệt / không có số -> 400 INVALID_STUDENT_CODE
    const badCode = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Nguyễn Văn An',
        student_code: 'abc@@@',
        email: 'badcode@student.edu.vn',
        password: 'password123',
      },
    });
    assert.equal(badCode.status, 400);
    assert.equal(badCode.data.error, 'INVALID_STUDENT_CODE');

    // 3. Mật khẩu toàn khoảng trắng (6 dấu cách) -> 400 WEAK_PASSWORD
    const spacePw = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Nguyễn Văn An',
        student_code: 'SE123456',
        email: 'spacepw@student.edu.vn',
        password: '      ',
      },
    });
    assert.equal(spacePw.status, 400);
    assert.equal(spacePw.data.error, 'WEAK_PASSWORD');

    // 4. Email sai định dạng (có '..' hoặc thiếu TLD) -> 400 INVALID_EMAIL
    const badEmail = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Nguyễn Văn An',
        student_code: 'SE123456',
        email: 'an..nguyen@student',
        password: 'password123',
      },
    });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.data.error, 'INVALID_EMAIL');

    // 5. Đăng ký SV hợp lệ -> 201
    const okReg = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: '  Nguyễn   Văn   An ',
        student_code: 'se202601',
        email: 'AN.NGUYEN@student.edu.vn',
        password: 'password123',
      },
    });
    assert.equal(okReg.status, 201);
    assert.equal(okReg.data.user.full_name, 'Nguyễn Văn An');
    assert.equal(okReg.data.user.student_code, 'SE202601');
    assert.equal(okReg.data.user.email, 'an.nguyen@student.edu.vn');

    // 6. BTC tạo workshop với tên vô nghĩa ('dsds') / diễn giả vô nghĩa ('sds') / sức chứa > 500 -> 400
    const btc = await ctx.createUser({ name: 'BTC', email: 'btcval@test.vn', role: 'BTC' });
    const badTitle = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'dsds',
        description: 'Nội dung hợp lệ đầy đủ',
        speaker: 'TS. Nguyễn An',
      },
    });
    assert.equal(badTitle.status, 400);
    assert.equal(badTitle.data.error, 'INVALID_TITLE');

    const badGibberishSpeaker = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Hợp Lệ',
        description: 'Nội dung hợp lệ đầy đủ',
        speaker: 'sds',
      },
    });
    assert.equal(badGibberishSpeaker.status, 400);
    assert.equal(badGibberishSpeaker.data.error, 'INVALID_SPEAKER');

    const badCapHigh = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Hợp Lệ',
        description: 'Nội dung hợp lệ dài đủ 10 ký tự',
        speaker: 'TS. Nguyễn Bình',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 501,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-02T08:00:00.000Z',
            start_at: '2026-12-02T09:00:00.000Z',
            end_at: '2026-12-02T11:00:00.000Z',
          },
        ],
      },
    });
    assert.equal(badCapHigh.status, 400);
    assert.equal(badCapHigh.data.error, 'INVALID_CAPACITY');
  });

  it('Gửi lời mời tham dự bằng email & đề xuất nhanh sinh viên khi nhập', async () => {
    const btc = await ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv1 = await ctx.createUser({
      name: 'Trần Minh Khang',
      email: 'khangtm@student.edu.vn',
      code: 'SE180001',
    });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Mời Tham Dự Email',
        description: 'Kiểm thử gửi lời mời tham dự qua email',
        speaker: 'TS. Nguyễn Minh Quân',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // 1. Đề xuất nhanh khi nhập tên, MSSV hoặc email
    const suggestRes = await ctx.api(
      `/api/btc/users/suggest?q=khang&sessionId=${sessionId}`,
      { token: btc.token }
    );
    assert.equal(suggestRes.status, 200);
    assert.equal(suggestRes.data.students.length, 1);
    assert.equal(suggestRes.data.students[0].email, 'khangtm@student.edu.vn');

    // 2. Gửi lời mời email sai định dạng -> 400 INVALID_EMAIL
    const badMail = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'not-an-email' },
    });
    assert.equal(badMail.status, 400);
    assert.equal(badMail.data.error, 'INVALID_EMAIL');

    // 3. Gửi lời mời đến email sinh viên đã có tài khoản -> tạo đăng ký INVITED + thông báo
    const inv1 = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'khangtm@student.edu.vn' },
    });
    assert.equal(inv1.status, 201);
    assert.equal(inv1.data.account_found, true);

    const myRegs = await ctx.api('/api/my-registrations', { token: sv1.token });
    assert.equal(myRegs.data.registrations[0].status, 'INVITED');

    // SV xác nhận lời mời -> email_invitations chuyển sang ACCEPTED
    const confirmRes = await ctx.api(
      `/api/registrations/${myRegs.data.registrations[0].id}/confirm`,
      { method: 'POST', token: sv1.token }
    );
    assert.equal(confirmRes.status, 200);

    // 4. Gửi lời mời đến email chưa đăng ký -> lưu lời mời, khi SV đăng ký tài khoản tự động gắn INVITED
    const inv2 = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'newsv@student.edu.vn' },
    });
    assert.equal(inv2.status, 201);
    assert.equal(inv2.data.account_found, false);

    const regNew = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Lê Bảo Ngọc',
        student_code: 'SE190099',
        email: 'newsv@student.edu.vn',
        password: 'password123',
      },
    });
    assert.equal(regNew.status, 201);

    const newSvRegs = await ctx.api('/api/my-registrations', {
      token: regNew.data.token,
    });
    assert.equal(newSvRegs.data.registrations.length, 1);
    assert.equal(newSvRegs.data.registrations[0].status, 'INVITED');
  });

  it('BTC chọn ghế mời cụ thể, thu hồi / gửi lại lời mời & nhận thông báo xác nhận/từ chối', async () => {
    const btc = await ctx.createUser({ name: 'BTC Seat', email: 'btcseat@test.vn', role: 'BTC' });
    const sv1 = await ctx.createUser({
      name: 'Phạm Hoàng Nam',
      email: 'namph@student.edu.vn',
      code: 'SE180011',
    });
    const sv2 = await ctx.createUser({
      name: 'Đỗ Thúy Hằng',
      email: 'hangdt@student.edu.vn',
      code: 'SE180012',
    });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Chọn Ghế & Thông Báo Mời',
        description: 'Kiểm thử chọn ghế mời cụ thể, gửi lại lời mời và thông báo BTC',
        speaker: 'TS. Vũ Minh Tuấn',
        sessions: [
          {
            label: TYPE_1,
            location: LOC_1,
            capacity: 20,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // 1. BTC mời sv1 vào đúng ghế số 7
    const invSv1 = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'namph@student.edu.vn', seat_no: 7 },
    });
    assert.equal(invSv1.status, 201);
    assert.equal(invSv1.data.seat_no, 7);
    assert.equal(invSv1.data.invitation.registration_seat_no, 7);

    // Ghế số 7 đang giữ mời -> mời người khác vào ghế 7 phải báo 409 SEAT_TAKEN
    const conflictSeat = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'hangdt@student.edu.vn', seat_no: 7 },
    });
    assert.equal(conflictSeat.status, 409);
    assert.equal(conflictSeat.data.error, 'SEAT_TAKEN');

    // 2. sv1 hủy/từ chối lời mời -> BTC nhận thông báo INVITE_DECLINED, email_invitations chuyển CANCELLED
    const sv1Regs = await ctx.api('/api/my-registrations', { token: sv1.token });
    const regId1 = sv1Regs.data.registrations[0].id;
    const declineRes = await ctx.api(`/api/registrations/${regId1}/decline`, {
      method: 'POST',
      token: sv1.token,
    });
    assert.equal(declineRes.status, 200);

    const btcNotifsAfterDecline = await ctx.api('/api/notifications', { token: btc.token });
    assert.ok(
      btcNotifsAfterDecline.data.notifications.some((n) => n.type === 'INVITE_DECLINED')
    );

    // 3. Cho phép mời người khác vào đúng ghế 7 hoặc gửi lại cho chính sv1
    const reinviteSv1 = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'namph@student.edu.vn', seat_no: 8 },
    });
    assert.equal(reinviteSv1.status, 201);
    assert.equal(reinviteSv1.data.seat_no, 8);

    // BTC thu hồi lời mời ghế 8 của sv1 -> gửi ghế 8 cho sv2
    const revokeRes = await ctx.api(
      `/api/btc/sessions/${sessionId}/invite-email/${reinviteSv1.data.invitation.id}`,
      { method: 'DELETE', token: btc.token }
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.invitation.status, 'CANCELLED');

    const invSv2 = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'hangdt@student.edu.vn', seat_no: 8 },
    });
    assert.equal(invSv2.status, 201);
    assert.equal(invSv2.data.seat_no, 8);

    // 4. sv2 xác nhận lời mời -> BTC nhận thông báo INVITE_CONFIRMED
    const sv2Regs = await ctx.api('/api/my-registrations', { token: sv2.token });
    const confirmSv2 = await ctx.api(
      `/api/registrations/${sv2Regs.data.registrations[0].id}/confirm`,
      { method: 'POST', token: sv2.token }
    );
    assert.equal(confirmSv2.status, 200);
    assert.equal(confirmSv2.data.registration.seat_no, 8);

    const btcNotifsAfterConfirm = await ctx.api('/api/notifications', { token: btc.token });
    assert.ok(
      btcNotifsAfterConfirm.data.notifications.some((n) => n.type === 'INVITE_CONFIRMED')
    );

    // 5. Mời email chưa có tài khoản với seat_no=10 -> khi SV đăng ký tài khoản tự giữ đúng ghế 10
    const invUnreg = await ctx.api(`/api/btc/sessions/${sessionId}/invite-email`, {
      method: 'POST',
      token: btc.token,
      body: { email: 'future.sv@student.edu.vn', seat_no: 10 },
    });
    assert.equal(invUnreg.status, 201);
    assert.equal(invUnreg.data.invitation.preferred_seat_no, 10);

    const regFuture = await ctx.api('/api/auth/register', {
      method: 'POST',
      body: {
        full_name: 'Trần Gia Bảo',
        student_code: 'SE200123',
        email: 'future.sv@student.edu.vn',
        password: 'password123',
      },
    });
    assert.equal(regFuture.status, 201);

    const futureRegs = await ctx.api('/api/my-registrations', {
      token: regFuture.data.token,
    });
    assert.equal(futureRegs.data.registrations[0].seat_no, 10);
  });
});
