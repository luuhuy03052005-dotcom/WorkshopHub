# WorkshopHub — Hệ thống Điều phối Đăng ký Workshop Có Giới Hạn Chỗ (Đề tài 08)

Ứng dụng Web thống nhất trên **1 project React + Node.js (Express + SQLite tích hợp sẵn Node 22/24)** triển khai đầy đủ các yêu cầu chức năng (`F01–F15`), luồng nghiệp vụ (`LN1–LN6`), quy tắc nghiệp vụ (`BR01–BR08`) và yêu cầu phi chức năng (`NFR01–NFR06`) theo tài liệu PRD.

## 1. Yêu cầu hệ thống & Khởi chạy nhanh

- **Node.js**: `>= 22.5` (khuyến nghị Node.js v22 / v24 có sẵn module `node:sqlite`).

```bash
# 1. Cài đặt thư viện
npm install

# 2. (Tuỳ chọn) Khởi tạo / làm mới dữ liệu mẫu ban đầu
npm run seed

# 3. Chạy môi trường phát triển (Express API cổng 3005 + Vite React cổng 5175)
npm run dev
```

Truy cập giao diện tại: **http://127.0.0.1:5175**

### Các lệnh khác

```bash
# Chạy bộ kiểm thử tự động (F11 tranh ghế cuối 50 request đồng thời, FIFO hàng chờ, hết hạn lời mời, đổi lịch, điểm danh, thống kê)
npm test

# Build bản Production & chạy trên 1 cổng duy nhất (http://127.0.0.1:3005)
npm run build
npm start
```

## 2. Tài khoản khởi tạo (Mật khẩu chung: `123456`)

| Vai trò | Email |
| --- | --- |
| **Ban tổ chức (BTC)** | `btc@workshop.edu.vn` / `btc2@workshop.edu.vn` |
| **Sinh viên (SV)** | `sv1@student.edu.vn` .. `sv6@student.edu.vn` (hoặc tự đăng ký tài khoản SV mới trên trang đăng nhập) |

## 3. Đảm bảo logic chặt chẽ theo PRD

1. **Chống tranh chấp ghế cuối (`BR01`, `F11`, `NFR01`)**:
   - Kết hợp hàng đợi khóa tuần tự theo từng ca (`SessionLockManager`) + giao dịch khóa ghi `BEGIN IMMEDIATE` của SQLite + ràng buộc `UNIQUE` cục bộ trên `(user_id, session_id)` cho đăng ký đang hiệu lực (`BR02`) + SQLite Trigger chặn tuyệt đối mọi thao tác làm `CÓ CHỖ + ĐƯỢC MỜI > SỨC CHỨA`.
2. **Hàng chờ FIFO & Giữ ghế cho lời mời (`BR03`, `BR04`, `F05`, `F06`, `F12`, `F13`)**:
   - Khi có ghế trống (do hủy chỗ, từ chối lời mời, lời mời quá hạn, hoặc BTC tăng sức chứa), hệ thống tự động chuyển người chờ đầu hàng sang `ĐƯỢC MỜI` và giữ ghế đến hết hạn (`min(now + 24h, reg_close_at, start_at)`). Người đăng ký mới không thể chiếm ghế đang giữ mời.
   - Khi một sinh viên rời hàng chờ giữa chừng, thứ tự của những người đứng sau tự động dồn lên `1..N` không trùng, không hổng.
   - Cơ chế quét kép: Job nền định kỳ mỗi 10 giây (`NFR02`) **kết hợp** kiểm tra quá hạn ngay trước mọi thao tác đọc/ghi dữ liệu (giảm thiểu rủi ro theo mục 7 của PRD).
3. **Đổi lịch & Thông báo đúng đối tượng (`F09`, `F14`, `BR07`, `BR08`, `NFR04`)**:
   - Chặn giảm sức chứa xuống dưới tổng ghế đang giữ (`CÓ CHỖ + ĐƯỢC MỜI`).
   - Lưu đầy đủ lịch sử `cũ -> mới` trong `session_changes` và gửi thông báo đổi lịch đúng cho người `CÓ CHỖ` và `ĐƯỢC MỜI` của riêng ca đó (`0` thông báo gửi nhầm ca).
4. **Điểm danh, Đối chiếu & Thống kê (`F10`, `F15`, `BR06`, `LN5`, `LN6`)**:
   - Chỉ điểm danh người có chỗ; khi kết thúc/chốt ca, người chưa điểm danh tự động chuyển sang `VẮNG`.
   - Thống kê chuẩn công thức: `Bỏ chỗ = Hủy + Hết hạn + Vắng`, `Tỷ lệ tham dự = Tham dự ÷ Số người có chỗ khi diễn ra`.
