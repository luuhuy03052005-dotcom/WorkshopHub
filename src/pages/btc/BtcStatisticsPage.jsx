import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  CheckCircle2,
  Filter,
  RefreshCw,
  UserMinus,
  Users,
  UserX,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../../lib/api.js';
import { useAuth } from '../../context/AuthContext.jsx';

function DonutChart({ segments, centerValue, centerLabel }) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;

  let offsetAcc = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row">
      <div className="relative h-36 w-36 shrink-0">
        <svg viewBox="0 0 140 140" className="h-full w-full -rotate-90">
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="#f1f5f9"
            strokeWidth="16"
          />
          {total > 0 &&
            segments
              .filter((s) => s.value > 0)
              .map((seg) => {
                const dash = (seg.value / total) * circumference;
                const dashArray = `${dash} ${circumference - dash}`;
                const dashOffset = -offsetAcc;
                offsetAcc += dash;
                return (
                  <circle
                    key={seg.key}
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="none"
                    stroke={seg.stroke}
                    strokeWidth="16"
                    strokeDasharray={dashArray}
                    strokeDashoffset={dashOffset}
                    strokeLinecap="butt"
                  />
                );
              })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-2xl font-bold text-slate-900">{centerValue}</span>
          <span className="text-[11px] font-medium text-slate-500">{centerLabel}</span>
        </div>
      </div>

      <div className="w-full flex-1 space-y-2">
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <div key={seg.key} className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: seg.stroke }}
                />
                <span className="text-slate-600">{seg.label}</span>
              </div>
              <div className="font-semibold text-slate-900">
                {seg.value}{' '}
                <span className="font-normal text-slate-400">({pct}%)</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function BtcStatisticsPage() {
  const { showToast } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedWorkshopId, setSelectedWorkshopId] = useState('ALL');

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/api/btc/statistics');
      setSessions(data.sessions || []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // Extract distinct workshops for filter bar
  const workshopOptions = useMemo(() => {
    const map = new Map();
    for (const s of sessions) {
      if (!map.has(s.workshop_id)) {
        map.set(s.workshop_id, s.workshop_title);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    if (selectedWorkshopId === 'ALL') return sessions;
    return sessions.filter((s) => String(s.workshop_id) === String(selectedWorkshopId));
  }, [sessions, selectedWorkshopId]);

  // Group filtered sessions strictly by Workshop so each workshop's sessions are visually distinct
  const workshopGroups = useMemo(() => {
    const map = new Map();
    for (const s of filteredSessions) {
      if (!map.has(s.workshop_id)) {
        map.set(s.workshop_id, {
          workshop_id: s.workshop_id,
          workshop_title: s.workshop_title,
          sessions: [],
          capacity: 0,
          total_registrations: 0,
          seat_holders: 0,
          confirmed: 0,
          invited: 0,
          waitlisted: 0,
          attended: 0,
          no_show: 0,
          cancelled_or_expired: 0,
          drop_off: 0,
        });
      }
      const g = map.get(s.workshop_id);
      g.sessions.push(s);
      g.capacity += s.capacity;
      g.total_registrations += s.total_registrations;
      g.seat_holders += s.seat_holders;
      g.confirmed += s.confirmed;
      g.invited += s.invited;
      g.waitlisted += s.waitlisted;
      g.attended += s.attended;
      g.no_show += s.no_show;
      g.cancelled_or_expired += s.cancelled_or_expired;
      g.drop_off += s.drop_off;
    }

    return Array.from(map.values()).map((g) => {
      // Sort sessions chronologically inside each workshop
      g.sessions.sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
      g.attendance_rate =
        g.seat_holders > 0
          ? Number(((g.attended / g.seat_holders) * 100).toFixed(1))
          : 0;
      return g;
    });
  }, [filteredSessions]);

  const totals = useMemo(() => {
    const acc = {
      registrations: 0,
      seatHolders: 0,
      confirmedPending: 0,
      invited: 0,
      waitlisted: 0,
      attended: 0,
      noShow: 0,
      cancelledOrExpired: 0,
      dropOff: 0,
    };
    for (const s of filteredSessions) {
      acc.registrations += s.total_registrations;
      acc.seatHolders += s.seat_holders;
      acc.confirmedPending += s.confirmed;
      acc.invited += s.invited;
      acc.waitlisted += s.waitlisted;
      acc.attended += s.attended;
      acc.noShow += s.no_show;
      acc.cancelledOrExpired += s.cancelled_or_expired;
      acc.dropOff += s.drop_off;
    }
    const overallRate =
      acc.seatHolders > 0
        ? Number(((acc.attended / acc.seatHolders) * 100).toFixed(1))
        : 0;
    return { ...acc, overallRate };
  }, [filteredSessions]);

  const donutSegments = [
    { key: 'attended', label: 'Đã tham dự', value: totals.attended, stroke: '#0d9488' },
    { key: 'confirmed', label: 'Có chỗ (chờ diễn ra)', value: totals.confirmedPending, stroke: '#10b981' },
    { key: 'no_show', label: 'Vắng mặt', value: totals.noShow, stroke: '#e11d48' },
    { key: 'cancelled', label: 'Hủy / Hết hạn', value: totals.cancelledOrExpired, stroke: '#f59e0b' },
    { key: 'waitlisted', label: 'Đang chờ / Được mời', value: totals.waitlisted + totals.invited, stroke: '#6366f1' },
  ];

  // Chart rows: compare workshops when ALL, or compare sessions when a specific workshop is chosen
  const barChartItems = useMemo(() => {
    if (selectedWorkshopId === 'ALL') {
      return workshopGroups.map((g) => ({
        id: g.workshop_id,
        title: g.workshop_title,
        subtitle: `${g.sessions.length} ca · Sức chứa ${g.capacity}`,
        attended: g.attended,
        confirmed: g.confirmed,
        no_show: g.no_show,
        cancelled: g.cancelled_or_expired,
        total: Math.max(1, g.total_registrations),
        rawTotal: g.total_registrations,
        rate: g.attendance_rate,
      }));
    }
    return filteredSessions
      .slice()
      .sort((a, b) => new Date(a.start_at) - new Date(b.start_at))
      .map((s) => ({
        id: s.session_id,
        title: s.session_label,
        subtitle: `${formatDateTime(s.start_at)} · Sức chứa ${s.capacity}`,
        attended: s.attended,
        confirmed: s.confirmed,
        no_show: s.no_show,
        cancelled: s.cancelled_or_expired,
        total: Math.max(1, s.total_registrations),
        rawTotal: s.total_registrations,
        rate: s.attendance_rate,
      }));
  }, [selectedWorkshopId, workshopGroups, filteredSessions]);

  const maxBarTotal = useMemo(
    () => Math.max(1, ...barChartItems.map((i) => i.rawTotal)),
    [barChartItems]
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Header & Workshop Filter */}
      <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Thống kê theo ca
        </h1>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 shadow-xs">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            <select
              value={selectedWorkshopId}
              onChange={(e) => setSelectedWorkshopId(e.target.value)}
              className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none"
            >
              <option value="ALL">Tất cả Workshop ({workshopOptions.length})</option>
              {workshopOptions.map((w) => (
                <option key={w.id} value={String(w.id)}>
                  {w.title}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={loadStats}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tải lại
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tổng lượt đăng ký</span>
            <Users className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-slate-900">{totals.registrations}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tham dự ({totals.overallRate}%)</span>
            <CheckCircle2 className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-teal-700">{totals.attended}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Vắng mặt</span>
            <UserX className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-rose-700">{totals.noShow}</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Bỏ chỗ</span>
            <UserMinus className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-3xl font-bold text-amber-700">{totals.dropOff}</p>
        </div>
      </div>

      {/* Visual Charts Row */}
      {!loading && filteredSessions.length > 0 && (
        <div className="mb-8 grid gap-6 lg:grid-cols-12">
          {/* Bar Comparison Chart */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-7">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                {selectedWorkshopId === 'ALL'
                  ? 'Phân bổ đăng ký theo Workshop'
                  : 'Phân bổ đăng ký theo từng Ca'}
              </h2>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-teal-600" />
                  Tham dự
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  Có chỗ
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-rose-600" />
                  Vắng
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  Hủy / Hết hạn
                </span>
              </div>
            </div>

            <div className="space-y-4">
              {barChartItems.map((item) => {
                const wAttended = (item.attended / maxBarTotal) * 100;
                const wConfirmed = (item.confirmed / maxBarTotal) * 100;
                const wNoShow = (item.no_show / maxBarTotal) * 100;
                const wCancelled = (item.cancelled / maxBarTotal) * 100;

                return (
                  <div key={item.id} className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="block truncate font-semibold text-slate-900">
                          {item.title}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {item.subtitle}
                        </span>
                      </div>
                      <span className="shrink-0 font-semibold text-slate-700">
                        {item.rawTotal} lượt ·{' '}
                        <span className="text-teal-700">{item.rate}%</span>
                      </span>
                    </div>

                    <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
                      {wAttended > 0 && (
                        <div
                          className="h-full bg-teal-600 transition-all"
                          style={{ width: `${wAttended}%` }}
                          title={`Tham dự: ${item.attended}`}
                        />
                      )}
                      {wConfirmed > 0 && (
                        <div
                          className="h-full bg-emerald-500 transition-all"
                          style={{ width: `${wConfirmed}%` }}
                          title={`Có chỗ: ${item.confirmed}`}
                        />
                      )}
                      {wNoShow > 0 && (
                        <div
                          className="h-full bg-rose-600 transition-all"
                          style={{ width: `${wNoShow}%` }}
                          title={`Vắng: ${item.no_show}`}
                        />
                      )}
                      {wCancelled > 0 && (
                        <div
                          className="h-full bg-amber-500 transition-all"
                          style={{ width: `${wCancelled}%` }}
                          title={`Hủy / Hết hạn: ${item.cancelled}`}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Donut Status Breakdown Chart */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-5">
            <h2 className="mb-4 text-sm font-bold text-slate-900">
              Cơ cấu trạng thái đăng ký
            </h2>
            <DonutChart
              segments={donutSegments}
              centerValue={totals.registrations}
              centerLabel="Tổng lượt"
            />
          </div>
        </div>
      )}

      {/* Grouped Breakdown by Workshop */}
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Đang tải...
        </div>
      ) : workshopGroups.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          Chưa có dữ liệu thống kê.
        </div>
      ) : (
        <div className="space-y-6">
          {workshopGroups.map((group) => (
            <section
              key={group.workshop_id}
              className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
            >
              {/* Workshop Group Header */}
              <div className="flex flex-col justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-6 py-4 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {group.workshop_title}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {group.sessions.length} ca · Tổng sức chứa {group.capacity} chỗ
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <span className="text-slate-600">
                    Đăng ký: <strong className="text-slate-900">{group.total_registrations}</strong>
                  </span>
                  <span className="text-slate-600">
                    Tham dự: <strong className="text-teal-700">{group.attended}</strong>
                  </span>
                  <span className="text-slate-600">
                    Bỏ chỗ: <strong className="text-amber-700">{group.drop_off}</strong>
                  </span>
                  <span className="rounded-lg bg-white px-2.5 py-1 font-bold text-slate-900 ring-1 ring-slate-200">
                    {group.attendance_rate}% tham dự
                  </span>
                </div>
              </div>

              {/* Sessions Table inside this Workshop */}
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                  <thead className="bg-white text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-6 py-3">Ca tổ chức</th>
                      <th className="px-4 py-3 text-center">Sức chứa</th>
                      <th className="px-4 py-3 text-center">Đăng ký</th>
                      <th className="px-4 py-3 text-center">Có chỗ</th>
                      <th className="px-4 py-3 text-center text-teal-700">Tham dự</th>
                      <th className="px-4 py-3 text-center text-rose-700">Vắng</th>
                      <th className="px-4 py-3 text-center">Hủy / Hết hạn</th>
                      <th className="px-4 py-3 text-center text-amber-700">Bỏ chỗ</th>
                      <th className="px-4 py-3 text-right">Tỷ lệ</th>
                      <th className="px-6 py-3 text-right"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {group.sessions.map((s) => (
                      <tr key={s.session_id} className="hover:bg-slate-50/70">
                        <td className="px-6 py-4">
                          <p className="font-semibold text-slate-900">{s.session_label}</p>
                          <p className="mt-0.5 text-xs text-slate-400">
                            {formatDateTime(s.start_at)} · {s.location}
                          </p>
                        </td>
                        <td className="px-4 py-4 text-center font-medium text-slate-700">
                          {s.capacity}
                        </td>
                        <td className="px-4 py-4 text-center font-semibold text-slate-900">
                          {s.total_registrations}
                        </td>
                        <td className="px-4 py-4 text-center font-semibold text-emerald-700">
                          {s.seat_holders}
                        </td>
                        <td className="px-4 py-4 text-center font-bold text-teal-700">
                          {s.attended}
                        </td>
                        <td className="px-4 py-4 text-center font-bold text-rose-600">
                          {s.no_show}
                        </td>
                        <td className="px-4 py-4 text-center text-slate-600">
                          {s.cancelled_or_expired}
                        </td>
                        <td className="px-4 py-4 text-center font-bold text-amber-700">
                          {s.drop_off}
                        </td>
                        <td className="px-4 py-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full rounded-full bg-teal-600"
                                style={{ width: `${Math.min(100, s.attendance_rate)}%` }}
                              />
                            </div>
                            <span className="w-11 text-right text-xs font-bold text-slate-900">
                              {s.attendance_rate}%
                            </span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right">
                          <Link
                            to={`/btc/sessions/${s.session_id}`}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                          >
                            Chi tiết
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
