import React, { useEffect, useState } from 'react';

const STATUS_META = {
  CONFIRMED: {
    label: 'Có chỗ',
    className: 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/25',
    dotClass: 'bg-emerald-500',
  },
  INVITED: {
    label: 'Được mời',
    className: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-600/35',
    dotClass: 'bg-amber-500 animate-pulse',
  },
  WAITLISTED: {
    label: 'Đang chờ',
    className: 'bg-indigo-50 text-indigo-700 ring-1 ring-inset ring-indigo-600/25',
    dotClass: 'bg-indigo-500',
  },
  ATTENDED: {
    label: 'Đã tham dự',
    className: 'bg-teal-50 text-teal-800 ring-1 ring-inset ring-teal-600/25',
    dotClass: 'bg-teal-600',
  },
  NO_SHOW: {
    label: 'Vắng mặt',
    className: 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-600/25',
    dotClass: 'bg-rose-500',
  },
  CANCELLED: {
    label: 'Đã hủy',
    className: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-500/20',
    dotClass: 'bg-slate-400',
  },
  EXPIRED: {
    label: 'Hết hạn',
    className: 'bg-stone-100 text-stone-600 ring-1 ring-inset ring-stone-500/20',
    dotClass: 'bg-stone-400',
  },
};

export function StatusBadge({ status, waitlistNo = null, size = 'sm' }) {
  const meta = STATUS_META[status] || {
    label: status || '—',
    className: 'bg-slate-100 text-slate-700 ring-1 ring-inset ring-slate-400/20',
    dotClass: 'bg-slate-400',
  };

  const sizeClass =
    size === 'md' ? 'px-3 py-1 text-xs font-semibold' : 'px-2.5 py-0.5 text-xs font-medium';

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full ${sizeClass} ${meta.className}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
      {meta.label}
      {status === 'WAITLISTED' && waitlistNo != null ? ` #${waitlistNo}` : ''}
    </span>
  );
}

const PHASE_STYLES = {
  DRAFT: 'bg-slate-100 text-slate-700 ring-slate-500/20',
  CANCELLED: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  OPEN: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  UPCOMING: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  CLOSED: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  ONGOING: 'bg-violet-50 text-violet-700 ring-violet-600/25',
  ENDED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

export function SessionPhaseBadge({ phase, label }) {
  const cls = PHASE_STYLES[phase] || PHASE_STYLES.ENDED;
  return (
    <span
      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${cls}`}
    >
      {label}
    </span>
  );
}

export function CountdownTimer({ expiresAt, onExpire }) {
  const [remainingMs, setRemainingMs] = useState(() =>
    expiresAt ? new Date(expiresAt).getTime() - Date.now() : 0
  );

  useEffect(() => {
    if (!expiresAt) return undefined;
    const update = () => {
      const diff = new Date(expiresAt).getTime() - Date.now();
      setRemainingMs(diff);
      if (diff <= 0 && onExpire) {
        onExpire();
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt, onExpire]);

  if (!expiresAt) return null;

  if (remainingMs <= 0) {
    return <span className="font-semibold text-rose-600">Đã hết hạn</span>;
  }

  const totalSec = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');

  const isUrgent = remainingMs < 15 * 60 * 1000;

  return (
    <span
      className={`font-mono font-semibold ${
        isUrgent ? 'text-rose-600' : 'text-amber-800'
      }`}
    >
      {hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`}
    </span>
  );
}
