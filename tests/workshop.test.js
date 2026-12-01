import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDatabase } from '../server/db.js';
import { hashPassword, signToken } from '../server/auth.js';
import { createApp } from '../server/app.js';
import { createAutomationScheduler } from '../server/scheduler.js';

/**
 * Spin up an isolated in-memory SQLite DB + Express HTTP server with controllable clock.
 */
async function setupTestHarness(initialTimeIso = '2026-12-01T08:00:00.000Z') {
  let currentNow = new Date(initialTimeIso);
  const getNow = () => new Date(currentNow.getTime());
  const advanceMinutes = (mins) => {
    currentNow = new Date(currentNow.getTime() + mins * 60 * 1000);
    return getNow();
  };

  const db = createDatabase(':memory:');
  const app = createApp({ db, getNow });
  const scheduler = createAutomationScheduler(db, { intervalMs: 60_000, getNow });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const pwdHash = hashPassword('password123');
  const insertUserStmt = db.prepare(`
    INSERT INTO users (full_name, email, password_hash, role, student_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  function createUser({ name, email, role = 'SV', code = null }) {
    const res = insertUserStmt.run(
      name,
      email,
      pwdHash,
      role,
      code,
      getNow().toISOString()
    );
    const id = Number(res.lastInsertRowid);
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
    db.close();
  }

  return { db, baseUrl, api, createUser, getNow, advanceMinutes, scheduler, close };
}

describe('Hệ thống điều phối đăng ký Workshop (PRD Đề tài 08)', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await setupTestHarness('2026-12-01T08:00:00.000Z');
  });

  afterEach(async () => {
    if (ctx) await ctx.close();
  });

  it('F01 & NFR03: Phân quyền chặt chẽ phía server giữa Sinh viên (SV) và Ban tổ chức (BTC)', async () => {
    const btc = ctx.createUser({ name: 'BTC Admin', email: 'btc@test.vn', role: 'BTC' });
    const sv = ctx.createUser({ name: 'Sinh Viên 1', email: 'sv1@test.vn', role: 'SV' });

    // Chưa đăng nhập -> 401
    const unauth = await ctx.api('/api/workshops');
    assert.equal(unauth.status, 401);

    // SV không gọi được API tạo workshop của BTC -> 403
    const svCreateWs = await ctx.api('/api/workshops', {
      method: 'POST',
      token: sv.token,
      body: { title: 'WS', description: 'Mô tả', speaker: 'Diễn giả' },
    });
    assert.equal(svCreateWs.status, 403);

    // BTC tạo workshop & ca hợp lệ -> 201
    const btcCreateWs = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Kiến trúc',
        description: 'Nội dung chi tiết',
        speaker: 'TS. A',
        sessions: [
          {
            label: 'Ca Sáng',
            location: 'Phòng A1',
            capacity: 5,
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

    // SV không mở được danh sách quản trị BTC hoặc thống kê BTC -> 403
    const svBtcRoster = await ctx.api(`/api/btc/sessions/${sessionId}`, { token: sv.token });
    assert.equal(svBtcRoster.status, 403);
    const svBtcStats = await ctx.api('/api/btc/statistics', { token: sv.token });
    assert.equal(svBtcStats.status, 403);

    // BTC không gọi được API đăng ký dành cho SV -> 403
    const btcRegister = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: btc.token,
    });
    assert.equal(btcRegister.status, 403);
  });

  it('F07: Kiểm tra hợp lệ khi BTC mở ca (sức chứa <= 0, kết thúc trước bắt đầu, đóng đăng ký sau bắt đầu)', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: { title: 'WS Kiểm thử', description: 'Nội dung', speaker: 'Diễn giả' },
    });
    const wsId = wsRes.data.workshop.id;

    // 1. Sức chứa <= 0 -> 400
    const badCap = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: 'Ca lỗi 1',
        location: 'P1',
        capacity: 0,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(badCap.status, 400);
    assert.equal(badCap.data.error, 'INVALID_CAPACITY');

    // 2. Giờ kết thúc trước giờ bắt đầu -> 400
    const badEnd = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: 'Ca lỗi 2',
        location: 'P1',
        capacity: 10,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T08:00:00.000Z',
        start_at: '2026-12-02T10:00:00.000Z',
        end_at: '2026-12-02T09:00:00.000Z',
      },
    });
    assert.equal(badEnd.status, 400);
    assert.equal(badEnd.data.error, 'END_BEFORE_START');

    // 3. Đóng đăng ký sau giờ bắt đầu -> 400
    const badClose = await ctx.api(`/api/workshops/${wsId}/sessions`, {
      method: 'POST',
      token: btc.token,
      body: {
        label: 'Ca lỗi 3',
        location: 'P1',
        capacity: 10,
        reg_open_at: '2026-12-01T07:00:00.000Z',
        reg_close_at: '2026-12-02T09:30:00.000Z',
        start_at: '2026-12-02T09:00:00.000Z',
        end_at: '2026-12-02T11:00:00.000Z',
      },
    });
    assert.equal(badClose.status, 400);
    assert.equal(badClose.data.error, 'CLOSE_AFTER_START');
  });

  it('F11 & NFR01 & Chỉ số nghiệm thu #1: Bắn 2 request và 50 request đồng thời vào ca còn 1 chỗ cuối', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Tải Cao',
        description: 'Kiểm thử chống tranh ghế cuối',
        speaker: 'TS. B',
        sessions: [
          {
            label: 'Ca 2 người tranh 1 ghế',
            location: 'P101',
            capacity: 1,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
          {
            label: 'Ca 50 người tranh 1 ghế cuối (capacity=5, đã có 4)',
            location: 'P102',
            capacity: 5,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
        ],
      },
    });

    const session2Race = wsRes.data.workshop.sessions[0].id;
    const session50Race = wsRes.data.workshop.sessions[1].id;

    // --- Kịch bản A (F11): 2 request cùng lúc khi còn 1 chỗ ---
    const svA = ctx.createUser({ name: 'SV A', email: 'sva@test.vn' });
    const svB = ctx.createUser({ name: 'SV B', email: 'svb@test.vn' });

    const [resA, resB] = await Promise.all([
      ctx.api(`/api/sessions/${session2Race}/register`, { method: 'POST', token: svA.token }),
      ctx.api(`/api/sessions/${session2Race}/register`, { method: 'POST', token: svB.token }),
    ]);

    assert.equal(resA.status, 201);
    assert.equal(resB.status, 201);
    const statuses2 = [resA.data.registration.status, resB.data.registration.status].sort();
    assert.deepEqual(statuses2, ['CONFIRMED', 'WAITLISTED']);

    // --- Kịch bản B (PRD Mục 7): 4 người vào trước, còn 1 ghế cuối, bắn 50 request đồng thời ---
    for (let i = 1; i <= 4; i++) {
      const priorSv = ctx.createUser({ name: `Prior ${i}`, email: `prior${i}@test.vn` });
      const r = await ctx.api(`/api/sessions/${session50Race}/register`, {
        method: 'POST',
        token: priorSv.token,
      });
      assert.equal(r.status, 201);
      assert.equal(r.data.registration.status, 'CONFIRMED');
    }

    const contenders = Array.from({ length: 50 }, (_, idx) =>
      ctx.createUser({ name: `Contender ${idx + 1}`, email: `c${idx + 1}@test.vn` })
    );

    const results50 = await Promise.all(
      contenders.map((u) =>
        ctx.api(`/api/sessions/${session50Race}/register`, {
          method: 'POST',
          token: u.token,
        })
      )
    );

    // Không request nào bị lỗi 500; tất cả 50 request đều nhận 201 (1 CÓ CHỖ, 49 ĐANG CHỜ)
    assert.equal(results50.every((r) => r.status === 201), true);
    const winners = results50.filter((r) => r.data.registration.status === 'CONFIRMED');
    const waiters = results50.filter((r) => r.data.registration.status === 'WAITLISTED');
    assert.equal(winners.length, 1);
    assert.equal(waiters.length, 49);

    // Kiểm tra thứ tự hàng chờ từ 1..49 không trùng, không hổng
    const waitlistNumbers = waiters
      .map((r) => r.data.registration.waitlist_no)
      .sort((a, b) => a - b);
    assert.deepEqual(
      waitlistNumbers,
      Array.from({ length: 49 }, (_, i) => i + 1)
    );

    // Kiểm tra bất biến BR01 trực tiếp trong DB: tổng CONFIRMED + INVITED == 5 (không vượt capacity=5)
    const detail = await ctx.api(`/api/btc/sessions/${session50Race}`, { token: btc.token });
    assert.equal(detail.data.rosters.confirmed.length, 5);
    assert.equal(detail.data.rosters.invited.length, 0);
    assert.equal(detail.data.rosters.waitlisted.length, 49);

    // --- Kịch bản C (BR02): Cùng 1 SV bắn 5 request trùng vào cùng 1 ca ---
    const dupUser = ctx.createUser({ name: 'Dup SV', email: 'dup@test.vn' });
    const dupResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        ctx.api(`/api/sessions/${session2Race}/register`, {
          method: 'POST',
          token: dupUser.token,
        })
      )
    );
    const successDup = dupResponses.filter((r) => r.status === 201);
    const rejectedDup = dupResponses.filter((r) => r.status === 409);
    assert.equal(successDup.length, 1);
    assert.equal(rejectedDup.length, 4);
  });

  it('LN3 (F05, F06, F12, F13, F14, BR03, BR04, BR05): Chuỗi hủy, giữ ghế mời, từ chối, quá hạn và xác nhận FIFO', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv1 = ctx.createUser({ name: 'SV 1', email: 'sv1@test.vn' });
    const sv2 = ctx.createUser({ name: 'SV 2', email: 'sv2@test.vn' });
    const sv3 = ctx.createUser({ name: 'SV 3', email: 'sv3@test.vn' });
    const sv4 = ctx.createUser({ name: 'SV 4', email: 'sv4@test.vn' });
    const sv5 = ctx.createUser({ name: 'SV 5', email: 'sv5@test.vn' });
    const sv6 = ctx.createUser({ name: 'SV 6', email: 'sv6@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Hàng Chờ',
        description: 'Kiểm thử vòng đời hàng chờ',
        speaker: 'TS. C',
        sessions: [
          {
            label: 'Ca Thực hành (capacity = 1)',
            location: 'Lab 1',
            capacity: 1,
            invite_window_minutes: 1440, // 24 giờ (BR04)
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-05T08:00:00.000Z',
            start_at: '2026-12-05T09:00:00.000Z',
            end_at: '2026-12-05T11:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // SV1 nhận chỗ, SV2..SV5 vào hàng chờ #1..#4
    const r1 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv1.token });
    assert.equal(r1.data.registration.status, 'CONFIRMED');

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

    // 1. SV3 (#2) chủ động rời hàng chờ -> SV4 lên #2, SV5 lên #3
    const cancelSv3 = await ctx.api(`/api/registrations/${r3.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv3.token,
    });
    assert.equal(cancelSv3.status, 200);

    const mySv4AfterLeave = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4AfterLeave.data.registrations[0].waitlist_no, 2);

    // 2. SV1 (CONFIRMED) hủy chỗ -> SV2 (#1) lập tức chuyển sang INVITED, SV4 lên #1, SV5 lên #2
    const cancelSv1 = await ctx.api(`/api/registrations/${r1.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv1.token,
    });
    assert.equal(cancelSv1.status, 200);
    assert.equal(cancelSv1.data.promotedCount, 1);

    const mySv2Invited = await ctx.api('/api/my-registrations', { token: sv2.token });
    assert.equal(mySv2Invited.data.registrations[0].status, 'INVITED');
    assert.ok(mySv2Invited.data.registrations[0].invite_expires_at);

    // Kiểm tra thông báo mời cho SV2 (F14)
    const notifSv2 = await ctx.api('/api/notifications', { token: sv2.token });
    assert.equal(
      notifSv2.data.notifications.some((n) => n.type === 'WAITLIST_INVITED'),
      true
    );

    // 3. F12: Khi SV2 đang giữ ghế mời (INVITED), SV6 mới đến đăng ký KHÔNG được cướp ghế mà phải vào cuối hàng chờ (#3)
    const r6 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv6.token,
    });
    assert.equal(r6.status, 201);
    assert.equal(r6.data.registration.status, 'WAITLISTED');
    assert.equal(r6.data.registration.waitlist_no, 3);

    // 4. F06: SV2 từ chối lời mời -> SV2 sang CANCELLED, SV4 (#1) lập tức sang INVITED
    const declineSv2 = await ctx.api(`/api/registrations/${r2.data.registration.id}/decline`, {
      method: 'POST',
      token: sv2.token,
    });
    assert.equal(declineSv2.status, 200);

    const mySv4Invited = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4Invited.data.registrations[0].status, 'INVITED');

    // 5. F13 & NFR02: Tua thời gian qua 24 giờ + 1 phút để lời mời của SV4 quá hạn, chạy job định kỳ
    ctx.advanceMinutes(1441);
    const sweepRes = await ctx.scheduler.runOnce();
    assert.equal(sweepRes.totalExpired, 1);
    assert.equal(sweepRes.totalPromoted, 1);

    // SV4 chuyển sang EXPIRED kèm thông báo hết hạn; SV5 (#1 kế tiếp) sang INVITED!
    const mySv4Expired = await ctx.api('/api/my-registrations', { token: sv4.token });
    assert.equal(mySv4Expired.data.registrations[0].status, 'EXPIRED');
    const notifSv4 = await ctx.api('/api/notifications', { token: sv4.token });
    assert.equal(
      notifSv4.data.notifications.some((n) => n.type === 'INVITE_EXPIRED'),
      true
    );

    const mySv5Invited = await ctx.api('/api/my-registrations', { token: sv5.token });
    assert.equal(mySv5Invited.data.registrations[0].status, 'INVITED');

    // 6. F06: SV5 xác nhận đúng hạn -> chuyển sang CONFIRMED!
    const confirmSv5 = await ctx.api(`/api/registrations/${r5.data.registration.id}/confirm`, {
      method: 'POST',
      token: sv5.token,
    });
    assert.equal(confirmSv5.status, 200);
    assert.equal(confirmSv5.data.registration.status, 'CONFIRMED');

    // 7. BR05: Tua thời gian qua giờ bắt đầu ca (2026-12-05T09:00Z), SV5 thử hủy chỗ -> bị chặn 400!
    ctx.advanceMinutes(6000);
    const lateCancel = await ctx.api(`/api/registrations/${r5.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv5.token,
    });
    assert.equal(lateCancel.status, 400);
    assert.equal(lateCancel.data.error, 'SESSION_ALREADY_STARTED');
  });

  it('F09, F14, BR07, BR08, NFR04 & Chỉ số nghiệm thu #4: Đổi lịch, chặn giảm sức chứa, tăng sức chứa tự mời và gửi thông báo đúng ca', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const svConfirmedA = ctx.createUser({ name: 'SV Ca A Có chỗ', email: 'svca1@test.vn' });
    const svInvitedA = ctx.createUser({ name: 'SV Ca A Được mời', email: 'svca2@test.vn' });
    const svWaitA1 = ctx.createUser({ name: 'SV Ca A Chờ 1', email: 'svca3@test.vn' });
    const svWaitA2 = ctx.createUser({ name: 'SV Ca A Chờ 2', email: 'svca4@test.vn' });
    const svOtherSessionB = ctx.createUser({ name: 'SV Ca B Khác', email: 'svcb1@test.vn' });
    const svHelper = ctx.createUser({ name: 'SV Helper', email: 'svhelp@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Đổi Lịch',
        description: 'Kiểm thử đổi lịch & thông báo cô lập theo ca',
        speaker: 'TS. D',
        sessions: [
          {
            label: 'Ca A',
            location: 'Phòng Cũ 101',
            capacity: 2,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-04T08:00:00.000Z',
            start_at: '2026-12-04T09:00:00.000Z',
            end_at: '2026-12-04T11:00:00.000Z',
          },
          {
            label: 'Ca B',
            location: 'Phòng 202',
            capacity: 2,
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

    // Tạo trạng thái Ca A: 1 CONFIRMED (svConfirmedA), 1 INVITED (svInvitedA), 2 WAITLISTED (svWaitA1, svWaitA2)
    await ctx.api(`/api/sessions/${sessionA}/register`, { method: 'POST', token: svConfirmedA.token });
    const rHelper = await ctx.api(`/api/sessions/${sessionA}/register`, { method: 'POST', token: svHelper.token });
    ctx.advanceMinutes(1);
    await ctx.api(`/api/sessions/${sessionA}/register`, { method: 'POST', token: svInvitedA.token });
    ctx.advanceMinutes(1);
    await ctx.api(`/api/sessions/${sessionA}/register`, { method: 'POST', token: svWaitA1.token });
    ctx.advanceMinutes(1);
    await ctx.api(`/api/sessions/${sessionA}/register`, { method: 'POST', token: svWaitA2.token });

    // Helper hủy để svInvitedA chuyển từ WAITLISTED sang INVITED
    await ctx.api(`/api/registrations/${rHelper.data.registration.id}/cancel`, {
      method: 'POST',
      token: svHelper.token,
    });

    // Đăng ký SV ở Ca B để kiểm tra không nhận nhầm thông báo của Ca A
    await ctx.api(`/api/sessions/${sessionB}/register`, {
      method: 'POST',
      token: svOtherSessionB.token,
    });

    // 1. BR08 & BR01: Giảm sức chứa Ca A xuống 1 (trong khi đang có 1 CONFIRMED + 1 INVITED = 2) -> bị chặn 400!
    const badReduce = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: { capacity: 1 },
    });
    assert.equal(badReduce.status, 400);
    assert.equal(badReduce.data.error, 'CAPACITY_BELOW_OCCUPIED');

    // 2. F09 & BR07 & Metric #4: Đổi giờ bắt đầu và địa điểm Ca A
    const updateRes = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: {
        location: 'Hội trường Mới B2-400',
        start_at: '2026-12-04T09:30:00.000Z',
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.notifiedCount, 2); // Đúng 2 người: svConfirmedA & svInvitedA

    // Kiểm tra hộp thư: svConfirmedA & svInvitedA CÓ thông báo SCHEDULE_CHANGED
    const notifConfirmedA = await ctx.api('/api/notifications', { token: svConfirmedA.token });
    assert.equal(
      notifConfirmedA.data.notifications.some((n) => n.type === 'SCHEDULE_CHANGED'),
      true
    );
    const notifInvitedA = await ctx.api('/api/notifications', { token: svInvitedA.token });
    assert.equal(
      notifInvitedA.data.notifications.some((n) => n.type === 'SCHEDULE_CHANGED'),
      true
    );

    // Kiểm tra hộp thư: svWaitA1 (đang chờ) và svOtherSessionB (ca khác) nhận ĐÚNG 0 thông báo đổi lịch!
    const notifWaitA1 = await ctx.api('/api/notifications', { token: svWaitA1.token });
    assert.equal(
      notifWaitA1.data.notifications.filter((n) => n.type === 'SCHEDULE_CHANGED').length,
      0
    );
    const notifOtherB = await ctx.api('/api/notifications', { token: svOtherSessionB.token });
    assert.equal(
      notifOtherB.data.notifications.filter((n) => n.type === 'SCHEDULE_CHANGED').length,
      0
    );

    // 3. BR08: Tăng sức chứa Ca A từ 2 lên 4 -> tự động mời luôn svWaitA1 và svWaitA2!
    const expandRes = await ctx.api(`/api/sessions/${sessionA}`, {
      method: 'PATCH',
      token: btc.token,
      body: { capacity: 4 },
    });
    assert.equal(expandRes.status, 200);
    assert.equal(expandRes.data.promotedCount, 2);

    // Kiểm tra lịch sử đổi lịch (NFR04)
    const detailA = await ctx.api(`/api/btc/sessions/${sessionA}`, { token: btc.token });
    assert.equal(detailA.data.session_changes.length, 3); // location, start_at, capacity
    assert.equal(detailA.data.rosters.invited.length, 3); // svInvitedA + svWaitA1 + svWaitA2
    assert.equal(detailA.data.rosters.waitlisted.length, 0);
  });

  it('F10, BR06, LN5 & F15, LN6: Điểm danh người có chỗ, tự động chuyển VẮNG khi kết thúc và tính đúng thống kê', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv1 = ctx.createUser({ name: 'SV 1', email: 'sv1@test.vn' });
    const sv2 = ctx.createUser({ name: 'SV 2', email: 'sv2@test.vn' });
    const sv3 = ctx.createUser({ name: 'SV 3', email: 'sv3@test.vn' });
    const sv4 = ctx.createUser({ name: 'SV 4', email: 'sv4@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Điểm Danh',
        description: 'Kiểm thử điểm danh & thống kê',
        speaker: 'TS. E',
        sessions: [
          {
            label: 'Ca Điểm Danh',
            location: 'P301',
            capacity: 2,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-01T10:00:00.000Z',
            start_at: '2026-12-01T10:30:00.000Z',
            end_at: '2026-12-01T12:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // sv1 đăng ký rồi hủy -> CANCELLED
    const r1 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv1.token });
    await ctx.api(`/api/registrations/${r1.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv1.token,
    });

    // sv2 & sv3 nhận 2 ghế chính thức (CONFIRMED); sv4 vào hàng chờ (WAITLISTED)
    const r2 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv2.token });
    const r3 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv3.token });
    const r4 = await ctx.api(`/api/sessions/${sessionId}/register`, { method: 'POST', token: sv4.token });

    assert.equal(r2.data.registration.status, 'CONFIRMED');
    assert.equal(r3.data.registration.status, 'CONFIRMED');
    assert.equal(r4.data.registration.status, 'WAITLISTED');

    // BR06: Thử điểm danh sv4 (đang chờ) hoặc sv1 (đã hủy) -> bị từ chối 400!
    const badCheckWaitlist = await ctx.api(`/api/btc/sessions/${sessionId}/attendance`, {
      method: 'POST',
      token: btc.token,
      body: { registration_id: r4.data.registration.id, status: 'ATTENDED' },
    });
    assert.equal(badCheckWaitlist.status, 400);
    assert.equal(badCheckWaitlist.data.error, 'NOT_CONFIRMED_SEAT');

    // Điểm danh sv2 CÓ MẶT (ATTENDED)
    const okCheck = await ctx.api(`/api/btc/sessions/${sessionId}/attendance`, {
      method: 'POST',
      token: btc.token,
      body: { registration_id: r2.data.registration.id, status: 'ATTENDED' },
    });
    assert.equal(okCheck.status, 200);
    assert.equal(okCheck.data.registration.status, 'ATTENDED');

    // LN5 Step 2: Khi ca kết thúc (sau 12:00Z), sv3 chưa điểm danh tự động chuyển sang VẮNG (NO_SHOW)
    ctx.advanceMinutes(300); // -> 13:00Z
    const detail = await ctx.api(`/api/btc/sessions/${sessionId}`, { token: btc.token });

    assert.deepEqual(detail.data.reconciliation, {
      capacity: 2,
      seat_holders: 2,
      attended: 1,
      no_show: 1,
      unchecked: 0,
    });

    // F15 & LN6: tổng đăng ký = 4 (sv1 hủy, sv2 tham dự, sv3 vắng, sv4 chờ)
    // Bỏ chỗ = hủy (1) + hết hạn (0) + vắng (1) = 2
    // Tỷ lệ tham dự = 1 / 2 = 50%
    assert.equal(detail.data.statistics.total_registrations, 4);
    assert.equal(detail.data.statistics.attended, 1);
    assert.equal(detail.data.statistics.no_show, 1);
    assert.equal(detail.data.statistics.cancelled, 1);
    assert.equal(detail.data.statistics.drop_off, 2);
    assert.equal(detail.data.statistics.attendance_rate, 50);
  });

  it('Quản lý Workshop & Ca (BTC): Chỉnh sửa thông tin workshop, xóa ca và xóa workshop có kiểm tra phân quyền', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv = ctx.createUser({ name: 'SV', email: 'sv@test.vn', role: 'SV' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Ban Đầu',
        description: 'Nội dung ban đầu',
        speaker: 'Diễn giả A',
        sessions: [
          {
            label: 'Ca 1',
            location: 'P101',
            capacity: 5,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-03T08:00:00.000Z',
            start_at: '2026-12-03T09:00:00.000Z',
            end_at: '2026-12-03T11:00:00.000Z',
          },
          {
            label: 'Ca 2',
            location: 'P102',
            capacity: 5,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-04T08:00:00.000Z',
            start_at: '2026-12-04T09:00:00.000Z',
            end_at: '2026-12-04T11:00:00.000Z',
          },
        ],
      },
    });
    const wsId = wsRes.data.workshop.id;
    const s1Id = wsRes.data.workshop.sessions[0].id;

    // SV không được sửa/xóa workshop hoặc xóa ca -> 403
    const svPatch = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'PATCH',
      token: sv.token,
      body: { title: 'Hack' },
    });
    assert.equal(svPatch.status, 403);

    const svDeleteWs = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'DELETE',
      token: sv.token,
    });
    assert.equal(svDeleteWs.status, 403);

    const svDeleteSess = await ctx.api(`/api/sessions/${s1Id}`, {
      method: 'DELETE',
      token: sv.token,
    });
    assert.equal(svDeleteSess.status, 403);

    // BTC sửa workshop -> 200
    const btcPatch = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'PATCH',
      token: btc.token,
      body: {
        title: 'Workshop Đã Cập Nhật',
        speaker: 'TS. B',
        description: 'Nội dung mới',
      },
    });
    assert.equal(btcPatch.status, 200);
    assert.equal(btcPatch.data.workshop.title, 'Workshop Đã Cập Nhật');
    assert.equal(btcPatch.data.workshop.speaker, 'TS. B');

    // BTC xóa Ca 1 -> còn lại 1 ca
    const delSess = await ctx.api(`/api/sessions/${s1Id}`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(delSess.status, 200);

    const listAfterSessDel = await ctx.api('/api/workshops', { token: btc.token });
    assert.equal(listAfterSessDel.data.workshops[0].sessions.length, 1);

    // BTC xóa Workshop -> danh sách trống
    const delWs = await ctx.api(`/api/workshops/${wsId}`, {
      method: 'DELETE',
      token: btc.token,
    });
    assert.equal(delWs.status, 200);

    const listAfterWsDel = await ctx.api('/api/workshops', { token: btc.token });
    assert.equal(listAfterWsDel.data.workshops.length, 0);
  });

  it('Logic ghế ngồi & điểm danh nâng cao: Chọn ghế theo sơ đồ, chuyển ghế cho hàng chờ, dồn ghế khi giảm sức chứa và chỉnh sửa điểm danh sau kết thúc', async () => {
    const btc = ctx.createUser({ name: 'BTC', email: 'btc@test.vn', role: 'BTC' });
    const sv1 = ctx.createUser({ name: 'SV 1', email: 'sv1@test.vn' });
    const sv2 = ctx.createUser({ name: 'SV 2', email: 'sv2@test.vn' });
    const sv3 = ctx.createUser({ name: 'SV 3', email: 'sv3@test.vn' });
    const sv4 = ctx.createUser({ name: 'SV 4', email: 'sv4@test.vn' });

    const wsRes = await ctx.api('/api/workshops', {
      method: 'POST',
      token: btc.token,
      body: {
        title: 'Workshop Ghế Ngồi',
        description: 'Kiểm thử gán số ghế & chốt điểm danh',
        speaker: 'TS. F',
        sessions: [
          {
            label: 'Ca Sơ Đồ Ghế',
            location: 'P401',
            capacity: 4,
            reg_open_at: '2026-12-01T07:00:00.000Z',
            reg_close_at: '2026-12-01T10:00:00.000Z',
            start_at: '2026-12-01T10:30:00.000Z',
            end_at: '2026-12-01T12:00:00.000Z',
          },
        ],
      },
    });
    const sessionId = wsRes.data.workshop.sessions[0].id;

    // 1. Chặn chốt điểm danh khi ca chưa bắt đầu (now = 08:00 < 10:30)
    const earlyFinalize = await ctx.api(`/api/btc/sessions/${sessionId}/finalize-attendance`, {
      method: 'POST',
      token: btc.token,
    });
    assert.equal(earlyFinalize.status, 400);
    assert.equal(earlyFinalize.data.error, 'SESSION_NOT_STARTED');

    // 2. SV1 chọn ghế #4, SV2 cũng chọn ghế #4 (đồng thời/liền sau) -> SV1 được ghế #4, SV2 tự động được ghế trống #1
    const r1 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv1.token,
      body: { seat_no: 4 },
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.registration.seat_no, 4);

    const r2 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv2.token,
      body: { seat_no: 4 },
    });
    assert.equal(r2.status, 201);
    assert.equal(r2.data.registration.seat_no, 1);

    // 3. BTC giảm sức chứa từ 4 xuống 2 (đang có 2 người: SV2 ở ghế #1, SV1 ở ghế #4) -> SV1 phải được dồn vào ghế #2!
    const shrinkRes = await ctx.api(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      token: btc.token,
      body: { capacity: 2 },
    });
    assert.equal(shrinkRes.status, 200);

    const mySv1 = await ctx.api('/api/my-registrations', { token: sv1.token });
    assert.equal(mySv1.data.registrations[0].seat_no, 2);

    // 4. SV3 vào hàng chờ (#1), SV1 hủy ghế #2 -> SV3 được mời giữ đúng ghế #2!
    const r3 = await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv3.token,
    });
    assert.equal(r3.data.registration.status, 'WAITLISTED');
    assert.equal(r3.data.registration.seat_no, null);

    await ctx.api(`/api/registrations/${r1.data.registration.id}/cancel`, {
      method: 'POST',
      token: sv1.token,
    });

    const mySv3 = await ctx.api('/api/my-registrations', { token: sv3.token });
    assert.equal(mySv3.data.registrations[0].status, 'INVITED');
    assert.equal(mySv3.data.registrations[0].seat_no, 2);

    // 5. SV4 vào hàng chờ; ca kết thúc -> SV2 (CONFIRMED) sang NO_SHOW, BTC vẫn sửa được SV2 từ NO_SHOW -> ATTENDED!
    await ctx.api(`/api/sessions/${sessionId}/register`, {
      method: 'POST',
      token: sv4.token,
    });
    ctx.advanceMinutes(300); // 13:00Z (sau end_at 12:00Z)
    const detailAfterEnd = await ctx.api(`/api/btc/sessions/${sessionId}`, { token: btc.token });
    assert.equal(detailAfterEnd.data.rosters.confirmed[0].status, 'NO_SHOW');

    const fixAttendance = await ctx.api(`/api/btc/sessions/${sessionId}/attendance`, {
      method: 'POST',
      token: btc.token,
      body: { registration_id: r2.data.registration.id, status: 'ATTENDED' },
    });
    assert.equal(fixAttendance.status, 200);
    assert.equal(fixAttendance.data.registration.status, 'ATTENDED');
  });
});
