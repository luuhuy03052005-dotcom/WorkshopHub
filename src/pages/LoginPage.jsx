import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, GraduationCap } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import {
  validateEmailField,
  validateLoginForm,
  validatePasswordField,
  validatePersonNameField,
  validateRegisterForm,
  validateStudentCodeField,
} from '../lib/validation.js';

export function LoginPage() {
  const { user, login, registerStudent, showToast } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [touched, setTouched] = useState({});

  useEffect(() => {
    if (user) {
      navigate(user.role === 'BTC' ? '/btc/workshops' : '/sv/workshops', {
        replace: true,
      });
    }
  }, [user, navigate]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setError('');
    setFieldErrors({});
    setTouched({});
  };

  const validateSingleField = (field, value, currentMode = mode) => {
    if (field === 'fullName') return validatePersonNameField(value, 'Họ và tên');
    if (field === 'studentCode') return validateStudentCodeField(value);
    if (field === 'email') return validateEmailField(value);
    if (field === 'password') {
      return validatePasswordField(value, { isRegister: currentMode === 'register' });
    }
    return '';
  };

  const handleFieldChange = (field, value) => {
    if (field === 'fullName') setFullName(value);
    else if (field === 'studentCode') setStudentCode(value);
    else if (field === 'email') setEmail(value);
    else if (field === 'password') setPassword(value);

    if (touched[field]) {
      setFieldErrors((prev) => ({
        ...prev,
        [field]: validateSingleField(field, value),
      }));
    }
  };

  const handleFieldBlur = (field, value) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setFieldErrors((prev) => ({
      ...prev,
      [field]: validateSingleField(field, value),
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const check =
      mode === 'login'
        ? validateLoginForm({ email, password })
        : validateRegisterForm({ fullName, studentCode, email, password });

    if (!check.valid) {
      setFieldErrors(check.errors);
      setTouched({
        fullName: true,
        studentCode: true,
        email: true,
        password: true,
      });
      return;
    }

    setSubmitting(true);
    try {
      let loggedUser;
      if (mode === 'login') {
        loggedUser = await login(email.trim(), password);
      } else {
        loggedUser = await registerStudent({
          full_name: fullName.trim().replace(/\s+/g, ' '),
          email: email.trim().toLowerCase(),
          password,
          student_code: studentCode.trim().toUpperCase(),
        });
        showToast('Đăng ký tài khoản thành công.');
      }
      navigate(loggedUser.role === 'BTC' ? '/btc/workshops' : '/sv/workshops', {
        replace: true,
      });
    } catch (err) {
      setError(err.message || 'Đăng nhập thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass = (field, extra = 'px-3.5 py-2.5') =>
    `w-full rounded-xl border bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${extra} ${
      fieldErrors[field]
        ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/15'
        : 'border-slate-200 focus:border-indigo-600 focus:ring-indigo-600/15'
    }`;

  return (
    <div className="relative flex min-h-screen w-full items-center overflow-hidden bg-slate-950 text-white">
      {/* Full-bleed background */}
      <img
        src="/images/workshop-hero.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
      />

      {/* Clean unified scrim merging left narrative and right form */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-slate-950/92 via-slate-950/65 to-slate-950/82"
      />

      <div className="relative z-10 mx-auto grid w-full max-w-6xl items-center gap-12 px-6 py-12 sm:px-10 lg:grid-cols-12 lg:gap-16">
        {/* Left: Brand & Concise Introduction */}
        <div className="space-y-6 lg:col-span-7">
          <div className="inline-flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 text-white ring-1 ring-white/20 backdrop-blur-sm">
              <GraduationCap className="h-5 w-5" />
            </div>
            <span className="text-lg font-semibold tracking-tight text-white">
              WorkshopHub
            </span>
          </div>

          <div className="space-y-4">
            <h1 className="max-w-xl text-3xl font-semibold leading-tight tracking-tight text-white sm:text-4xl lg:text-[42px]">
              Điều phối đăng ký workshop gọn gàng và minh bạch
            </h1>
            <p className="max-w-md text-sm leading-relaxed text-slate-300 sm:text-base">
              Theo dõi lịch tổ chức theo từng ca, giữ chỗ đúng thứ tự và quản lý tham dự tập trung trên một nền tảng duy nhất.
            </p>
          </div>
        </div>

        {/* Right: Minimalist Auth Card */}
        <div className="lg:col-span-5">
          <div className="rounded-2xl border border-white/15 bg-white/[0.97] p-7 text-slate-900 shadow-2xl shadow-black/40 backdrop-blur-md sm:p-9">
            <div className="mb-6 flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
                  mode === 'login'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Đăng nhập
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
                  mode === 'register'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Đăng ký
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              {mode === 'register' && (
                <>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700">
                      Họ và tên
                    </label>
                    <input
                      type="text"
                      maxLength={100}
                      value={fullName}
                      onChange={(e) => handleFieldChange('fullName', e.target.value)}
                      onBlur={(e) => handleFieldBlur('fullName', e.target.value)}
                      placeholder="Nguyễn Văn An"
                      aria-invalid={Boolean(fieldErrors.fullName)}
                      className={inputClass('fullName')}
                    />
                    {fieldErrors.fullName && (
                      <p className="mt-1 text-xs font-medium text-rose-600">
                        {fieldErrors.fullName}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-700">
                      Mã số sinh viên
                    </label>
                    <input
                      type="text"
                      maxLength={20}
                      value={studentCode}
                      onChange={(e) => handleFieldChange('studentCode', e.target.value)}
                      onBlur={(e) => handleFieldBlur('studentCode', e.target.value)}
                      placeholder="SE000000"
                      aria-invalid={Boolean(fieldErrors.studentCode)}
                      className={inputClass('studentCode')}
                    />
                    {fieldErrors.studentCode && (
                      <p className="mt-1 text-xs font-medium text-rose-600">
                        {fieldErrors.studentCode}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700">
                  Email
                </label>
                <input
                  type="email"
                  maxLength={254}
                  value={email}
                  onChange={(e) => handleFieldChange('email', e.target.value)}
                  onBlur={(e) => handleFieldBlur('email', e.target.value)}
                  placeholder="ten@student.edu.vn"
                  aria-invalid={Boolean(fieldErrors.email)}
                  className={inputClass('email')}
                />
                {fieldErrors.email && (
                  <p className="mt-1 text-xs font-medium text-rose-600">
                    {fieldErrors.email}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700">
                  Mật khẩu
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    maxLength={128}
                    value={password}
                    onChange={(e) => handleFieldChange('password', e.target.value)}
                    onBlur={(e) => handleFieldBlur('password', e.target.value)}
                    placeholder="••••••••"
                    aria-invalid={Boolean(fieldErrors.password)}
                    className={inputClass('password', 'py-2.5 pl-3.5 pr-10')}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p className="mt-1 text-xs font-medium text-rose-600">
                    {fieldErrors.password}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-600 disabled:opacity-50"
              >
                {submitting
                  ? 'Đang xử lý...'
                  : mode === 'login'
                  ? 'Đăng nhập'
                  : 'Tạo tài khoản'}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
