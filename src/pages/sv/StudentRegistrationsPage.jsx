import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  MapPin,
  RefreshCw,
  Ticket,
  Trash2,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  CountdownTimer,
  SessionPhaseBadge,
  StatusBadge,
} from '../../components/StatusBadge.jsx';
import { formatSeatLabel } from '../../components/SeatMap.jsx';

export function StudentRegistrationsPage() {
  const { showToast, refreshNotifications } = useAuth();
  const [registrations, setRegistrations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [detailReg, setDetailReg] = useState(null);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setDetailReg(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadRegistrations = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await apiFetch('/api/my-registrations');
      setRegistrations(data.registrations || []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadRegistrations();
    const timer = setInterval(() => {
      void loadRegistrations(true);
    }, 10_000);
    return () => clearInterval(timer);
  }, [loadRegistrations]);

  const handleConfirm = async (id) => {
    setBusyId(id);
    try {
      await apiFetch(`/api/registrations/${id}/confirm`, { method: 'POST' });
      showToast('Đã xác nhận chỗ tham dự.');
      await Promise.all([loadRegistrations(true), refreshNotifications()]);
    } catch (err) {
      showToast(err.message, 'error');
      await loadRegistrations(true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDecline = async (id) => {
    if (!window.confirm('Từ chối lời mời tham dự ca này?')) {
      return;
    }
    setBusyId(id);
    try {
      await apiFetch(`/api/registrations/${id}/decline`, { method: 'POST' });
      showToast('Đã từ chối lời mời.');
      await Promise.all([loadRegistrations(true), refreshNotifications()]);
    } catch (err) {
      showToast(err.message, 'error');
      await loadRegistrations(true);
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (reg) => {
    const promptMsg =
      reg.status === 'WAITLISTED'
        ? 'Rời khỏi danh sách chờ của ca này?'
        : 'Hủy đăng ký tham dự ca này?';
    if (!window.confirm(promptMsg)) return;

    setBusyId(reg.id);
    try {
      await apiFetch(`/api/registrations/${reg.id}/cancel`, { method: 'POST' });
      showToast(
        reg.status === 'WAITLISTED' ? 'Đã rời danh sách chờ.' : 'Đã hủy đăng ký.'
      );
      await Promise.all([loadRegistrations(true), refreshNotifications()]);
    } catch (err) {
      showToast(err.message, 'error');
      await loadRegistrations(true);
    } finally {
      setBusyId(null);
    }
  };

  const nowMs = Date.now();
  const invitedList = registrations.filter((r) => r.status === 'INVITED');
  const activeList = registrations.filter(
    (r) =>
      r.status === 'CONFIRMED' ||
      (r.status === 'WAITLISTED' && new Date(r.end_at).getTime() > nowMs)
  );
  const historyList = registrations.filter(
    (r) =>
      ['ATTENDED', 'NO_SHOW', 'CANCELLED', 'EXPIRED'].includes(r.status) ||
      (r.status === 'WAITLISTED' && new Date(r.end_at).getTime() <= nowMs)
  );

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Đăng ký của tôi
        </h1>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadRegistrations()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tải lại
          </button>
          <Link
            to="/sv/workshops"
            className="inline-flex items-center rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            Xem lịch workshop
          </Link>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Đang tải...
        </div>
      ) : registrations.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-sm font-medium text-slate-600">
            Bạn chưa đăng ký ca workshop nào.
          </p>
          <Link
            to="/sv/workshops"
            className="mt-4 inline-flex items-center rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            Xem danh sách ca đang mở
          </Link>
        </div>
      ) : (
        <div className="space-y-8">
          {invitedList.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-bold text-amber-800">
                Lời mời chờ xác nhận ({invitedList.length})
              </h2>
              <div className="space-y-4">
                {invitedList.map((reg) => (
                  <div
                    key={reg.id}
                    className="rounded-2xl border border-amber-300 bg-amber-50/50 p-5"
                  >
                    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={reg.status} size="md" />
                          {reg.seat_no && (
                            <span className="rounded-lg bg-white px-2.5 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
                              Ghế {formatSeatLabel(reg.seat_no, reg.capacity)}
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-bold text-slate-900">
                          {reg.workshop_title} —{' '}
                          <span className="text-indigo-700">{reg.session_label}</span>
                        </h3>
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5 text-slate-400" />
                            {formatDateTime(reg.start_at)} – {formatDateTime(reg.end_at)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3.5 w-3.5 text-slate-400" />
                            {reg.location}
                          </span>
                        </div>
                        <div className="inline-flex items-center gap-2 rounded-lg bg-white px-3 py-1.5 text-xs ring-1 ring-amber-200">
                          <Clock className="h-3.5 w-3.5 text-amber-600" />
                          <span className="text-slate-700">Còn lại:</span>
                          <CountdownTimer
                            expiresAt={reg.invite_expires_at}
                            onExpire={() => loadRegistrations(true)}
                          />
                          <span className="text-slate-400">
                            (hạn {formatDateTime(reg.invite_expires_at)})
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDetailReg(reg)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          <Eye className="h-4 w-4" />
                          Xem chi tiết
                        </button>
                        <button
                          type="button"
                          disabled={busyId === reg.id}
                          onClick={() => handleConfirm(reg.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          Xác nhận chỗ
                        </button>
                        <button
                          type="button"
                          disabled={busyId === reg.id}
                          onClick={() => handleDecline(reg.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <XCircle className="h-4 w-4" />
                          Từ chối
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="mb-3 text-sm font-bold text-slate-800">
              Đang đăng ký ({activeList.length})
            </h2>
            {activeList.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                Chưa có ca nào đang giữ chỗ hoặc chờ.
              </div>
            ) : (
              <div className="space-y-3">
                {activeList.map((reg) => {
                  const hasStarted = new Date(reg.start_at).getTime() <= Date.now();
                  return (
                    <div
                      key={reg.id}
                      className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center"
                    >
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge
                            status={reg.status}
                            waitlistNo={reg.waitlist_no}
                            size="md"
                          />
                          {reg.seat_no && (
                            <span className="rounded-lg bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                              Ghế {formatSeatLabel(reg.seat_no, reg.capacity)}
                            </span>
                          )}
                          {reg.status === 'WAITLISTED' && (
                            <span className="text-xs font-medium text-indigo-700">
                              Thứ tự chờ #{reg.waitlist_no}
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-bold text-slate-900">
                          {reg.workshop_title} —{' '}
                          <span className="text-indigo-700">{reg.session_label}</span>
                        </h3>
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3.5 w-3.5 text-slate-400" />
                            {formatDateTime(reg.start_at)} – {formatDateTime(reg.end_at)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3.5 w-3.5 text-slate-400" />
                            {reg.location}
                          </span>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDetailReg(reg)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Xem chi tiết
                        </button>
                        {hasStarted ? (
                          <span className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-500">
                            Đã bắt đầu
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === reg.id}
                            onClick={() => handleCancel(reg)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {reg.status === 'WAITLISTED' ? 'Rời hàng chờ' : 'Hủy đăng ký'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {historyList.length > 0 && (
            <section>
              <h2 className="mb-3 text-sm font-bold text-slate-600">
                Lịch sử ({historyList.length})
              </h2>
              <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                {historyList.map((reg) => {
                  const seatLabel = reg.seat_no
                    ? formatSeatLabel(reg.seat_no, reg.capacity, reg.seat_cols)
                    : null;
                  return (
                    <div
                      key={reg.id}
                      className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-slate-800">
                            {reg.workshop_title} — {reg.session_label}
                          </p>
                          {reg.session_phase_label && (
                            <SessionPhaseBadge
                              phase={reg.session_phase}
                              label={reg.session_phase_label}
                            />
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {formatDateTime(reg.start_at)} · {reg.location}
                          {seatLabel ? ` · Ghế ${seatLabel}` : ''}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <StatusBadge status={reg.status} />
                        <button
                          type="button"
                          onClick={() => setDetailReg(reg)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Xem chi tiết
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {detailReg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="Chi tiết đăng ký"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <p className="text-xs font-semibold text-indigo-600">
                  {detailReg.workshop_title}
                </p>
                <h2 className="mt-0.5 text-lg font-bold text-slate-900">
                  {detailReg.session_label}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailReg(null)}
                aria-label="Đóng"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={detailReg.status}
                  waitlistNo={detailReg.waitlist_no}
                  size="md"
                />
                {detailReg.session_phase_label && (
                  <SessionPhaseBadge
                    phase={detailReg.session_phase}
                    label={detailReg.session_phase_label}
                  />
                )}
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-slate-600">
                  <Ticket className="h-4 w-4 text-indigo-600" />
                  Ghế đã đặt
                </span>
                <span className="font-bold text-slate-900">
                  {detailReg.seat_no
                    ? `Ghế ${formatSeatLabel(
                        detailReg.seat_no,
                        detailReg.capacity,
                        detailReg.seat_cols
                      )}`
                    : detailReg.status === 'WAITLISTED'
                    ? `Hàng chờ #${detailReg.waitlist_no}`
                    : 'Không có ghế'}
                </span>
              </div>

              <div className="space-y-2 text-xs text-slate-600">
                {detailReg.workshop_speaker && (
                  <p className="flex items-center gap-2">
                    <User className="h-3.5 w-3.5 text-slate-400" />
                    Diễn giả: <strong className="text-slate-800">{detailReg.workshop_speaker}</strong>
                  </p>
                )}
                <p className="flex items-center gap-2">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  {formatDateTime(detailReg.start_at)} – {formatDateTime(detailReg.end_at)}
                </p>
                <p className="flex items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {detailReg.location}
                </p>
                <p className="flex items-center gap-2">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  Đăng ký lúc: {formatDateTime(detailReg.created_at)}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
                {['CONFIRMED', 'WAITLISTED'].includes(detailReg.status) &&
                  new Date(detailReg.start_at).getTime() > Date.now() && (
                    <button
                      type="button"
                      disabled={busyId === detailReg.id}
                      onClick={async () => {
                        await handleCancel(detailReg);
                        setDetailReg(null);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {detailReg.status === 'WAITLISTED' ? 'Rời hàng chờ' : 'Hủy đăng ký'}
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setDetailReg(null)}
                  className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
