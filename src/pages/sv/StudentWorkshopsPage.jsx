import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  MapPin,
  RefreshCw,
  Search,
  Sparkles,
  Ticket,
  User,
  Users,
  XCircle,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
  CountdownTimer,
  SessionPhaseBadge,
  StatusBadge,
} from '../../components/StatusBadge.jsx';
import { SeatMap, formatSeatLabel } from '../../components/SeatMap.jsx';

function formatShortTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatShortDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('vi-VN', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

export function StudentWorkshopsPage() {
  const { showToast, refreshNotifications } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [workshops, setWorkshops] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busySessionId, setBusySessionId] = useState(null);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('ALL');
  const [selectedSeat, setSelectedSeat] = useState(null); // { index, label }
  const [actionError, setActionError] = useState('');

  const workshopIdParam = searchParams.get('workshop');
  const sessionIdParam = searchParams.get('session');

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

  const goToCatalog = () => {
    setSelectedSeat(null);
    setActionError('');
    setSearchParams({});
  };

  const goToWorkshop = (workshopId) => {
    setSelectedSeat(null);
    setActionError('');
    setSearchParams({ workshop: String(workshopId) });
  };

  const goToSession = (workshopId, sessionId) => {
    setSelectedSeat(null);
    setActionError('');
    setSearchParams({ workshop: String(workshopId), session: String(sessionId) });
  };

  useEffect(() => {
    void loadWorkshops();
    const pollMs = sessionIdParam ? 4_000 : 12_000;
    const timer = setInterval(() => {
      void loadWorkshops(true);
    }, pollMs);
    return () => clearInterval(timer);
  }, [loadWorkshops, sessionIdParam]);

  const selectedWorkshop = useMemo(
    () =>
      workshopIdParam
        ? workshops.find((w) => String(w.id) === String(workshopIdParam)) || null
        : null,
    [workshops, workshopIdParam]
  );

  const selectedSession = useMemo(() => {
    if (!selectedWorkshop || !sessionIdParam) return null;
    return (
      (selectedWorkshop.sessions || []).find(
        (s) => String(s.id) === String(sessionIdParam)
      ) || null
    );
  }, [selectedWorkshop, sessionIdParam]);

  // Step resolution: 1 = Catalog, 2 = Session Showtimes, 3 = Cinema Seat Booking
  const currentStep = selectedSession ? 3 : selectedWorkshop ? 2 : 1;
  const activeInvites = useMemo(() => {
    const list = [];
    for (const ws of workshops) {
      for (const s of ws.sessions || []) {
        if (s.my_registration?.status === 'INVITED') {
          list.push({ workshop: ws, session: s, reg: s.my_registration });
        }
      }
    }
    return list;
  }, [workshops]);

  const filteredWorkshops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workshops.filter((ws) => {
      const sessions = ws.sessions || [];
      const matchesText =
        !q ||
        ws.title.toLowerCase().includes(q) ||
        ws.speaker.toLowerCase().includes(q) ||
        ws.description.toLowerCase().includes(q) ||
        sessions.some(
          (s) =>
            s.label.toLowerCase().includes(q) ||
            s.location.toLowerCase().includes(q)
        );
      if (!matchesText) return false;

      if (filterMode === 'OPEN') {
        return sessions.some((s) => s.is_registration_open);
      }
      if (filterMode === 'MINE') {
        return sessions.some(
          (s) =>
            s.my_registration &&
            ['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(
              s.my_registration.status
            )
        );
      }
      return true;
    });
  }, [workshops, search, filterMode]);

  const handleRegister = async (sessionId, capacity, seatCols) => {
    setBusySessionId(sessionId);
    setActionError('');
    try {
      const res = await apiFetch(`/api/sessions/${sessionId}/register`, {
        method: 'POST',
        body: selectedSeat ? { seat_no: selectedSeat.index + 1 } : {},
      });
      setSelectedSeat(null);
      const assignedLabel = res.registration.seat_no
        ? formatSeatLabel(res.registration.seat_no, capacity, seatCols)
        : null;
      showToast(
        res.registration.status === 'CONFIRMED'
          ? `Đặt chỗ thành công${assignedLabel ? ` (Ghế ${assignedLabel})` : ''}.`
          : `Đã vào danh sách chờ (#${res.registration.waitlist_no}).`
      );
      await Promise.all([loadWorkshops(true), refreshNotifications()]);
    } catch (err) {
      setSelectedSeat(null);
      setActionError(err.message);
      showToast(err.message, 'error');
      await loadWorkshops(true);
    } finally {
      setBusySessionId(null);
    }
  };

  const handleConfirmInvite = async (reg, sessionId) => {
    setBusySessionId(sessionId);
    setActionError('');
    try {
      const seatNo = selectedSeat ? selectedSeat.index + 1 : reg.seat_no;
      await apiFetch(`/api/registrations/${reg.id}/confirm`, {
        method: 'POST',
        body: seatNo ? { seat_no: seatNo } : {},
      });
      setSelectedSeat(null);
      showToast('Đã xác nhận chỗ tham dự.');
      await Promise.all([loadWorkshops(true), refreshNotifications()]);
    } catch (err) {
      setActionError(err.message);
      showToast(err.message, 'error');
      await loadWorkshops(true);
    } finally {
      setBusySessionId(null);
    }
  };

  const handleDeclineInvite = async (regId, sessionId) => {
    if (!window.confirm('Từ chối lời mời tham dự ca này?')) return;
    setBusySessionId(sessionId);
    try {
      await apiFetch(`/api/registrations/${regId}/decline`, { method: 'POST' });
      showToast('Đã từ chối lời mời.');
      await Promise.all([loadWorkshops(true), refreshNotifications()]);
    } catch (err) {
      showToast(err.message, 'error');
      await loadWorkshops(true);
    } finally {
      setBusySessionId(null);
    }
  };

  const handleCancel = async (reg, sessionId) => {
    const promptMsg =
      reg.status === 'WAITLISTED'
        ? 'Rời khỏi danh sách chờ của ca này?'
        : 'Hủy đặt chỗ cho ca này?';
    if (!window.confirm(promptMsg)) return;
    setBusySessionId(sessionId);
    try {
      await apiFetch(`/api/registrations/${reg.id}/cancel`, { method: 'POST' });
      showToast(
        reg.status === 'WAITLISTED' ? 'Đã rời danh sách chờ.' : 'Đã hủy đặt chỗ.'
      );
      await Promise.all([loadWorkshops(true), refreshNotifications()]);
    } catch (err) {
      showToast(err.message, 'error');
      await loadWorkshops(true);
    } finally {
      setBusySessionId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-7 sm:px-6 lg:px-8">
      {/* Top Breadcrumb Path (Explorer-style chain navigation) */}
      <div className="mb-6 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <nav
          aria-label="Điều hướng đặt chỗ"
          className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 shadow-xs"
        >
          <button
            type="button"
            onClick={goToCatalog}
            className={`rounded-lg px-2.5 py-1 text-sm font-semibold transition ${
              currentStep === 1
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            Lịch Workshop
          </button>

          {selectedWorkshop && (
            <>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
              <button
                type="button"
                onClick={() => goToWorkshop(selectedWorkshop.id)}
                className={`max-w-[220px] truncate rounded-lg px-2.5 py-1 text-sm font-semibold transition sm:max-w-xs ${
                  currentStep === 2
                    ? 'bg-slate-100 text-slate-900'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
                title={selectedWorkshop.title}
              >
                {selectedWorkshop.title}
              </button>
            </>
          )}

          {selectedSession && (
            <>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
              <span
                className="max-w-[200px] truncate rounded-lg bg-slate-900 px-2.5 py-1 text-sm font-semibold text-white sm:max-w-xs"
                title={selectedSession.label}
              >
                {selectedSession.label}
              </span>
            </>
          )}
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          {activeInvites.length > 0 && (
            <button
              type="button"
              onClick={() =>
                goToSession(activeInvites[0].workshop.id, activeInvites[0].session.id)
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-200"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-600" />
              {activeInvites.length} lời mời chờ xác nhận
            </button>
          )}

          <button
            type="button"
            onClick={() => loadWorkshops()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tải lại
          </button>
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Đang tải...
        </div>
      ) : currentStep === 1 ? (
        /* ==================== STEP 1: WORKSHOP CATALOG (CHỌN WORKSHOP NHƯ CHỌN PHIM) ==================== */
        <div className="space-y-6">
          <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                maxLength={100}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm workshop, diễn giả, địa điểm..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-10 pr-4 text-sm focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'ALL', label: 'Tất cả' },
                { id: 'OPEN', label: 'Đang mở' },
                { id: 'MINE', label: 'Của tôi' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterMode(tab.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    filterMode === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredWorkshops.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center">
              <AlertCircle className="mx-auto h-8 w-8 text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-600">
                Không có workshop nào phù hợp.
              </p>
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredWorkshops.map((ws) => {
                const sessions = ws.sessions || [];
                const openSessions = sessions.filter((s) => s.is_registration_open);
                const openCount = openSessions.length;
                const totalFreeSeats = openSessions.reduce(
                  (sum, s) => sum + s.remaining_seats,
                  0
                );
                const totalOpenCapacity = openSessions.reduce(
                  (sum, s) => sum + s.capacity,
                  0
                );
                let closedSummaryText = 'Hiện chưa mở đăng ký';
                let closedSummaryColor = 'text-slate-400';
                if (openCount === 0) {
                  if (sessions.length === 0) {
                    closedSummaryText = 'Chưa có ca tổ chức';
                  } else if (sessions.some((s) => s.phase === 'ONGOING')) {
                    closedSummaryText = 'Đang diễn ra';
                    closedSummaryColor = 'text-sky-700';
                  } else if (sessions.some((s) => s.phase === 'UPCOMING')) {
                    closedSummaryText = 'Hiện chưa mở đăng ký';
                  } else if (sessions.some((s) => s.phase === 'CLOSED')) {
                    closedSummaryText = 'Đã đóng đăng ký';
                  } else if (sessions.every((s) => s.phase === 'CANCELLED')) {
                    closedSummaryText = 'Đã hủy';
                    closedSummaryColor = 'text-rose-600';
                  } else if (sessions.some((s) => s.phase === 'ENDED')) {
                    closedSummaryText = 'Đã kết thúc';
                    closedSummaryColor = 'text-slate-500';
                  }
                }
                const myActiveReg = sessions.find(
                  (s) =>
                    s.my_registration &&
                    ['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED'].includes(
                      s.my_registration.status
                    )
                )?.my_registration;

                return (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => goToWorkshop(ws.id)}
                    className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-xs transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md"
                  >
                    {/* Minimalist Poster Header */}
                    <div className="relative flex h-28 flex-col justify-between bg-gradient-to-br from-slate-900 via-slate-800 to-indigo-950 p-5 text-white">
                      <div className="flex items-center justify-between gap-2">
                        <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-medium text-slate-200">
                          {sessions.length} ca tổ chức
                        </span>
                        {myActiveReg && (
                          <StatusBadge
                            status={myActiveReg.status}
                            waitlistNo={myActiveReg.waitlist_no}
                          />
                        )}
                      </div>
                      <p className="flex items-center gap-1.5 truncate text-xs font-medium text-indigo-200">
                        <User className="h-3.5 w-3.5 shrink-0" />
                        {ws.speaker}
                      </p>
                    </div>

                    {/* Card Body */}
                    <div className="flex flex-1 flex-col justify-between p-5">
                      <div>
                        <h2 className="line-clamp-2 text-base font-bold text-slate-900 group-hover:text-indigo-700">
                          {ws.title}
                        </h2>
                        <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-500">
                          {ws.description}
                        </p>
                      </div>

                      <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs">
                        <span
                          className={`font-semibold ${
                            openCount > 0 ? 'text-emerald-700' : closedSummaryColor
                          }`}
                        >
                          {openCount > 0
                            ? `${openCount} ca mở · Trống ${totalFreeSeats}/${totalOpenCapacity}`
                            : closedSummaryText}
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 group-hover:translate-x-0.5 transition">
                          {openCount > 0 ? 'Chọn ca' : 'Xem chi tiết'}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : currentStep === 2 && selectedWorkshop ? (
        /* ==================== STEP 2: SESSION SHOWTIMES (CHỌN CA NHƯ CHỌN SUẤT CHIẾU) ==================== */
        <div className="space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
            <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">
              {selectedWorkshop.title}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-indigo-600">
              <User className="h-3.5 w-3.5" />
              {selectedWorkshop.speaker}
            </p>
            <p className="mt-2.5 max-w-3xl text-sm leading-relaxed text-slate-600">
              {selectedWorkshop.description}
            </p>
          </div>

          <div>
            <h2 className="mb-3 text-sm font-bold text-slate-700">
              Chọn ca tham dự ({(selectedWorkshop.sessions || []).length})
            </h2>

            {(selectedWorkshop.sessions || []).length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
                Workshop này chưa có ca tổ chức nào.
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {selectedWorkshop.sessions.map((s) => {
                  const myReg = s.my_registration;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => goToSession(selectedWorkshop.id, s.id)}
                      className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-xs transition hover:border-indigo-400 hover:shadow-md"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <SessionPhaseBadge phase={s.phase} label={s.phase_label} />
                          {myReg && (
                            <StatusBadge
                              status={myReg.status}
                              waitlistNo={myReg.waitlist_no}
                            />
                          )}
                        </div>

                        <div>
                          <p className="text-xl font-bold tracking-tight text-slate-900 group-hover:text-indigo-700">
                            {formatShortTime(s.start_at)} – {formatShortTime(s.end_at)}
                          </p>
                          <p className="mt-0.5 text-xs font-medium text-slate-500">
                            {formatShortDate(s.start_at)}
                          </p>
                        </div>

                        <div className="space-y-1 text-xs text-slate-600">
                          <p className="font-semibold text-slate-800">{s.label}</p>
                          <p className="flex items-center gap-1.5 text-slate-500">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            {s.location}
                          </p>
                        </div>
                      </div>

                      <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold">
                          <Users className="h-3.5 w-3.5 text-slate-400" />
                          {s.remaining_seats > 0 ? (
                            <span className="text-emerald-700">
                              Còn {s.remaining_seats}/{s.capacity} ghế
                            </span>
                          ) : (
                            <span className="text-amber-700">
                              Đầy ({s.waitlisted_count} chờ)
                            </span>
                          )}
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 group-hover:translate-x-0.5 transition">
                          {s.is_registration_open ? 'Chọn ghế' : 'Xem sơ đồ'}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* ==================== STEP 3: CINEMA SEAT MAP & BOOKING CONFIRMATION ==================== */
        selectedWorkshop &&
        selectedSession &&
        (() => {
          const myReg = selectedSession.my_registration;
          const isActiveReg =
            myReg &&
            ['WAITLISTED', 'INVITED', 'CONFIRMED', 'ATTENDED', 'NO_SHOW'].includes(
              myReg.status
            );
          const canDirectSeat =
            selectedSession.is_registration_open &&
            selectedSession.remaining_seats > 0 &&
            selectedSession.waitlisted_count === 0 &&
            !isActiveReg;
          const canSelectSeat = canDirectSeat || myReg?.status === 'INVITED';
          const occupiedSeats =
            selectedSession.confirmed_count +
            selectedSession.attended_count +
            selectedSession.no_show_count;
          const hasStarted =
            new Date(selectedSession.start_at).getTime() <= Date.now();
          const studentCapacity =
            selectedSession.student_capacity ?? selectedSession.capacity;
          const mySeatLabel = myReg?.seat_no
            ? formatSeatLabel(
                myReg.seat_no,
                selectedSession.capacity,
                selectedSession.seat_cols
              )
            : null;

          return (
            <div className="grid items-start gap-6 lg:grid-cols-12">
              {/* Left: Auditorium Seat Map */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-7">
                <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Sơ đồ ghế phòng hội thảo
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Còn trống{' '}
                      <strong
                        className={
                          selectedSession.remaining_seats > 0
                            ? 'text-emerald-700'
                            : 'text-amber-700'
                        }
                      >
                        {selectedSession.remaining_seats}/{studentCapacity}
                      </strong>{' '}
                      chỗ SV
                      {selectedSession.guest_count > 0
                        ? ` · ${selectedSession.guest_count} khách mời`
                        : ''}
                      {selectedSession.waitlisted_count > 0
                        ? ` · ${selectedSession.waitlisted_count} đang chờ`
                        : ''}
                    </p>
                  </div>
                  <SessionPhaseBadge
                    phase={selectedSession.phase}
                    label={selectedSession.phase_label}
                  />
                </div>

                <SeatMap
                  capacity={selectedSession.capacity}
                  seatCols={selectedSession.seat_cols}
                  confirmedCount={occupiedSeats}
                  invitedCount={selectedSession.invited_count}
                  occupiedSeats={selectedSession.occupied_seats || null}
                  guestSeats={selectedSession.guest_seats || null}
                  myStatus={myReg?.status || null}
                  mySeatNo={myReg?.seat_no || null}
                  selectedSeatIndex={selectedSeat?.index ?? null}
                  interactiveAvailable={canSelectSeat}
                  onSelectSeat={(index, meta) => {
                    setActionError('');
                    setSelectedSeat({ index, label: meta.label });
                  }}
                />
              </div>

              {/* Right: Ticket Summary & Booking Action */}
              <div className="lg:sticky lg:top-22 lg:col-span-5">
                <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                  <div className="border-b border-slate-100 bg-slate-50/70 px-6 py-5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-indigo-600">
                          {selectedWorkshop.title}
                        </p>
                        <h2 className="mt-0.5 text-lg font-bold text-slate-900">
                          {selectedSession.label}
                        </h2>
                      </div>
                      {myReg && (
                        <StatusBadge
                          status={myReg.status}
                          waitlistNo={myReg.waitlist_no}
                          size="md"
                        />
                      )}
                    </div>

                    <div className="mt-3 space-y-1.5 text-xs text-slate-600">
                      <p className="flex items-center gap-1.5">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        {selectedWorkshop.speaker}
                      </p>
                      <p className="flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        {formatDateTime(selectedSession.start_at)} –{' '}
                        {formatShortTime(selectedSession.end_at)}
                      </p>
                      <p className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        {selectedSession.location}
                      </p>
                      <p className="flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        Đóng đăng ký: {formatDateTime(selectedSession.reg_close_at)}
                      </p>
                      <p className="flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5 text-slate-400" />
                        Trống:{' '}
                        <strong
                          className={
                            selectedSession.remaining_seats > 0
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }
                        >
                          {selectedSession.remaining_seats}/{studentCapacity} chỗ SV
                        </strong>
                        {selectedSession.guest_count > 0 && (
                          <span className="text-slate-500">
                            · {selectedSession.guest_count} khách mời
                          </span>
                        )}
                        {selectedSession.waitlisted_count > 0 && (
                          <span className="text-indigo-600">
                            · {selectedSession.waitlisted_count} chờ
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {/* Ticket Slot Summary */}
                  <div className="space-y-4 px-6 py-5">
                    {actionError && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{actionError}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                      <span className="inline-flex items-center gap-2 font-medium text-slate-600">
                        <Ticket className="h-4 w-4 text-indigo-600" />
                        {isActiveReg
                          ? myReg.status === 'WAITLISTED'
                            ? 'Vị trí hàng chờ'
                            : 'Vị trí ghế'
                          : canDirectSeat
                          ? 'Ghế đã chọn'
                          : 'Trạng thái ca'}
                      </span>
                      <span className="font-bold text-slate-900">
                        {isActiveReg
                          ? myReg.status === 'WAITLISTED'
                            ? `#${myReg.waitlist_no}`
                            : myReg.status === 'INVITED' && selectedSeat
                            ? `Ghế ${selectedSeat.label} (mới)`
                            : mySeatLabel
                            ? `Ghế ${mySeatLabel}`
                            : 'Đã có chỗ'
                          : canDirectSeat
                          ? selectedSeat
                            ? `Ghế ${selectedSeat.label}`
                            : 'Tự động xếp chỗ'
                          : `Đầy (${selectedSession.waitlisted_count} chờ)`}
                      </span>
                    </div>

                    {myReg?.status === 'INVITED' ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs ring-1 ring-amber-200">
                          <span className="font-medium text-amber-900">
                            Hạn xác nhận giữ ghế:
                          </span>
                          <CountdownTimer
                            expiresAt={myReg.invite_expires_at}
                            onExpire={() => loadWorkshops(true)}
                          />
                        </div>
                        <p className="text-[11px] text-slate-500">
                          Bạn có thể chọn bất kỳ ghế trống nào trên sơ đồ hoặc xác nhận ngay ghế đang giữ.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={busySessionId === selectedSession.id}
                            onClick={() =>
                              handleConfirmInvite(myReg, selectedSession.id)
                            }
                            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            Xác nhận chỗ
                          </button>
                          <button
                            type="button"
                            disabled={busySessionId === selectedSession.id}
                            onClick={() =>
                              handleDeclineInvite(myReg.id, selectedSession.id)
                            }
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                          >
                            <XCircle className="h-4 w-4" />
                            Từ chối
                          </button>
                        </div>
                      </div>
                    ) : isActiveReg ? (
                      <div className="flex items-center justify-between gap-3 pt-1">
                        <Link
                          to="/sv/registrations"
                          className="text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                        >
                          Xem trong Đăng ký của tôi →
                        </Link>
                        {!hasStarted &&
                          ['CONFIRMED', 'WAITLISTED'].includes(myReg.status) && (
                            <button
                              type="button"
                              disabled={busySessionId === selectedSession.id}
                              onClick={() =>
                                handleCancel(myReg, selectedSession.id)
                              }
                              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                            >
                              {myReg.status === 'WAITLISTED'
                                ? 'Rời hàng chờ'
                                : 'Hủy đặt chỗ'}
                            </button>
                          )}
                      </div>
                    ) : selectedSession.is_registration_open ? (
                      <button
                        type="button"
                        disabled={busySessionId === selectedSession.id}
                        onClick={() =>
                          handleRegister(
                            selectedSession.id,
                            selectedSession.capacity,
                            selectedSession.seat_cols
                          )
                        }
                        className={`w-full rounded-xl px-4 py-3 text-xs font-semibold text-white transition disabled:opacity-50 ${
                          canDirectSeat
                            ? 'bg-slate-900 hover:bg-indigo-600'
                            : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                      >
                        {busySessionId === selectedSession.id
                          ? 'Đang xử lý...'
                          : canDirectSeat
                          ? selectedSeat
                            ? `Đặt ghế ${selectedSeat.label}`
                            : 'Đặt chỗ ngay'
                          : `Đăng ký vào hàng chờ (#${selectedSession.waitlisted_count + 1})`}
                      </button>
                    ) : (
                      <div className="rounded-xl bg-slate-100 py-2.5 text-center text-xs font-medium text-slate-500">
                        {selectedSession.phase_label}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
}
