import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  BookOpen,
  BarChart3,
  CalendarCheck2,
  CheckCheck,
  GraduationCap,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { formatDateTime } from '../lib/api.js';

const NOTIF_BADGE = {
  WAITLIST_INVITED: 'bg-amber-100 text-amber-800',
  INVITE_EXPIRED: 'bg-stone-100 text-stone-700',
  SCHEDULE_CHANGED: 'bg-sky-100 text-sky-800',
  REGISTRATION_CONFIRMED: 'bg-emerald-100 text-emerald-800',
  INVITE_CONFIRMED: 'bg-emerald-100 text-emerald-800',
  INVITE_DECLINED: 'bg-rose-100 text-rose-800',
};

const NOTIF_LABEL = {
  WAITLIST_INVITED: 'Lời mời',
  INVITE_EXPIRED: 'Hết hạn',
  SCHEDULE_CHANGED: 'Cập nhật lịch',
  REGISTRATION_CONFIRMED: 'Đã xác nhận',
  INVITE_CONFIRMED: 'Đã nhận lời mời',
  INVITE_DECLINED: 'Từ chối lời mời',
};

export function Navbar() {
  const {
    user,
    logout,
    notifications,
    unreadCount,
    markNotificationRead,
    markAllNotificationsRead,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setNotifOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  if (!user) return null;

  const isSV = user.role === 'SV';
  const navItems = isSV
    ? [
        { to: '/sv/workshops', label: 'Lịch Workshop', icon: BookOpen },
        { to: '/sv/registrations', label: 'Đăng ký của tôi', icon: CalendarCheck2 },
      ]
    : [
        { to: '/btc/workshops', label: 'Quản lý Workshop', icon: BookOpen },
        { to: '/btc/statistics', label: 'Thống kê', icon: BarChart3 },
      ];

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const handleClickNotif = async (notif) => {
    if (notif.is_read === 0) {
      await markNotificationRead(notif.id);
    }
    setNotifOpen(false);
    if (isSV) {
      navigate('/sv/registrations');
    } else if (notif.session_id) {
      navigate(`/btc/sessions/${notif.session_id}`);
    }
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <Link
            to={isSV ? '/sv/workshops' : '/btc/workshops'}
            className="flex items-center gap-2.5"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <GraduationCap className="h-5 w-5" />
            </div>
            <span className="text-base font-bold tracking-tight text-slate-900">
              WorkshopHub
            </span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                location.pathname === item.to ||
                (item.to === '/btc/workshops' &&
                  location.pathname.startsWith('/btc/sessions'));
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                    active
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          <div className="relative" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setNotifOpen((o) => !o)}
              className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
              aria-label="Thông báo"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-rose-600 px-1 text-[11px] font-bold text-white">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                  <h3 className="text-sm font-semibold text-slate-900">Thông báo</h3>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={markAllNotificationsRead}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
                    >
                      <CheckCheck className="h-3.5 w-3.5" />
                      Đánh dấu đã đọc
                    </button>
                  )}
                </div>

                <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
                  {notifications.length === 0 ? (
                    <div className="px-4 py-8 text-center text-sm text-slate-500">
                      Chưa có thông báo mới.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => handleClickNotif(n)}
                        className={`flex w-full flex-col items-start gap-1 px-4 py-3 text-left transition hover:bg-slate-50 ${
                          n.is_read === 0 ? 'bg-indigo-50/40' : ''
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                              NOTIF_BADGE[n.type] || 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {NOTIF_LABEL[n.type] || n.type}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {formatDateTime(n.created_at)}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-900">{n.title}</p>
                        <p className="text-xs leading-relaxed text-slate-600">
                          {n.message}
                        </p>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="hidden items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 sm:flex">
            <div className="text-right">
              <p className="text-xs font-semibold text-slate-900">{user.full_name}</p>
              <p className="text-[11px] text-slate-500">
                {isSV
                  ? user.student_code
                    ? `MSSV: ${user.student_code}`
                    : 'Sinh viên'
                  : 'Ban tổ chức'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="hidden items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 sm:inline-flex"
          >
            <LogOut className="h-3.5 w-3.5" />
            Đăng xuất
          </button>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((m) => !m)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 md:hidden"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <div className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
          <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <p className="text-sm font-semibold text-slate-900">{user.full_name}</p>
              <p className="text-xs text-slate-500">
                {isSV ? 'Sinh viên' : 'Ban tổ chức'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700"
            >
              <LogOut className="h-3.5 w-3.5" />
              Đăng xuất
            </button>
          </div>
          <div className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium ${
                    active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-700'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </header>
  );
}
