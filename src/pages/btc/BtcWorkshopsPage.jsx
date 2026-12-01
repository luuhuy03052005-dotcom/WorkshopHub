import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  CalendarPlus,
  ClipboardCheck,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  User,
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
import { SessionPhaseBadge } from '../../components/StatusBadge.jsx';

function buildDefaultSessionForm() {
  const now = Date.now();
  const openIso = new Date(now - 15 * 60 * 1000).toISOString();
  const closeIso = new Date(now + 24 * 3600 * 1000).toISOString();
  const startIso = new Date(now + 26 * 3600 * 1000).toISOString();
  const endIso = new Date(now + 28 * 3600 * 1000).toISOString();
  return {
    label: 'Ca 1 — Sáng',
    location: 'Phòng B1-201',
    capacity: 20,
    invite_window_minutes: 1440,
    reg_open_at: toDateTimeLocalValue(openIso),
    reg_close_at: toDateTimeLocalValue(closeIso),
    start_at: toDateTimeLocalValue(startIso),
    end_at: toDateTimeLocalValue(endIso),
  };
}

export function BtcWorkshopsPage() {
  const { showToast } = useAuth();
  const [workshops, setWorkshops] = useState([]);
  const [loading, setLoading] = useState(true);

  // Create Workshop modal
  const [wsModalOpen, setWsModalOpen] = useState(false);
  const [wsTitle, setWsTitle] = useState('');
  const [wsSpeaker, setWsSpeaker] = useState('');
  const [wsDescription, setWsDescription] = useState('');
  const [wsFirstSession, setWsFirstSession] = useState(() => buildDefaultSessionForm());
  const [submittingWs, setSubmittingWs] = useState(false);

  // Edit Workshop modal
  const [editingWorkshop, setEditingWorkshop] = useState(null);
  const [editWsTitle, setEditWsTitle] = useState('');
  const [editWsSpeaker, setEditWsSpeaker] = useState('');
  const [editWsDescription, setEditWsDescription] = useState('');
  const [savingEditWs, setSavingEditWs] = useState(false);

  // Add Session modal
  const [targetWorkshop, setTargetWorkshop] = useState(null);
  const [sessionForm, setSessionForm] = useState(() => buildDefaultSessionForm());
  const [submittingSession, setSubmittingSession] = useState(false);

  const loadWorkshops = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const data = await apiFetch('/api/workshops');
        setWorkshops(data.workshops || []);
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    void loadWorkshops();
  }, [loadWorkshops]);

  const kpis = useMemo(() => {
    let totalSessions = 0;
    let openSessions = 0;
    let totalSeatsHeld = 0;
    let totalWaitlisted = 0;

    for (const ws of workshops) {
      for (const s of ws.sessions || []) {
        totalSessions += 1;
        if (s.is_registration_open) openSessions += 1;
        totalSeatsHeld += s.seats_held;
        totalWaitlisted += s.waitlisted_count;
      }
    }

    return {
      totalWorkshops: workshops.length,
      totalSessions,
      openSessions,
      totalSeatsHeld,
      totalWaitlisted,
    };
  }, [workshops]);

  const handleCreateWorkshop = async (e) => {
    e.preventDefault();
    setSubmittingWs(true);
    try {
      await apiFetch('/api/workshops', {
        method: 'POST',
        body: {
          title: wsTitle,
          speaker: wsSpeaker,
          description: wsDescription,
          sessions: [
            {
              label: wsFirstSession.label,
              location: wsFirstSession.location,
              capacity: Number(wsFirstSession.capacity),
              invite_window_minutes: Number(wsFirstSession.invite_window_minutes),
              reg_open_at: fromDateTimeLocalValue(wsFirstSession.reg_open_at),
              reg_close_at: fromDateTimeLocalValue(wsFirstSession.reg_close_at),
              start_at: fromDateTimeLocalValue(wsFirstSession.start_at),
              end_at: fromDateTimeLocalValue(wsFirstSession.end_at),
            },
          ],
        },
      });
      showToast('Đã tạo workshop mới.');
      setWsModalOpen(false);
      setWsTitle('');
      setWsSpeaker('');
      setWsDescription('');
      setWsFirstSession(buildDefaultSessionForm());
      await loadWorkshops(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmittingWs(false);
    }
  };

  const openEditWorkshop = (ws) => {
    setEditingWorkshop(ws);
    setEditWsTitle(ws.title);
    setEditWsSpeaker(ws.speaker);
    setEditWsDescription(ws.description);
  };

  const handleSaveEditWorkshop = async (e) => {
    e.preventDefault();
    if (!editingWorkshop) return;
    setSavingEditWs(true);
    try {
      await apiFetch(`/api/workshops/${editingWorkshop.id}`, {
        method: 'PATCH',
        body: {
          title: editWsTitle,
          speaker: editWsSpeaker,
          description: editWsDescription,
        },
      });
      showToast('Đã cập nhật thông tin workshop.');
      setEditingWorkshop(null);
      await loadWorkshops(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingEditWs(false);
    }
  };

  const handleDeleteWorkshop = async (ws) => {
    const activeCount = (ws.sessions || []).reduce(
      (sum, s) => sum + s.seats_held + s.waitlisted_count,
      0
    );
    const msg =
      activeCount > 0
        ? `Workshop "${ws.title}" đang có ${activeCount} lượt đăng ký/chờ. Bạn chắc chắn muốn xóa toàn bộ workshop và các ca bên trong?`
        : `Xóa workshop "${ws.title}"?`;

    if (!window.confirm(msg)) return;
    try {
      await apiFetch(`/api/workshops/${ws.id}`, { method: 'DELETE' });
      showToast('Đã xóa workshop.');
      await loadWorkshops(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleAddSession = async (e) => {
    e.preventDefault();
    if (!targetWorkshop) return;
    setSubmittingSession(true);
    try {
      await apiFetch(`/api/workshops/${targetWorkshop.id}/sessions`, {
        method: 'POST',
        body: {
          label: sessionForm.label,
          location: sessionForm.location,
          capacity: Number(sessionForm.capacity),
          invite_window_minutes: Number(sessionForm.invite_window_minutes),
          reg_open_at: fromDateTimeLocalValue(sessionForm.reg_open_at),
          reg_close_at: fromDateTimeLocalValue(sessionForm.reg_close_at),
          start_at: fromDateTimeLocalValue(sessionForm.start_at),
          end_at: fromDateTimeLocalValue(sessionForm.end_at),
        },
      });
      showToast('Đã thêm ca mới.');
      setTargetWorkshop(null);
      await loadWorkshops(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSubmittingSession(false);
    }
  };

  const handleDeleteSession = async (session) => {
    const activeCount = session.seats_held + session.waitlisted_count;
    const msg =
      activeCount > 0
        ? `Ca "${session.label}" đang có ${activeCount} lượt đăng ký/chờ. Bạn chắc chắn muốn xóa ca này?`
        : `Xóa ca "${session.label}"?`;
    if (!window.confirm(msg)) return;
    try {
      await apiFetch(`/api/sessions/${session.id}`, { method: 'DELETE' });
      showToast('Đã xóa ca.');
      await loadWorkshops(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Quản lý Workshop
        </h1>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => loadWorkshops()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tải lại
          </button>
          <button
            type="button"
            onClick={() => {
              setWsFirstSession(buildDefaultSessionForm());
              setWsModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Tạo Workshop
          </button>
        </div>
      </div>

      <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Workshop</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">{kpis.totalWorkshops}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Ca đang mở</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {kpis.openSessions}/{kpis.totalSessions}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Đã giữ chỗ</p>
          <p className="mt-1 text-2xl font-bold text-indigo-700">{kpis.totalSeatsHeld}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">Danh sách chờ</p>
          <p className="mt-1 text-2xl font-bold text-amber-700">{kpis.totalWaitlisted}</p>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Đang tải...
        </div>
      ) : workshops.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Chưa có workshop nào. Nhấn <strong>Tạo Workshop</strong> để bắt đầu.
        </div>
      ) : (
        <div className="space-y-6">
          {workshops.map((ws) => (
            <section
              key={ws.id}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
            >
              <div className="flex flex-col justify-between gap-4 border-b border-slate-100 bg-slate-50/60 px-6 py-5 sm:flex-row sm:items-start">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">{ws.title}</h2>
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-indigo-700">
                    <User className="h-3.5 w-3.5" />
                    {ws.speaker}
                  </p>
                  <p className="mt-2 max-w-3xl text-sm text-slate-600">{ws.description}</p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSessionForm({
                        ...buildDefaultSessionForm(),
                        label: `Ca ${(ws.sessions?.length || 0) + 1}`,
                      });
                      setTargetWorkshop(ws);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                  >
                    <CalendarPlus className="h-4 w-4" />
                    Thêm ca
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditWorkshop(ws)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Sửa
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteWorkshop(ws)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Xóa
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {(ws.sessions || []).length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">Chưa có ca nào.</div>
                ) : (
                  ws.sessions.map((s) => {
                    const seatHolders =
                      s.confirmed_count + s.attended_count + s.no_show_count;
                    return (
                      <div
                        key={s.id}
                        className="flex flex-col justify-between gap-4 p-6 lg:flex-row lg:items-center"
                      >
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to={`/btc/sessions/${s.id}`}
                              className="text-base font-bold text-slate-900 hover:text-indigo-700"
                            >
                              {s.label}
                            </Link>
                            <SessionPhaseBadge phase={s.phase} label={s.phase_label} />
                            {s.attendance_finalized === 1 && (
                              <span className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-700 ring-1 ring-inset ring-teal-600/20">
                                Đã chốt điểm danh
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="h-3.5 w-3.5 text-slate-400" />
                              {formatDateTime(s.start_at)} – {formatDateTime(s.end_at)}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3.5 w-3.5 text-slate-400" />
                              {s.location}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Users className="h-3.5 w-3.5 text-slate-400" />
                              Sức chứa: <strong className="text-slate-900">{s.capacity}</strong>
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-600">
                            <span>
                              Có chỗ: <strong className="text-slate-900">{seatHolders}/{s.capacity}</strong>
                            </span>
                            {s.invited_count > 0 && (
                              <span>
                                Đang mời: <strong className="text-amber-700">{s.invited_count}</strong>
                              </span>
                            )}
                            {s.waitlisted_count > 0 && (
                              <span>
                                Chờ: <strong className="text-indigo-700">{s.waitlisted_count}</strong>
                              </span>
                            )}
                            <span>
                              Trống: <strong className="text-emerald-700">{s.remaining_seats}</strong>
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <Link
                            to={`/btc/sessions/${s.id}`}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
                          >
                            <ClipboardCheck className="h-4 w-4" />
                            Quản lý ca
                          </Link>
                          <Link
                            to={`/btc/sessions/${s.id}?tab=edit`}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Settings2 className="h-4 w-4" />
                            Cài đặt
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleDeleteSession(s)}
                            title="Xóa ca"
                            className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2.5 text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Modal: Create Workshop */}
      {wsModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Tạo Workshop mới</h2>
              <button
                type="button"
                onClick={() => setWsModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateWorkshop} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Tên Workshop
                  </label>
                  <input
                    type="text"
                    required
                    value={wsTitle}
                    onChange={(e) => setWsTitle(e.target.value)}
                    placeholder="Thiết kế Kiến trúc Phần mềm"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Người trình bày
                  </label>
                  <input
                    type="text"
                    required
                    value={wsSpeaker}
                    onChange={(e) => setWsSpeaker(e.target.value)}
                    placeholder="TS. Trần Quốc Tuấn"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Nội dung
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={wsDescription}
                    onChange={(e) => setWsDescription(e.target.value)}
                    placeholder="Tóm tắt nội dung buổi workshop..."
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-600">
                  Ca đầu tiên
                </h3>
                <SessionFieldsEditor
                  form={wsFirstSession}
                  onChange={setWsFirstSession}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setWsModalOpen(false)}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submittingWs}
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submittingWs ? 'Đang lưu...' : 'Tạo Workshop'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Edit Workshop */}
      {editingWorkshop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Chỉnh sửa Workshop</h2>
              <button
                type="button"
                onClick={() => setEditingWorkshop(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditWorkshop} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Tên Workshop
                </label>
                <input
                  type="text"
                  required
                  value={editWsTitle}
                  onChange={(e) => setEditWsTitle(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Người trình bày
                </label>
                <input
                  type="text"
                  required
                  value={editWsSpeaker}
                  onChange={(e) => setEditWsSpeaker(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Nội dung
                </label>
                <textarea
                  rows={3}
                  required
                  value={editWsDescription}
                  onChange={(e) => setEditWsDescription(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm focus:border-indigo-600 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingWorkshop(null)}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEditWs}
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingEditWs ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Session */}
      {targetWorkshop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Thêm ca mới</h2>
                <p className="text-xs text-slate-500">{targetWorkshop.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setTargetWorkshop(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAddSession} className="space-y-4">
              <SessionFieldsEditor form={sessionForm} onChange={setSessionForm} />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTargetWorkshop(null)}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submittingSession}
                  className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submittingSession ? 'Đang lưu...' : 'Lưu ca'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function SessionFieldsEditor({ form, onChange }) {
  const update = (field, val) => onChange({ ...form, [field]: val });

  return (
    <div className="grid gap-3.5 sm:grid-cols-2">
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">Tên ca</label>
        <input
          type="text"
          required
          value={form.label}
          onChange={(e) => update('label', e.target.value)}
          placeholder="Ca 1 — Sáng Thứ Bảy"
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">Địa điểm</label>
        <input
          type="text"
          required
          value={form.location}
          onChange={(e) => update('location', e.target.value)}
          placeholder="Phòng B1-302"
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">Sức chứa</label>
        <input
          type="number"
          min={1}
          required
          value={form.capacity}
          onChange={(e) => update('capacity', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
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
          value={form.invite_window_minutes}
          onChange={(e) => update('invite_window_minutes', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">
          Mở đăng ký
        </label>
        <input
          type="datetime-local"
          required
          value={form.reg_open_at}
          onChange={(e) => update('reg_open_at', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">
          Đóng đăng ký
        </label>
        <input
          type="datetime-local"
          required
          value={form.reg_close_at}
          onChange={(e) => update('reg_close_at', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">
          Giờ bắt đầu
        </label>
        <input
          type="datetime-local"
          required
          value={form.start_at}
          onChange={(e) => update('start_at', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-semibold text-slate-700">
          Giờ kết thúc
        </label>
        <input
          type="datetime-local"
          required
          value={form.end_at}
          onChange={(e) => update('end_at', e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-600 focus:outline-none"
        />
      </div>
    </div>
  );
}
