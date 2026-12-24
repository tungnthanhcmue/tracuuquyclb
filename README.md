# Cổng Tra Cứu & Đóng Quỹ Sinh Viên (GitHub Pages Độc Lập)

Kho mã nguồn này **chỉ chứa giao diện tra cứu công khai & quét mã VietQR dành cho sinh viên**, tách biệt hoàn toàn với Web Quản trị (không có trang đăng nhập, không có mã nguồn hay đường dẫn quản trị).

## Cách đưa lên GitHub Pages (3 bước)
1. Tạo 1 repository mới trên [https://github.com](https://github.com) (chế độ **Public**, ví dụ tên `tra-cuu-quy-clb`).
2. Mở tệp `config.js`, dán link Web App Google Apps Script (`https://script.google.com/macros/s/.../exec`) vào `GAS_API_URL`, sau đó tải toàn bộ 6 tệp trong thư mục này lên nhánh `main` của repository (bao gồm cả tệp `.nojekyll`).
3. Trên GitHub, vào **Settings > Pages**:
   - **Source**: chọn `Deploy from a branch`
   - **Branch**: chọn `main` và thư mục `/ (root)` -> bấm **Save**.
4. Chờ 1–2 phút, GitHub sẽ cấp link công khai dạng:
   - Link tra cứu chung mọi CLB: `https://<ten-github>.github.io/<ten-repo>/`
   - Link tra cứu riêng từng CLB: `https://<ten-github>.github.io/<ten-repo>/?clb=CLB_IT`

## Liên kết với Web Quản trị
Sau khi có link GitHub Pages ở bước 4, đăng nhập **Web Quản trị** -> vào **Tab 6 (Cài đặt)** -> dán link `https://<ten-github>.github.io/<ten-repo>/` vào mục **Link Cổng Tra Cứu Sinh Viên riêng** và bấm **Lưu cấu hình**. Từ đó mọi Email nhắc đóng tiền và nút **Copy link SV** sẽ tự động trỏ về link GitHub Pages này.
