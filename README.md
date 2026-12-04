# WorkshopHub — Hệ thống Điều phối Đăng ký Workshop Có Giới Hạn Chỗ (Đề tài 08)

Ứng dụng Web full-stack thống nhất trên **React 18 + Express + MongoDB (MongoDB Atlas / Driver `mongodb`)**, giải quyết bài toán điều phối đăng ký workshop có giới hạn chỗ ngồi theo sơ đồ ghế rạp, hàng chờ FIFO tự động, lời mời giữ chỗ có thời hạn, mời tham dự qua email kèm chọn ghế cụ thể, điểm danh, đối chiếu chỗ và thống kê hậu kiểm theo tài liệu PRD (`F01–F15`, `LN1–LN6`, `BR01–BR08`, `NFR01–NFR06`).

---

## Mục lục

- [1. Công nghệ sử dụng](#1-công-nghệ-sử-dụng)
- [2. Cấu trúc thư mục](#2-cấu-trúc-thư-mục)
- [3. Yêu cầu hệ thống, Cài đặt & Khởi chạy](#3-yêu-cầu-hệ-thống-cài-đặt--khởi-chạy)
- [4. Biến môi trường](#4-biến-môi-trường)
- [5. Tài khoản & Dữ liệu mẫu](#5-tài-khoản--dữ-liệu-mẫu)
- [6. Tính năng theo vai trò](#6-tính-năng-theo-vai-trò)
- [7. Kiến trúc đảm bảo nghiệp vụ & Validation](#7-kiến-trúc-đảm-bảo-nghiệp-vụ--validation)
- [8. Lược đồ cơ sở dữ liệu (MongoDB)](#8-lược-đồ-cơ-sở-dữ-liệu-mongodb)
- [9. Tuyến giao diện (Frontend Routes) & API Endpoints](#9-tuyến-giao-diện-frontend-routes--api-endpoints)
- [10. Bộ kiểm thử tự động](#10-bộ-kiểm-thử-tự-động)

---

## 1. Công nghệ sử dụng

| Thành phần | Công nghệ / Thư viện | Chi tiết |
| --- | --- | --- |
| **Runtime** | Node.js `>= 22.5` | Khuyến nghị Node.js `24.x` (chạy ESM native, đọc `--env-file-if-exists=.env` & `node:test`) |
| **Cơ sở dữ liệu** | MongoDB (`mongodb ^7.10.0`) | MongoDB Atlas / Replica Set hỗ trợ transaction phân tán, partial unique index |
| **Backend API** | Express `^4.21.2` | REST API hợp nhất, chạy local HTTP hoặc Vercel Serverless Function (`api/[...all].js`) |
| **Xác thực & Bảo mật** | HMAC-SHA256 JWT + `crypto.scryptSync` | Tự ký/kiểm tra token hết hạn 7 ngày; băm mật khẩu salt ngẫu nhiên 16 byte + so sánh `timingSafeEqual` |
| **Frontend** | React `^18.3.1`, React Router DOM `^6.28.0` | SPA phân quyền tuyến theo vai trò `SV` / `BTC` |
| **UI & Styling** | Tailwind CSS `^4.0.9`, Lucide React `^0.468.0` | Giao diện responsive, sơ đồ ghế trực quan, badge trạng thái và đếm ngược |
| **Build & Dev Tooling** | Vite `^6.1.0`, `concurrently`, `cross-env` | Dev proxy `/api` → Express cổng `3005`, production build ra `dist/` |

---

## 2. Cấu trúc thư mục

```text
WorkshopHub/
├── api/
│   └── [...all].js                  # Entrypoint Vercel Serverless Function cho toàn bộ /api/*
├── public/
│   └── images/
│       └── workshop-hero.jpg        # Ảnh minh họa trang đăng nhập
├── server/
│   ├── app.js                       # Khai báo Express app, middleware & toàn bộ REST API endpoints
│   ├── auth.js                      # Hash mật khẩu scrypt, tạo/verify JWT, requireAuth & requireRole
│   ├── db.js                        # Kết nối MongoDB Atlas, khởi tạo index, sequence counter & seed dữ liệu
│   ├── index.js                     # Entrypoint HTTP server (PORT 3005), kết nối MongoDB & scheduler 10s
│   ├── lock.js                      # SessionLockManager & MongoDB Transaction với khóa ghi theo session
│   ├── scheduler.js                 # Job nền định kỳ mỗi 10s quét hết hạn lời mời & tự chốt vắng mặt
│   ├── seed-cli.js                  # Script CLI khởi tạo / làm mới dữ liệu mẫu (`npm run seed`)
│   └── services/
│       └── workshopService.js       # Toàn bộ logic nghiệp vụ đăng ký, hàng chờ, mời email, đổi lịch, điểm danh, thống kê
├── src/
│   ├── App.jsx                      # Cấu hình React Router & ProtectedRoute theo role SV / BTC
│   ├── index.css                    # Cấu hình Tailwind CSS v4
│   ├── main.jsx                     # Mount ứng dụng React
│   ├── components/
│   │   ├── Navbar.jsx               # Thanh điều hướng & hộp thông báo thời gian thực (chuông + badge)
│   │   ├── SeatMap.jsx              # Sơ đồ ghế ngồi theo hàng/cột (trống, có chỗ, đang mời, khách mời, có mặt/vắng)
│   │   └── StatusBadge.jsx          # Badge trạng thái đăng ký, pha ca workshop & đồng hồ đếm ngược
│   ├── context/
│   │   └── AuthContext.jsx          # Quản lý phiên đăng nhập, danh sách thông báo, toast thông báo
│   ├── lib/
│   │   ├── api.js                   # Wrapper fetch gắn Bearer token & helper định dạng ngày giờ
│   │   └── validation.js            # Quy tắc kiểm tra dữ liệu form phía client đồng bộ với server
│   └── pages/
│       ├── LoginPage.jsx            # Đăng nhập & Đăng ký tài khoản Sinh viên mới
│       ├── btc/
│       │   ├── BtcWorkshopsPage.jsx       # Quản lý danh sách workshop, tạo workshop/ca, cấu hình loại ca & địa điểm
│       │   ├── BtcSessionDetailPage.jsx   # Điều hành ca: sơ đồ ghế, khách mời, mời email chọn ghế, điểm danh, lịch sử
│       │   └── BtcStatisticsPage.jsx      # Báo cáo thống kê, tỷ lệ tham dự, tỷ lệ bỏ chỗ & đối chiếu tổng hợp
│       └── sv/
│           ├── StudentWorkshopsPage.jsx       # Chọn Workshop → Chọn Ca → Chọn ghế / Hàng chờ
│           └── StudentRegistrationsPage.jsx   # Quản lý đăng ký, xác nhận/từ chối lời mời & hủy chỗ
├── tests/
│   └── workshop.test.js             # Bộ kiểm thử tự động end-to-end API & concurrency (11 test cases)
├── index.html
├── package.json
└── vite.config.js
```

---

## 3. Yêu cầu hệ thống, Cài đặt & Khởi chạy

### Yêu cầu tiên quyết

- **Node.js `>= 22.5`** (khuyến nghị Node.js 24 LTS) và kết nối tới **MongoDB Atlas** (hoặc MongoDB Replica Set).

### Chạy môi trường phát triển (Development)

```bash
# 1. Di chuyển vào thư mục dự án và cài đặt thư viện
cd WorkshopHub
npm install

# 2. Tạo file .env (hoặc khai báo biến môi trường MONGODB_URI)
# MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/workshophub?retryWrites=true&w=majority

# 3. (Tuỳ chọn) Khởi tạo lại / làm mới dữ liệu mẫu lên MongoDB
npm run seed

# 4. Khởi chạy đồng thời Backend API (cổng 3005) và Vite React (cổng 5175)
npm run dev
```

- Giao diện Dev: **http://127.0.0.1:5175** (Vite tự proxy các yêu cầu `/api` sang `http://127.0.0.1:3005`).
- Kiểm tra API health: **http://127.0.0.1:3005/api/health**.

### Build & Chạy Production (1 cổng duy nhất)

```bash
npm run build
npm start
```

- Ứng dụng chạy toàn bộ (API + giao diện build trong `dist/`) tại: **http://127.0.0.1:3005**.

### Triển khai lên Vercel (SPA + Serverless Function)

Dự án đã được cấu hình sẵn để deploy trên Vercel với dữ liệu bền vững trên **MongoDB Atlas**:

- [vercel.json](vercel.json): cấu hình `buildCommand` (`npm run build`), `outputDirectory` (`dist`) và rewrite mọi route frontend (`/login`, `/sv/...`, `/btc/...`) về `/index.html`, giữ nguyên đường dẫn `/api/*`.
- [api/[...all].js](api/[...all].js): Serverless Function wrapper cho toàn bộ Express API `/api/*`, kết nối MongoDB Atlas và tự động seed dữ liệu mẫu nếu database còn trống.
- `"engines": { "node": "24.x" }` trong [package.json](package.json) đảm bảo Vercel sử dụng Node 24 LTS.
- **Lưu ý khi cấu hình Vercel & Atlas**:
  1. Thêm biến môi trường `MONGODB_URI` (và `JWT_SECRET`, `MONGODB_DB_NAME`) trong **Vercel Project Settings → Environment Variables**.
  2. Trong **MongoDB Atlas → Network Access**, thêm IP `0.0.0.0/0` để Vercel Serverless Functions (và máy local) kết nối được tới cluster.

### Tất cả npm scripts

| Lệnh | Tác dụng |
| --- | --- |
| `npm run dev` | Chạy song song server Express (`--watch`) cổng `3005` và Vite dev server cổng `5175` |
| `npm run server` | Chỉ chạy backend Express ở chế độ phát triển |
| `npm run build` | Build frontend React + Tailwind ra thư mục `dist/` |
| `npm start` | Chạy server Express với `NODE_ENV=production` phục vụ cả API và `dist/` |
| `npm run seed` | Xóa DB cũ (nếu muốn khởi tạo sạch) và nạp dữ liệu mẫu qua `server/seed-cli.js` |
| `npm test` | Chạy toàn bộ test suite bằng `node --test tests/*.test.js` |

---

## 4. Biến môi trường

Các biến môi trường đều có giá trị mặc định an toàn để chạy ngay tại local:

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `PORT` | `3005` | Cổng lắng nghe của Express HTTP server |
| `HOST` | `127.0.0.1` | Địa chỉ host lắng nghe của server |
| `API_PORT` | `3005` | Cổng backend mà Vite dev proxy trỏ tới |
| `MONGODB_URI` | *(bắt buộc)* | Chuỗi kết nối MongoDB Atlas / Replica Set (`mongodb+srv://...`) |
| `MONGODB_DB_NAME` | `workshophub` | Tên database sử dụng trên MongoDB |
| `JWT_SECRET` | `workshophub-production-secret-key-2026` | Khóa bí mật ký và xác thực JWT HMAC-SHA256 |
| `NODE_ENV` | *(trống)* | Đặt `production` (tự động qua `npm start`) để server phục vụ static `dist/` |

---

## 5. Tài khoản & Dữ liệu mẫu

Tất cả tài khoản mẫu dùng chung mật khẩu: **`123456`** (ngoài ra có thể tự đăng ký tài khoản **Sinh viên** mới ngay trên trang `/login`).

| Vai trò | Họ tên / Mã SV | Email |
| --- | --- | --- |
| **Ban tổ chức (BTC)** | TS. Nguyễn Minh Quân | `btc@workshop.edu.vn` |
| **Ban tổ chức (BTC)** | ThS. Trần Thu Hà | `btc2@workshop.edu.vn` |
| **Sinh viên (SV)** | Lê Hoàng Nam (`SE000000`) | `sv1@student.edu.vn` |
| **Sinh viên (SV)** | Phạm Ngọc Ánh (`2212002`) .. Hoàng Mai Linh (`2212006`) | `sv2@student.edu.vn` .. `sv6@student.edu.vn` |
| **Sinh viên mẫu bổ sung** | Sinh viên Mẫu 7 .. 24 (`2212007` .. `2212024`) | `sv7@student.edu.vn` .. `sv24@student.edu.vn` |

### Kịch bản dữ liệu mẫu đi kèm (`seedDatabaseIfEmpty`)

Khi database trống (hoặc chạy `npm run seed`), hệ thống tạo sẵn **3 Workshop** phục vụ kiểm thử trực tiếp mọi luồng nghiệp vụ:

1. **Thiết kế Hệ thống Phân tán & Xử lý Đồng thời**:
   - *Ca 1 — Sáng Thứ Bảy* (sức chứa 20): Đã đầy chỗ (2 ghế khách mời, 17 sinh viên có chỗ, 1 sinh viên đang được mời, 2 sinh viên trong hàng chờ `#1`, `#2`) để kiểm thử luồng hàng chờ & giữ chỗ.
   - *Ca 2 — Chiều Thứ Bảy* (sức chứa 24): Đang mở đăng ký, còn nhiều ghế trống để kiểm thử chọn ghế trực tiếp.
2. **Ứng dụng Mô hình Ngôn ngữ Lớn trong Sản phẩm Phần mềm**:
   - *Ca 1 — Sáng Chủ Nhật*: Trạng thái **Chưa mở đăng ký** (`UPCOMING`), cho phép BTC thêm/xóa ghế khách mời.
   - *Ca 2 — Chiều Thứ Bảy*: Đang mở đăng ký và cố tình trùng khung giờ với Ca 2 của Workshop 1 để kiểm thử cơ chế chặn trùng lịch `[start_at, end_at)`.
   - *Ca 2 — Chiều Thứ Ba*: Đang diễn ra (`ONGOING`) để kiểm thử điểm danh và chặn xóa ca đang diễn ra.
3. **Kiểm thử Tự động & Đảm bảo Chất lượng Phần mềm**:
   - Ca đã kết thúc (`ENDED`) và chốt điểm danh (`CONFIRMED` / `ATTENDED` / `NO_SHOW` / `CANCELLED` / `EXPIRED`) để hiển thị đầy đủ số liệu thống kê, đối chiếu và trạng thái **"Đã kết thúc"** trên thẻ Workshop.

---

## 6. Tính năng theo vai trò

### Dành cho Sinh viên (`SV`)

- **Duyệt Workshop theo 3 bước trực quan**:
  1. Danh sách Workshop (hiển thị chính xác số ca đang mở và số ghế trống, hoặc trạng thái thực tế như `Đang diễn ra`, `Đã kết thúc`, `Đã đóng đăng ký`, `Hiện chưa mở đăng ký`, `Đã hủy`).
  2. Chọn ca tổ chức trong từng Workshop (hiển thị pha ca, thời gian, địa điểm, sức chứa/hàng chờ, trạng thái đăng ký của bản thân).
  3. Xem sơ đồ ghế rạp (`SeatMap`) theo hàng/cột, phân biệt rõ ghế trống, ghế đã đặt, ghế đang giữ mời và ghế khách mời.
- **Đăng ký & Hàng chờ FIFO**:
  - Còn ghế trống → chọn trực tiếp số ghế trên sơ đồ (hoặc để hệ thống cấp ghế trống đầu tiên), trạng thái chuyển ngay sang `CONFIRMED`.
  - Hết ghế SV → vào hàng chờ (`WAITLISTED`) kèm số thứ tự `#1, #2...`; nếu rời hàng chờ giữa chừng, các vị trí sau tự dồn lại `1..N`.
- **Nhận & Phản hồi lời mời (`INVITED`)**:
  - Tự động nhận lời mời từ hàng chờ hoặc nhận **lời mời qua email từ BTC** (được giữ sẵn ghế hoặc tự liên kết ngay khi đăng ký tài khoản trùng email).
  - Có đồng hồ đếm ngược thời hạn xác nhận (`invite_expires_at`); sinh viên có thể **Xác nhận nhận chỗ** (giữ nguyên ghế được mời hoặc đổi sang ghế trống khác) hoặc **Từ chối / Hủy**.
- **Chặn trùng khung giờ**: Không thể giữ chỗ/đăng ký 2 ca có khoảng `[start_at, end_at)` giao nhau (vẫn cho phép các ca liền kề như kết thúc `11:00` và ca sau bắt đầu `11:00`).

### Dành cho Ban tổ chức (`BTC`)

- **Quản lý Workshop & Ca tổ chức**:
  - Tạo Workshop kèm ca đầu tiên (`PUBLISHED` hoặc `DRAFT`), sửa nội dung workshop, thêm/sửa/xóa ca, quản lý danh mục tên ca (`session_types`) và địa điểm (`locations`).
  - Chặn xóa workshop/ca đang diễn ra (`409`).
- **Quản lý ghế khách mời (`guest_seats`)**:
  - Chỉ chỉnh sửa được trước thời điểm mở đăng ký (`reg_open_at`). Số ghế khách mời được trừ vào quỹ ghế sinh viên (`student_capacity = capacity - guest_count`) và khóa trên sơ đồ để sinh viên không thể chọn.
- **Mời tham dự qua email có chọn ghế & quản lý lời mời**:
  - Nhập email, tên hoặc MSSV để nhận **đề xuất nhanh** sinh viên từ hệ thống (`GET /api/btc/users/suggest`).
  - **Chọn ghế mời cụ thể** bằng cách nhấp vào ghế trống trên `SeatMap` hoặc chọn trong danh sách ghế trống (hoặc để hệ thống tự chọn ghế).
  - Theo dõi trạng thái từng lời mời đã gửi, **Thu hồi** lời mời đang chờ (`DELETE /api/btc/sessions/:sessionId/invite-email/:inviteId`) để giải phóng ghế ngay lập tức, hoặc **Gửi lại** cho lời mời đã hủy / hết hạn.
  - Nhận **thông báo trên thanh điều hướng** khi sinh viên xác nhận lời mời (`INVITE_CONFIRMED`) hoặc từ chối / hủy lời mời (`INVITE_DECLINED`).
- **Đổi lịch & Thay đổi sức chứa an toàn**:
  - Ghi log chi tiết giá trị cũ → mới vào `session_changes` và gửi thông báo `SCHEDULE_CHANGED` đúng tới các sinh viên `CONFIRMED` và `INVITED` của ca đó.
  - Chặn giảm sức chứa xuống dưới `20` hoặc dưới tổng số người đang giữ chỗ + khách mời; khi tăng sức chứa, tự động mời người đứng đầu hàng chờ theo FIFO.
- **Điểm danh, Đối chiếu & Thống kê**:
  - Mở điểm danh từ thời điểm ca bắt đầu (`ONGOING` / `ENDED`); đánh dấu `ATTENDED` hoặc `NO_SHOW`, tự động/chốt các trường hợp chưa điểm danh thành `NO_SHOW`.
  - Xem bảng đối chiếu sĩ số từng ca và báo cáo thống kê tổng hợp trên `/btc/statistics`.

---

## 7. Kiến trúc đảm bảo nghiệp vụ & Validation

1. **Chống tranh chấp ghế cuối (Concurrency Control — `F11`, `BR01`, `NFR01`)**:
   - Lớp khóa tuần tự theo ca (`SessionLockManager` trong `server/lock.js`) kết hợp **MongoDB Multi-Document Transaction** (`session.withTransaction`) và ghi nguyên tử `_tx_seq` trên document ca tương ứng, bảo đảm tuần tự hóa thao tác ghi giữa nhiều instance serverless.
   - Ràng buộc partial `UNIQUE` ở tầng MongoDB (`initSchema`):
     - `idx_reg_active_user_session` trên `{ user_id, session_id }` ngăn 1 sinh viên có 2 đăng ký hiệu lực trong cùng 1 ca (`BR02`).
     - `uq_session_seat_active` trên `{ session_id, seat_no }` ngăn 2 người giữ cùng 1 ghế.
   - Kiểm tra chặt chẽ sức chứa khả dụng và ghế khách mời trong transaction trước mọi thao tác cấp ghế / giảm sức chứa (`BR01`, `BR08`).
2. **Cơ chế quét tự động kép (`scheduler.js` + lazy sweep)**:
   - Job nền chạy mỗi `10 giây` đồng thời hàm `sweepAllAutomations` / `sweepSessionExpiredInvitesInTx` chạy ngay trước các thao tác đọc/ghi quan trọng để:
     - Đánh dấu `EXPIRED` các lời mời quá `invite_expires_at`, giải phóng ghế và tự động mời người tiếp theo trong hàng chờ.
     - Tự động chuyển các `CONFIRMED` chưa điểm danh sang `NO_SHOW` khi ca đã qua `end_at`.
3. **Kiểm tra dữ liệu đầu vào chặt chẽ (Client & Server)**:
   - Đồng bộ giữa `src/lib/validation.js` và `server/services/workshopService.js`:
     - **Email**: đúng định dạng RFC cơ bản, tối đa 254 ký tự, không chứa `..`.
     - **Họ tên / Khách mời**: 2–100 ký tự chữ cái hợp lệ, phải có nguyên âm, không lặp ký tự vô nghĩa (VD: `aaaa`).
     - **MSSV**: `4–20` ký tự chữ/số/`_`/`-` và bắt buộc có ít nhất 1 chữ số.
     - **Mật khẩu đăng ký**: `6–128` ký tự, không chứa khoảng trắng.
     - **Tên Workshop**: `5–200` ký tự, ít nhất 2 từ chữ cái có nghĩa, có nguyên âm và không lặp ký tự liên tiếp `>= 4`.
     - **Người trình bày**: `4–120` ký tự chữ cái hợp lệ (`\p{L}\s'.-`), tối thiểu 2 từ có nghĩa.
     - **Nội dung Workshop**: `10–2000` ký tự, ít nhất 2 từ có nghĩa.
     - **Thông số ca**: sức chứa `20–500`, thời lượng tối thiểu `120` phút, thời hạn xác nhận lời mời `1–10080` phút, mốc thời gian chặt chẽ `reg_open_at < reg_close_at <= start_at < end_at`.
4. **Công thức thống kê & đối chiếu (`F10`, `F15`, `BR06`)**:
   - `Số người có chỗ` = `CONFIRMED + ATTENDED + NO_SHOW`
   - `Bỏ chỗ` = `CANCELLED + EXPIRED + NO_SHOW`
   - `Tỷ lệ tham dự (%)` = `(ATTENDED ÷ Số người có chỗ) × 100`

---

## 8. Lược đồ cơ sở dữ liệu (MongoDB)

Cơ sở dữ liệu MongoDB gồm **11 collection chính** (kèm collection `counters` quản lý ID số tự tăng tuần tự):

| Collection | Vai trò |
| --- | --- |
| `users` | Tài khoản người dùng (`SV`, `BTC`), mật khẩu băm `scrypt`, MSSV (`student_code`) |
| `session_types` | Danh mục tên ca gợi ý khi tạo/sửa ca (`active`) |
| `locations` | Danh mục địa điểm & gợi ý sức chứa (`capacity_hint`, `active`) |
| `workshops` | Thông tin workshop (`title`, `description`, `speaker`, `status`: `DRAFT`/`PUBLISHED`/`CANCELLED`) |
| `sessions` | Các ca tổ chức (`start_at`, `end_at`, `reg_open_at`, `reg_close_at`, `capacity`, `seat_rows`, `seat_cols`, `invite_window_minutes`, `attendance_finalized`) |
| `guest_seats` | Ghế dành riêng cho khách mời theo từng ca (`seat_no`, `guest_name`, `note`) |
| `email_invitations` | Lời mời qua email (`email`, `user_id`, `registration_id`, `preferred_seat_no`, `status`: `SENT`/`ACCEPTED`/`EXPIRED`/`CANCELLED`) |
| `registrations` | Lượt đăng ký (`CONFIRMED`, `INVITED`, `WAITLISTED`, `CANCELLED`, `EXPIRED`, `ATTENDED`, `NO_SHOW`), `waitlist_no`, `seat_no`, `invite_expires_at` |
| `registration_history` | Nhật ký chuyển trạng thái từng lượt đăng ký (`old_status` → `new_status`, `actor_type`: `SV`/`BTC`/`SYSTEM`) |
| `session_changes` | Lịch sử chỉnh sửa ca (địa điểm, sức chứa, mốc thời gian) |
| `notifications` | Hộp thông báo cho `SV` và `BTC` (`WAITLIST_INVITED`, `INVITE_EXPIRED`, `SCHEDULE_CHANGED`, `REGISTRATION_CONFIRMED`, `INVITE_CONFIRMED`, `INVITE_DECLINED`) |

---

## 9. Tuyến giao diện (Frontend Routes) & API Endpoints

### Giao diện Frontend (`src/App.jsx`)

| Đường dẫn | Quyền truy cập | Trang |
| --- | --- | --- |
| `/login` | Công khai | Đăng nhập / Đăng ký tài khoản Sinh viên |
| `/sv/workshops` | `SV` | Duyệt Workshop → Chọn Ca → Chọn ghế / Hàng chờ |
| `/sv/registrations` | `SV` | Đăng ký của tôi (xác nhận/từ chối lời mời, hủy chỗ) |
| `/btc/workshops` | `BTC` | Quản lý Workshop, Ca, Danh mục loại ca & địa điểm |
| `/btc/sessions/:sessionId` | `BTC` | Chi tiết ca: Sơ đồ ghế, Khách mời, Mời email chọn ghế, Điểm danh, Đổi lịch, Lịch sử |
| `/btc/statistics` | `BTC` | Thống kê & Đối chiếu toàn hệ thống |

### REST API Endpoints (`server/app.js`)

| Nhóm | Method & Endpoint | Quyền | Mô tả |
| --- | --- | --- | --- |
| **Hệ thống** | `GET /api/health` | Công khai | Kiểm tra server & `server_time` |
| **Xác thực** | `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/me` | Công khai / Auth | Đăng nhập, đăng ký SV (tự gắn lời mời email chờ), lấy hồ sơ hiện tại |
| **Danh mục** | `GET /api/session-types`, `POST /api/session-types`, `PATCH /api/session-types/:id` | Auth / `BTC` | Quản lý tên ca chuẩn |
| **Danh mục** | `GET /api/locations`, `POST /api/locations`, `PATCH /api/locations/:id` | Auth / `BTC` | Quản lý địa điểm chuẩn |
| **Workshop & Ca** | `GET /api/workshops`, `GET /api/sessions/:sessionId/seats` | Auth | Lấy danh sách workshop/ca và sơ đồ ghế ca |
| **Đăng ký (`SV`)** | `POST /api/sessions/:sessionId/register` | `SV` | Đăng ký có chọn `seat_no` hoặc vào hàng chờ FIFO |
| **Đăng ký (`SV`)** | `GET /api/my-registrations` | `SV` | Danh sách đăng ký kèm countdown lời mời |
| **Đăng ký (`SV`)** | `POST /api/registrations/:registrationId/cancel`, `DELETE /api/registrations/:registrationId` | `SV` | Hủy đăng ký / rời hàng chờ |
| **Đăng ký (`SV`)** | `POST /api/registrations/:registrationId/confirm`, `POST /api/registrations/:registrationId/decline` | `SV` | Xác nhận nhận chỗ (hoặc đổi ghế) / Từ chối lời mời |
| **Quản trị (`BTC`)** | `POST /api/workshops`, `PATCH /api/workshops/:workshopId`, `DELETE /api/workshops/:workshopId` | `BTC` | Tạo, sửa, xóa workshop |
| **Quản trị (`BTC`)** | `POST /api/workshops/:workshopId/sessions`, `PATCH /api/sessions/:sessionId`, `DELETE /api/sessions/:sessionId` | `BTC` | Thêm ca, đổi lịch/sức chứa, xóa ca |
| **Điều hành ca (`BTC`)** | `GET /api/btc/sessions/:sessionId` | `BTC` | Chi tiết ca, rosters, lời mời email, lịch sử & đối chiếu |
| **Mời email (`BTC`)** | `GET /api/btc/users/suggest` | `BTC` | Gợi ý nhanh sinh viên theo tên, MSSV hoặc email |
| **Mời email (`BTC`)** | `POST /api/btc/sessions/:sessionId/invite-email` | `BTC` | Gửi lời mời qua email kèm `seat_no` tùy chọn |
| **Mời email (`BTC`)** | `DELETE /api/btc/sessions/:sessionId/invite-email/:inviteId` | `BTC` | Thu hồi lời mời email đang chờ & giải phóng ghế |
| **Khách mời (`BTC`)** | `POST /api/btc/sessions/:sessionId/guest-seats`, `DELETE /api/btc/sessions/:sessionId/guest-seats/:seatNo` | `BTC` | Thêm/xóa ghế khách mời trước `reg_open_at` |
| **Điểm danh (`BTC`)** | `POST /api/btc/sessions/:sessionId/attendance`, `POST /api/btc/sessions/:sessionId/finalize-attendance` | `BTC` | Điểm danh từng SV (`ATTENDED`/`NO_SHOW`) & chốt ca |
| **Thống kê (`BTC`)** | `GET /api/btc/statistics` | `BTC` | Thống kê toàn hệ thống & đối chiếu từng ca |
| **Thông báo** | `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all` | Auth | Đọc và đánh dấu đã đọc thông báo của `SV` và `BTC` |

---

## 10. Bộ kiểm thử tự động

Chạy kiểm thử bằng lệnh:

```bash
npm test
```

File [tests/workshop.test.js](tests/workshop.test.js) gồm **11 kịch bản tích hợp** (chạy trên MongoDB Replica Set cô lập qua `mongodb-memory-server` hoặc `TEST_MONGODB_URI` và HTTP server thật):

1. `F01 & NFR03`: Phân quyền chặt chẽ phía server giữa `SV` và `BTC` (`403` khi gọi nhầm vai trò).
2. `Spec §7 (1-4, 13)`: Ràng buộc sức chứa `>= 20`, thời lượng `>= 120` phút, speaker có chữ cái, `seat_rows * seat_cols >= capacity`, API danh mục.
3. `F11 & Spec §7.9 (R1)`: Bắn **50 request đồng thời** vào ca chỉ còn 1 chỗ cuối & tranh chấp cùng 1 `seat_no` (chỉ 1 thành công, 49 vào hàng chờ / bị chặn trùng ghế).
4. `Spec §7.5 (R2, R3)`: Chặn đăng ký trùng khung giờ nửa mở `[start_at, end_at)` nhưng cho phép 2 ca liền kề.
5. `Spec §7.6 (R4)`: Ghế khách mời chỉ sửa được trước `reg_open_at`, trừ đúng vào ghế SV khả dụng và cấm SV chọn.
6. `LN3 (F05, F06, F12, F13, F14)`: Hủy chỗ, mời FIFO, chọn lại ghế khi xác nhận, rời hàng chờ dồn `#`, hết hạn lời mời tự động mời người kế tiếp.
7. `F09, F14, BR07, BR08`: Đổi lịch gửi thông báo đúng đối tượng, chặn giảm sức chứa dưới 20 hoặc dưới số ghế đang giữ, tăng sức chứa tự mời người chờ.
8. `Spec §6 & §7.7 (R8)`: Chặn xóa workshop/ca đang diễn ra (`409`) và chỉ mở điểm danh từ lúc ca bắt đầu (`409` trước giờ).
9. `Validation ô nhập liệu`: Kiểm tra dữ liệu đăng ký tài khoản SV, tạo workshop (tên vô nghĩa, diễn giả vô nghĩa, sức chứa > 500), thêm khách mời.
10. `Gửi lời mời tham dự bằng email & đề xuất nhanh`: Autocomplete sinh viên, reject email sai định dạng, gửi lời mời cho SV đã có tài khoản và tự gắn lời mời cho email đăng ký tài khoản sau.
11. `BTC chọn ghế mời cụ thể, thu hồi / gửi lại lời mời & thông báo`: Giữ đúng `seat_no`, chặn trùng ghế đang mời (`409 SEAT_TAKEN`), cập nhật trạng thái khi SV từ chối, cho phép thu hồi & gửi lại cho người khác, phát thông báo `INVITE_CONFIRMED` / `INVITE_DECLINED` cho BTC.
