const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const LETTER_REGEX = /\p{L}/u;
const PERSON_NAME_REGEX = /^[\p{L}\s'.-]+$/u;
const STUDENT_CODE_REGEX = /^[A-Za-z0-9_-]{4,20}$/;
const VOWEL_REGEX =
  /[aeiouyàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹ]/iu;
const REPEATED_CHAR_REGEX = /(.)\1{3,}/u;

export const MIN_CAPACITY = 20;
export const MAX_CAPACITY = 500;
export const MIN_DURATION_MINUTES = 120;
export const MAX_INVITE_WINDOW_MINUTES = 10080;

function hasMeaningfulWords(text, minWords = 2) {
  const words = text.split(/\s+/).filter((w) => LETTER_REGEX.test(w));
  if (words.length < minWords) return false;
  if (!VOWEL_REGEX.test(text)) return false;
  if (REPEATED_CHAR_REGEX.test(text)) return false;
  return true;
}

export function validateEmailField(value) {
  const clean = String(value || '').trim().toLowerCase();
  if (!clean) return 'Vui lòng nhập địa chỉ email.';
  if (clean.length > 254 || clean.includes('..') || !EMAIL_REGEX.test(clean)) {
    return 'Email không đúng định dạng (VD: ten@student.edu.vn).';
  }
  return '';
}

export function validatePersonNameField(value, fieldLabel = 'Họ và tên') {
  const clean = String(value || '').trim().replace(/\s+/g, ' ');
  if (!clean) return `Vui lòng nhập ${fieldLabel.toLowerCase()}.`;
  if (clean.length < 2 || clean.length > 100) {
    return `${fieldLabel} phải từ 2 đến 100 ký tự.`;
  }
  if (!LETTER_REGEX.test(clean) || !PERSON_NAME_REGEX.test(clean)) {
    return `${fieldLabel} chỉ được gồm chữ cái và khoảng trắng.`;
  }
  if (!VOWEL_REGEX.test(clean) || REPEATED_CHAR_REGEX.test(clean)) {
    return `${fieldLabel} không hợp lệ.`;
  }
  return '';
}

export function validateStudentCodeField(value) {
  const clean = String(value || '').trim().toUpperCase();
  if (!clean) return 'Vui lòng nhập mã số sinh viên.';
  if (!STUDENT_CODE_REGEX.test(clean) || !/\d/.test(clean)) {
    return 'MSSV phải gồm 4–20 ký tự chữ/số và có ít nhất 1 chữ số (VD: SE000000).';
  }
  return '';
}

export function validatePasswordField(value, { isRegister = false } = {}) {
  const raw = String(value || '');
  if (!raw) return 'Vui lòng nhập mật khẩu.';
  if (isRegister) {
    if (/\s/.test(raw)) return 'Mật khẩu không được chứa khoảng trắng.';
    if (raw.length < 6 || raw.length > 128) {
      return 'Mật khẩu phải từ 6 đến 128 ký tự.';
    }
  }
  return '';
}

export function validateLoginForm({ email, password }) {
  const errors = {
    email: validateEmailField(email),
    password: validatePasswordField(password, { isRegister: false }),
  };
  return {
    valid: !errors.email && !errors.password,
    errors,
  };
}

export function validateRegisterForm({ fullName, studentCode, email, password }) {
  const errors = {
    fullName: validatePersonNameField(fullName, 'Họ và tên'),
    studentCode: validateStudentCodeField(studentCode),
    email: validateEmailField(email),
    password: validatePasswordField(password, { isRegister: true }),
  };
  return {
    valid:
      !errors.fullName && !errors.studentCode && !errors.email && !errors.password,
    errors,
  };
}

export function validateWorkshopTitleField(value) {
  const cleanTitle = String(value || '').trim().replace(/\s+/g, ' ');
  if (!cleanTitle) return 'Vui lòng nhập tên workshop.';
  if (
    cleanTitle.length < 5 ||
    cleanTitle.length > 200 ||
    !LETTER_REGEX.test(cleanTitle) ||
    !hasMeaningfulWords(cleanTitle, 2)
  ) {
    return 'Tên workshop phải gồm ít nhất 2 từ có nghĩa (5–200 ký tự).';
  }
  return '';
}

export function validateSpeakerField(value) {
  const cleanSpeaker = String(value || '').trim().replace(/\s+/g, ' ');
  if (!cleanSpeaker) return 'Vui lòng nhập tên người trình bày.';
  if (
    cleanSpeaker.length < 4 ||
    cleanSpeaker.length > 120 ||
    !LETTER_REGEX.test(cleanSpeaker) ||
    !PERSON_NAME_REGEX.test(cleanSpeaker) ||
    !hasMeaningfulWords(cleanSpeaker, 2)
  ) {
    return 'Người trình bày phải gồm ít nhất 2 từ chữ cái hợp lệ (VD: TS. Nguyễn An).';
  }
  return '';
}

export function validateWorkshopDescriptionField(value) {
  const cleanDesc = String(value || '').trim().replace(/\s+/g, ' ');
  if (!cleanDesc) return 'Vui lòng nhập nội dung workshop.';
  if (
    cleanDesc.length < 10 ||
    cleanDesc.length > 2000 ||
    !LETTER_REGEX.test(cleanDesc) ||
    !hasMeaningfulWords(cleanDesc, 2)
  ) {
    return 'Nội dung phải mô tả rõ ràng (tối thiểu 10 ký tự và 2 từ có nghĩa).';
  }
  return '';
}

export function validateWorkshopForm({ title, speaker, description }) {
  const errors = {
    title: validateWorkshopTitleField(title),
    speaker: validateSpeakerField(speaker),
    description: validateWorkshopDescriptionField(description),
  };

  return {
    valid: !errors.title && !errors.speaker && !errors.description,
    errors,
  };
}

export function validateSessionForm(form, { minCapacity = MIN_CAPACITY } = {}) {
  const errors = {
    label: '',
    location: '',
    capacity: '',
    invite_window_minutes: '',
    reg_open_at: '',
    reg_close_at: '',
    start_at: '',
    end_at: '',
  };

  if (!String(form.label || '').trim()) {
    errors.label = 'Vui lòng chọn tên ca.';
  }
  if (!String(form.location || '').trim()) {
    errors.location = 'Vui lòng chọn địa điểm.';
  }

  const capNum = Number(form.capacity);
  const effectiveMin = Math.max(MIN_CAPACITY, Number(minCapacity) || MIN_CAPACITY);
  if (!Number.isInteger(capNum) || capNum < effectiveMin || capNum > MAX_CAPACITY) {
    errors.capacity = `Sức chứa phải là số nguyên từ ${effectiveMin} đến ${MAX_CAPACITY} chỗ.`;
  }

  const inviteNum = Number(form.invite_window_minutes);
  if (
    !Number.isInteger(inviteNum) ||
    inviteNum < 1 ||
    inviteNum > MAX_INVITE_WINDOW_MINUTES
  ) {
    errors.invite_window_minutes = `Thời hạn xác nhận phải từ 1 đến ${MAX_INVITE_WINDOW_MINUTES} phút.`;
  }

  const openMs = form.reg_open_at ? new Date(form.reg_open_at).getTime() : NaN;
  const closeMs = form.reg_close_at ? new Date(form.reg_close_at).getTime() : NaN;
  const startMs = form.start_at ? new Date(form.start_at).getTime() : NaN;
  const endMs = form.end_at ? new Date(form.end_at).getTime() : NaN;

  if (Number.isNaN(openMs)) errors.reg_open_at = 'Vui lòng chọn giờ mở đăng ký.';
  if (Number.isNaN(closeMs)) errors.reg_close_at = 'Vui lòng chọn giờ đóng đăng ký.';
  if (Number.isNaN(startMs)) errors.start_at = 'Vui lòng chọn giờ bắt đầu.';
  if (Number.isNaN(endMs)) errors.end_at = 'Vui lòng chọn giờ kết thúc.';

  if (!Number.isNaN(openMs) && !Number.isNaN(closeMs) && openMs >= closeMs) {
    errors.reg_close_at = 'Giờ đóng đăng ký phải sau giờ mở đăng ký.';
  }
  if (!Number.isNaN(closeMs) && !Number.isNaN(startMs) && closeMs > startMs) {
    errors.reg_close_at = 'Giờ đóng đăng ký không được sau giờ bắt đầu ca.';
  }
  if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) {
    if (endMs <= startMs) {
      errors.end_at = 'Giờ kết thúc phải sau giờ bắt đầu.';
    } else if (endMs - startMs < MIN_DURATION_MINUTES * 60 * 1000) {
      const mins = Math.round((endMs - startMs) / 60000);
      errors.end_at = `Thời lượng ca tối thiểu ${MIN_DURATION_MINUTES} phút (hiện tại ${mins} phút).`;
    }
  }

  return {
    valid: Object.values(errors).every((msg) => !msg),
    errors,
  };
}

