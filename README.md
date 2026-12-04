# Thế Anh Apple — Vercel + Supabase

Bộ mã nguồn chuyển từ máy chủ VPS/PostgreSQL sang **Vercel Functions + Supabase Auth + Supabase Postgres + Supabase Storage**. Chưa có website trực tuyến cho đến khi chủ tài khoản tạo dự án Supabase, đưa mã lên GitHub/Vercel và khai báo biến môi trường.

## Tính năng đã nối trong mã nguồn

- Giữ giao diện hồ sơ gốc và các trường dữ liệu hiện tại; ô **Tên cửa hàng bán** không tự điền, khách tự nhập.
- Khách gửi hồ sơ và 3 ảnh (CCCD trước, CCCD sau, ảnh chân dung) bằng điện thoại.
- Dữ liệu hồ sơ được mã hóa AES-256-GCM ở cấp ứng dụng trước khi ghi vào Supabase Postgres.
- Ảnh lưu trong bucket Supabase **private**, không public; quản trị viên được cấp signed URL thời hạn 5 phút để xem.
- Đăng nhập quản trị bằng Supabase Auth; chỉ user có trong bảng `admin_users` mới được xem/quản lý hồ sơ.
- Trang quản trị liệt kê hồ sơ, xem ảnh, cập nhật trạng thái, xóa hồ sơ; token được giữ trong `sessionStorage` và tự làm mới khi cần.
- Giới hạn gửi theo IP: tối đa 5 lần trong một giờ (qua hàm SQL).
- Ảnh nén tại trình duyệt; API giới hạn mỗi ảnh 1 MB, chỉ nhận JPG/PNG/WebP.

## Thành phần

- `index.html`: giao diện khách hàng và quản trị (trang chủ).
- `api/[...path].js`: API chạy trên Vercel Functions.
- `supabase-schema.sql`: tạo bảng, RLS, bucket private và giới hạn gửi hồ sơ.
- `vercel.json`: đặt function tại Singapore (`sin1`) để giảm độ trễ từ Việt Nam.
- `.env.example`: tên biến môi trường cần khai báo; không chứa khóa thật.

## A. Tạo Supabase

1. Tạo project tại [Supabase](https://supabase.com/dashboard). Nếu có lựa chọn vùng dữ liệu, chọn Singapore hoặc vùng gần Việt Nam nhất.
2. Mở **SQL Editor → New query**, dán toàn bộ `supabase-schema.sql`, rồi bấm **Run**.
3. Mở **Project Settings → API** (hoặc Connect) lấy:
   - Project URL → `SUPABASE_URL`
   - Publishable key hoặc anon key → `SUPABASE_ANON_KEY`
   - Secret/service_role key → `SUPABASE_SERVICE_ROLE_KEY`
4. Mở **Authentication → Users → Add user**, tạo email và mật khẩu quản trị của bạn. Xác nhận email nếu giao diện yêu cầu.
5. Sao chép UUID của user vừa tạo. Trong SQL Editor chạy câu lệnh sau, thay UUID và email bằng dữ liệu thật:

   ```sql
   insert into public.admin_users(user_id,email)
   values ('UUID-USER-VUA-TAO','email-cua-ban@example.com');
   ```

6. Trong **Authentication → Settings**, tắt public sign-ups nếu không cần khách tự tạo tài khoản. Khách gửi hồ sơ không cần đăng nhập.

## B. Đưa mã nguồn lên GitHub

1. Giải nén ZIP này.
2. Tạo repository GitHub mới, tải **các nội dung bên trong thư mục `the-anh-apple-production`** lên repository (không tải thư mục cha lồng thêm một cấp).
3. Đảm bảo `package.json`, `vercel.json`, thư mục `api/`, `public/` và `supabase-schema.sql` nằm ở thư mục gốc repository.
4. Không tải file `.env`, khóa bí mật, ảnh hồ sơ hay dữ liệu khách lên GitHub.

## C. Deploy trên Vercel

1. Vào [Vercel](https://vercel.com/new), đăng nhập và chọn **Import Git Repository** vừa tạo.
2. Framework Preset: **Other**; Root Directory để mặc định; Build Command để trống; Output Directory để trống. Vercel phục vụ trang chủ từ `public/index.html` và tạo Function từ `api/`.
3. Trong Project → **Settings → Environment Variables**, thêm các biến:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `DATA_ENCRYPTION_KEY`
   - `IP_HASH_SALT`
4. Tạo `DATA_ENCRYPTION_KEY` trên máy tính cá nhân bằng `openssl rand -hex 32` (64 ký tự hex). Tạo `IP_HASH_SALT` bằng `openssl rand -hex 32`. Hai giá trị phải khác nhau. Cất bản sao khóa mã hóa ở nơi an toàn; mất khóa sẽ không giải mã được dữ liệu hồ sơ.
5. Bấm **Deploy**. Vercel cấp địa chỉ miễn phí dạng `ten-du-an.vercel.app`; không bắt buộc mua domain riêng.
6. Sau khi thêm hoặc sửa Environment Variables, phải redeploy để áp dụng.

## D. Kiểm thử trước khi dùng thật

- Mở địa chỉ Vercel trên điện thoại và gửi hồ sơ thử với dữ liệu giả, ảnh mẫu không phải giấy tờ thật.
- Đăng nhập trang quản trị bằng user đã thêm vào `admin_users`.
- Mở hồ sơ, xem cả ba ảnh, đổi trạng thái, xóa hồ sơ thử.
- Mở cùng website trên thiết bị khác để xác nhận dữ liệu đồng bộ.
- Đăng xuất và thử truy cập tab quản trị/ảnh; phải yêu cầu đăng nhập.
- Xác nhận bucket `private-customer-documents` đang là **Private**, không tạo public policy.

## Giới hạn và bảo mật cần biết

- Request upload đi qua Vercel Function. Vercel hiện có giới hạn payload mặc định 4.5 MB; vì vậy giao diện nén ảnh, API giới hạn mỗi ảnh 1 MB để tổng request nằm dưới giới hạn. Không tải ảnh dung lượng lớn chưa nén.
- Supabase Free hiện có quota và có thể tạm dừng project sau một tuần không hoạt động; dung lượng database/storage và egress có giới hạn. Kiểm tra trang giá trước khi vận hành thường xuyên.
- Free plan không thay thế backup. Trước khi nhận giấy tờ thật, cần thiết lập backup phù hợp, kiểm thử khôi phục và quy trình xóa dữ liệu.
- Đây là nền tảng kỹ thuật, không phải chứng nhận an toàn hay tư vấn pháp lý. Cần rà soát bảo mật độc lập, MFA cho quản trị viên, quy định thời hạn lưu, thông báo quyền riêng tư và căn cứ xử lý dữ liệu cá nhân/CCCD theo quy định áp dụng.
- Không gửi `SUPABASE_SERVICE_ROLE_KEY` hoặc `DATA_ENCRYPTION_KEY` qua chat, email công khai hoặc GitHub. Chỉ nhập trực tiếp trong Vercel Environment Variables.
- Không nhập CCCD thật cho đến khi triển khai xong và hoàn tất kiểm thử.
