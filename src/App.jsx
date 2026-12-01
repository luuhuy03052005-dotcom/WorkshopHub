import React from 'react';
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { Navbar } from './components/Navbar.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { StudentWorkshopsPage } from './pages/sv/StudentWorkshopsPage.jsx';
import { StudentRegistrationsPage } from './pages/sv/StudentRegistrationsPage.jsx';
import { BtcWorkshopsPage } from './pages/btc/BtcWorkshopsPage.jsx';
import { BtcSessionDetailPage } from './pages/btc/BtcSessionDetailPage.jsx';
import { BtcStatisticsPage } from './pages/btc/BtcStatisticsPage.jsx';

function ProtectedRoute({ allowedRole, children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-sm text-slate-500">
        Đang tải...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRole && user.role !== allowedRole) {
    const homeLink = user.role === 'BTC' ? '/btc/workshops' : '/sv/workshops';
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
          <ShieldAlert className="mx-auto h-10 w-10 text-rose-600" />
          <h2 className="mt-3 text-lg font-bold text-slate-900">
            Không có quyền truy cập
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Tài khoản của bạn không có quyền mở trang này.
          </p>
          <Link
            to={homeLink}
            className="mt-5 inline-flex items-center rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            Quay về trang chính
          </Link>
        </div>
      </div>
    );
  }

  return children;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={user.role === 'BTC' ? '/btc/workshops' : '/sv/workshops'} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <div className="min-h-screen bg-slate-50">
          <Navbar />
          <main>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/" element={<HomeRedirect />} />

              <Route
                path="/sv/workshops"
                element={
                  <ProtectedRoute allowedRole="SV">
                    <StudentWorkshopsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/sv/registrations"
                element={
                  <ProtectedRoute allowedRole="SV">
                    <StudentRegistrationsPage />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/btc/workshops"
                element={
                  <ProtectedRoute allowedRole="BTC">
                    <BtcWorkshopsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/btc/sessions/:sessionId"
                element={
                  <ProtectedRoute allowedRole="BTC">
                    <BtcSessionDetailPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/btc/statistics"
                element={
                  <ProtectedRoute allowedRole="BTC">
                    <BtcStatisticsPage />
                  </ProtectedRoute>
                }
              />

              <Route path="*" element={<HomeRedirect />} />
            </Routes>
          </main>
        </div>
      </BrowserRouter>
    </AuthProvider>
  );
}