export function validateGuestSeatForm({ guestName }) {
  const errors = {
    guestName: validatePersonNameField(guestName, 'Tên khách mời'),
  };
  return {
    valid: !errors.guestName,
    errors,
  };
}

export function validateLookupName(name, label = 'Tên mục') {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return `Vui lòng nhập ${label.toLowerCase()}.`;
  if (clean.length < 2 || clean.length > 100 || !LETTER_REGEX.test(clean) || !VOWEL_REGEX.test(clean)) {
    return `${label} phải từ 2–100 ký tự có nghĩa.`;
  }
  return '';
}

export function validateLocationLookup({ name, capacityHint }) {
  const errors = {
    name: '',
    capacityHint: '',
  };
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) {
    errors.name = 'Vui lòng nhập tên địa điểm.';
  } else if (clean.length < 2 || clean.length > 120 || !LETTER_REGEX.test(clean) || !VOWEL_REGEX.test(clean)) {
    errors.name = 'Địa điểm phải từ 2–120 ký tự có nghĩa.';
  }
  if (capacityHint !== '' && capacityHint !== null && capacityHint !== undefined) {
    const num = Number(capacityHint);
    if (!Number.isInteger(num) || num < MIN_CAPACITY || num > MAX_CAPACITY) {
      errors.capacityHint = `Sức chứa phải từ ${MIN_CAPACITY} đến ${MAX_CAPACITY}.`;
    }
  }
  return {
    valid: !errors.name && !errors.capacityHint,
    errors,
  };
}
