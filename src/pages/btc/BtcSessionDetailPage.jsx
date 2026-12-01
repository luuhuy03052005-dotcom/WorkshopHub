import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCheck,
  ClipboardCheck,
  History,
  ListChecks,
  MapPin,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  Users,
  X,
} from 'lucide-react';
import {
  apiFetch,
  formatDateTime,
  fromDateTimeLocalValue,
  toDateTimeLocalValue,
} from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  CountdownTimer,
  SessionPhaseBadge,
  StatusBadge,
} from '../../components/StatusBadge.jsx';
import { SeatMap } from '../../components/SeatMap.jsx';

const FIELD_VI_LABELS = {
  label: 'Tên ca',
  location: 'Địa điểm',
  capacity: 'Sức chứa',
  start_at: 'Giờ bắt đầu',
  end_at: 'Giờ kết thúc',
  reg_open_at: 'Mở đăng ký',
  reg_close_at: 'Đóng đăng ký',
  invite_window_minutes: 'Thời hạn xác nhận (phút)',
};

function formatChangeVal(field, val) {
  if (['start_at', 'end_at', 'reg_open_at', 'reg_close_at'].includes(field)) {
    return formatDateTime(val);
  }
  return val;
}

export function BtcSessionDetailPage() {
  const { sessionId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showToast } = useAuth();

  const initialTab = searchParams.get('tab') || 'rosters';
  const [activeTab, setActiveTab] = useState(initialTab);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyRegId, setBusyRegId] = useState(null);
  const [finalizing, setFinalizing] = useState(false);
  const [attendanceFilter, setAttendanceFilter] = useState('');

  const [editForm, setEditForm] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [selectedSeatInfo, setSelectedSeatInfo] = useState(null);

  const loadDetail = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiFetch(`/api/btc/sessions/${sessionId}`);
        setDetail(data);
        setEditForm((prev) => {
          if (prev && silent) return prev;
          return {
            label: data.session.label,
            location: data.session.location,
            capacity: data.session.capacity,
            invite_window_minutes: data.session.invite_window_minutes,
            reg_open_at: toDateTimeLocalValue(data.session.reg_open_at),
            reg_close_at: toDateTimeLocalValue(data.session.reg_close_at),
            start_at: toDateTimeLocalValue(data.session.start_at),
            end_at: toDateTimeLocalValue(data.session.end_at),
          };
        });
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [sessionId, showToast]
  );

  useEffect(() => {
    void loadDetail();
    const timer = setInterval(() => {
      void loadDetail(true);
    }, 10_000);
    return () => clearInterval(timer);
  }, [loadDetail]);

  const switchTab = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId }, { replace: true });
  };

  const handleMarkAttendance = async (regId, status) => {
    setBusyRegId(regId);
    try {
      await apiFetch(`/api/btc/sessions/${sessionId}/attendance`, {
        method: 'POST',
        body: { registration_id: regId, status },
      });
      await loadDetail(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusyRegId(null);
    }
  };

  const handleFinalizeAttendance = async () => {
    if (
      !window.confirm(
        'Chốt điểm danh ca này? Các sinh viên chưa điểm danh sẽ được ghi nhận vắng mặt.'
      )
    ) {
      return;
    }
    setFinalizing(true);
    try {
      await apiFetch(`/api/btc/sessions/${sessionId}/finalize-attendance`, {
        method: 'POST',
      });
      showToast('Đã chốt danh sách điểm danh.');
      await loadDetail(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setFinalizing(false);
    }
  };

  const handleSaveSessionEdit = async (e) => {
    e.preventDefault();
    if (!editForm) return;
    setSavingEdit(true);
    try {
      const res = await apiFetch(`/api/sessions/${sessionId}`, {
        method: 'PATCH',
        body: {
          label: editForm.label,
          location: editForm.location,
          capacity: Number(editForm.capacity),
          invite_window_minutes: Number(editForm.invite_window_minutes),
          reg_open_at: fromDateTimeLocalValue(editForm.reg_open_at),
          reg_close_at: fromDateTimeLocalValue(editForm.reg_close_at),
          start_at: fromDateTimeLocalValue(editForm.start_at),
          end_at: fromDateTimeLocalValue(editForm.end_at),
        },
      });

      showToast(
        res.changes.length === 0 ? 'Không có thay đổi.' : 'Đã lưu cập nhật thông tin ca.'
      );
      await loadDetail();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 text-center text-sm text-slate-500">
        Đang tải...
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
          <h2 className="text-base font-bold text-slate-900">
            Không tìm thấy ca workshop
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Ca này có thể đã bị xóa hoặc không tồn tại.
          </p>
          <Link
            to="/btc/workshops"
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Quay lại danh sách Workshop
          </Link>
        </div>
      </div>
    );
  }

  const { session, rosters, reconciliation, statistics, session_changes, registration_history } =
    detail;

  const filteredSeatHolders = rosters.confirmed.filter((r) => {
    const q = attendanceFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      r.full_name.toLowerCase().includes(q) ||
      r.email.toLowerCase().includes(q) ||
      (r.student_code || '').toLowerCase().includes(q)
    );
  });

  const minAllowedCapacity =
    rosters.confirmed.length + rosters.invited.length || 1;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6">
        <Link
          to="/btc/workshops"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Danh sách Workshop
        </Link>

        <div className="mt-3 flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:flex-row lg:items-center">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-indigo-600">
                {session.workshop_title}
              </span>
              <SessionPhaseBadge phase={session.phase} label={session.phase_label} />
              {session.attendance_finalized === 1 && (
                <span className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-700 ring-1 ring-inset ring-teal-600/20">
                  Đã chốt điểm danh
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold text-slate-900">{session.label}</h1>
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5 text-slate-400" />
                {formatDateTime(session.start_at)} – {formatDateTime(session.end_at)}
              </span>
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {session.location}
              </span>
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5 text-slate-400" />
                Đã giữ: <strong>{session.seats_held}/{session.capacity}</strong> · Trống:{' '}
                <strong>{session.remaining_seats}</strong>
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadDetail()}
            className="inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:self-auto"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Tải lại
          </button>
        </div>
      </div>

      <div className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          {
            id: 'rosters',
            label: 'Danh sách đăng ký',
            icon: ListChecks,
          },
          {
            id: 'attendance',
            label: 'Điểm danh',
            icon: ClipboardCheck,
          },
          {
            id: 'edit',
            label: 'Cài đặt ca',
            icon: Settings2,
          },
          {
            id: 'audit',
            label: 'Lịch sử hoạt động',
            icon: History,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => switchTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                active
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'rosters' && (
        <div className="space-y-6">
          {/* Auditorium Seat Map Overview */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <div className="mb-4 flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Sơ đồ ghế ngồi ({session.seats_held}/{session.capacity} ghế đang giữ)
                </h2>
                <p className="text-xs text-slate-500">
                  Chọn vào từng ghế để xem thông tin người giữ chỗ
                </p>
              </div>
              {selectedSeatInfo && (
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs">
                  <span className="font-bold text-indigo-700">
                    Ghế {selectedSeatInfo.label}
                  </span>
                  <span className="font-semibold text-slate-900">
                    {selectedSeatInfo.holder.full_name}
                  </span>
                  {selectedSeatInfo.holder.student_code && (
                    <span className="text-slate-500">
                      ({selectedSeatInfo.holder.student_code})
                    </span>
                  )}
                  <StatusBadge status={selectedSeatInfo.holder.status} />
                </div>
              )}
            </div>

            <SeatMap
              capacity={session.capacity}
              holders={rosters.confirmed}
              invitedHolders={rosters.invited}
              selectedSeatIndex={selectedSeatInfo?.index ?? null}
              onSelectSeat={(index, meta) =>
                setSelectedSeatInfo({
                  index,
                  label: meta.label,
                  holder: meta.holder,
                })
              }
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
                <h2 className="text-sm font-bold text-slate-900">
                  Có chỗ ({rosters.confirmed.length}/{session.capacity})
                </h2>
                <StatusBadge status="CONFIRMED" />
              </div>
              <div className="divide-y divide-slate-100">
                {rosters.confirmed.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500">Chưa có sinh viên.</p>
                ) : (
                  rosters.confirmed.map((r, idx) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 px-5 py-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          {idx + 1}. {r.full_name}
                        </p>
                        <p className="text-xs text-slate-500">
                          {r.student_code ? `${r.student_code} · ` : ''}
                          {r.email}
                        </p>
                      </div>
                      <StatusBadge status={r.status} />
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
                <h2 className="text-sm font-bold text-slate-900">
                  Đang được mời ({rosters.invited.length})
                </h2>
                <StatusBadge status="INVITED" />
              </div>
              <div className="divide-y divide-slate-100">
                {rosters.invited.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500">Không có lời mời đang chờ.</p>
                ) : (
                  rosters.invited.map((r) => (
                    <div key={r.id} className="space-y-1 px-5 py-3.5">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-semibold text-slate-900">{r.full_name}</p>
                        <CountdownTimer
                          expiresAt={r.invite_expires_at}
                          onExpire={() => loadDetail(true)}
                        />
                      </div>
                      <p className="text-xs text-slate-500">
                        {r.student_code ? `${r.student_code} · ` : ''}
                        {r.email}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Hạn: {formatDateTime(r.invite_expires_at)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
                <h2 className="text-sm font-bold text-slate-900">
                  Danh sách chờ ({rosters.waitlisted.length})
                </h2>
                <StatusBadge status="WAITLISTED" />
              </div>
              <div className="divide-y divide-slate-100">
                {rosters.waitlisted.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500">Danh sách chờ trống.</p>
                ) : (
                  rosters.waitlisted.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 px-5 py-3.5">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">
                          <span className="mr-1.5 inline-flex h-5 min-w-[24px] items-center justify-center rounded bg-indigo-600 px-1.5 text-xs font-bold text-white">
                            #{r.waitlist_no}
                          </span>
                          {r.full_name}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {r.email} · {formatDateTime(r.created_at)}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {rosters.inactive.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">
                Đã hủy / Hết hạn ({rosters.inactive.length})
              </h3>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {rosters.inactive.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-2.5"
                  >
                    <div>
                      <p className="text-xs font-semibold text-slate-800">{r.full_name}</p>
                      <p className="text-[11px] text-slate-500">{r.email}</p>
                    </div>
                    <StatusBadge status={r.status} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'attendance' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-xs font-medium text-slate-500">Sức chứa</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">
                {reconciliation.capacity}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-xs font-medium text-slate-500">Có chỗ</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700">
                {reconciliation.seat_holders}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-xs font-medium text-slate-500">Có mặt</p>
              <p className="mt-1 text-2xl font-bold text-teal-700">
                {reconciliation.attended}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-xs font-medium text-slate-500">Vắng mặt</p>
              <p className="mt-1 text-2xl font-bold text-rose-600">
                {reconciliation.no_show}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
              <p className="text-xs font-medium text-slate-500">Chưa điểm danh</p>
              <p className="mt-1 text-2xl font-bold text-slate-700">
                {reconciliation.unchecked}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-5 sm:flex-row sm:items-center">
              <h2 className="text-base font-bold text-slate-900">Danh sách điểm danh</h2>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={attendanceFilter}
                    onChange={(e) => setAttendanceFilter(e.target.value)}
                    placeholder="Tìm sinh viên..."
                    className="rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                {session.attendance_finalized === 0 &&
                  new Date(session.start_at).getTime() <= Date.now() && (
                    <button
                      type="button"
                      disabled={finalizing}
                      onClick={handleFinalizeAttendance}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      <CheckCheck className="h-3.5 w-3.5" />
                      {finalizing ? 'Đang chốt...' : 'Chốt điểm danh'}
                    </button>
                  )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="px-5 py-3">STT</th>
                    <th className="px-5 py-3">Họ và tên</th>
                    <th className="px-5 py-3">MSSV / Email</th>
                    <th className="px-5 py-3">Trạng thái</th>
                    <th className="px-5 py-3 text-right">Điểm danh</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSeatHolders.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-500">
                        Không có sinh viên trong danh sách.
                      </td>
                    </tr>
                  ) : (
                    filteredSeatHolders.map((r, idx) => (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 text-xs font-semibold text-slate-500">
                          {idx + 1}
                        </td>
                        <td className="px-5 py-3.5 font-semibold text-slate-900">
                          {r.full_name}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600">
                          {r.student_code ? `${r.student_code} · ` : ''}
                          {r.email}
                        </td>
                        <td className="px-5 py-3.5">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyRegId === r.id}
                              onClick={() => handleMarkAttendance(r.id, 'ATTENDED')}
                              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                                r.status === 'ATTENDED'
                                  ? 'bg-teal-600 text-white'
                                  : 'border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100'
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" />
                              Có mặt
                            </button>
                            <button
                              type="button"
                              disabled={busyRegId === r.id}
                              onClick={() => handleMarkAttendance(r.id, 'NO_SHOW')}
                              className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                                r.status === 'NO_SHOW'
                                  ? 'bg-rose-600 text-white'
                                  : 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                              }`}
                            >
                              <X className="h-3.5 w-3.5" />
                              Vắng
                            </button>
                            {r.status !== 'CONFIRMED' && session.attendance_finalized === 0 && (
                              <button
                                type="button"
                                disabled={busyRegId === r.id}
                                onClick={() => handleMarkAttendance(r.id, 'CONFIRMED')}
                                title="Hoàn tác"
                                className="inline-flex items-center rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'edit' && editForm && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="text-base font-bold text-slate-900">Thông tin ca</h2>

              <form onSubmit={handleSaveSessionEdit} className="mt-5 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Tên ca
                    </label>
                    <input
                      type="text"
                      required
                      value={editForm.label}
                      onChange={(e) =>
                        setEditForm({ ...editForm, label: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Địa điểm
                    </label>
                    <input
                      type="text"
                      required
                      value={editForm.location}
                      onChange={(e) =>
                        setEditForm({ ...editForm, location: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Sức chứa (tối thiểu {minAllowedCapacity})
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={editForm.capacity}
                      onChange={(e) =>
                        setEditForm({ ...editForm, capacity: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Thời hạn xác nhận lời mời (phút)
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={editForm.invite_window_minutes}
                      onChange={(e) =>
                        setEditForm({
                          ...editForm,
                          invite_window_minutes: e.target.value,
                        })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Mở đăng ký
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editForm.reg_open_at}
                      onChange={(e) =>
                        setEditForm({ ...editForm, reg_open_at: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Đóng đăng ký
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editForm.reg_close_at}
                      onChange={(e) =>
                        setEditForm({ ...editForm, reg_close_at: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Giờ bắt đầu
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editForm.start_at}
                      onChange={(e) =>
                        setEditForm({ ...editForm, start_at: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Giờ kết thúc
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editForm.end_at}
                      onChange={(e) =>
                        setEditForm({ ...editForm, end_at: e.target.value })
                      }
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Save className="h-4 w-4" />
                    {savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h3 className="text-base font-bold text-slate-900">
                Lịch sử cập nhật ({session_changes.length})
              </h3>

              <div className="mt-4 max-h-96 space-y-3 overflow-y-auto">
                {session_changes.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    Chưa có thay đổi nào.
                  </p>
                ) : (
                  session_changes.map((ch) => (
                    <div
                      key={ch.id}
                      className="rounded-xl border border-slate-100 bg-slate-50 p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-indigo-700">
                          {FIELD_VI_LABELS[ch.field_name] || ch.field_name}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {formatDateTime(ch.created_at)}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-700">
                        <span className="line-through text-slate-400">
                          {formatChangeVal(ch.field_name, ch.old_value)}
                        </span>{' '}
                        →{' '}
                        <strong className="text-slate-900">
                          {formatChangeVal(ch.field_name, ch.new_value)}
                        </strong>
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">{ch.actor_name}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Lượt đăng ký</p>
              <p className="mt-1 text-xl font-bold text-slate-900">
                {statistics.total_registrations}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Có chỗ</p>
              <p className="mt-1 text-xl font-bold text-emerald-700">
                {statistics.seat_holders}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Tham dự</p>
              <p className="mt-1 text-xl font-bold text-teal-700">{statistics.attended}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Vắng mặt</p>
              <p className="mt-1 text-xl font-bold text-rose-600">{statistics.no_show}</p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Bỏ chỗ</p>
              <p className="mt-1 text-xl font-bold text-amber-700">
                {statistics.drop_off}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs text-slate-500">Tỷ lệ tham dự</p>
              <p className="mt-1 text-xl font-bold text-indigo-700">
                {statistics.attendance_rate}%
              </p>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
            <div className="border-b border-slate-100 px-6 py-4">
              <h2 className="text-base font-bold text-slate-900">Nhật ký trạng thái</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                <thead className="bg-slate-50 font-bold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Thời gian</th>
                    <th className="px-5 py-3">Sinh viên</th>
                    <th className="px-5 py-3">Trạng thái</th>
                    <th className="px-5 py-3">Thực hiện bởi</th>
                    <th className="px-5 py-3">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {registration_history.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                        Chưa có dữ liệu.
                      </td>
                    </tr>
                  ) : (
                    registration_history.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50/70">
                        <td className="whitespace-nowrap px-5 py-3 text-slate-500">
                          {formatDateTime(h.created_at)}
                        </td>
                        <td className="px-5 py-3 font-semibold text-slate-900">
                          {h.student_name}
                          {h.student_code && (
                            <span className="ml-1 font-normal text-slate-500">
                              ({h.student_code})
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {h.old_status ? (
                              <StatusBadge status={h.old_status} />
                            ) : (
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                                Mới
                              </span>
                            )}
                            <span className="text-slate-400">→</span>
                            <StatusBadge status={h.new_status} />
                          </div>
                        </td>
                        <td className="px-5 py-3 text-slate-600">
                          {h.actor_name || 'Tự động'}
                        </td>
                        <td className="px-5 py-3 text-slate-600">{h.reason}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
