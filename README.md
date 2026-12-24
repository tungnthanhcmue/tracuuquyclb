# Web Quản Trị Thu Quỹ Nhiều CLB & Tiền Liên Hoan (Nội Bộ)

Bộ mã nguồn này **chỉ dành cho Ban Quản trị / Thủ quỹ** (đã lược bỏ hoàn toàn trang tra cứu công khai của sinh viên).

## Kiến trúc tách đôi bảo mật
1. **Web Quản trị (gói này)**: triển khai trên Cloudflare Workers / Pages hoặc host nội bộ riêng (`index.html`, `app.js`, `style.css`, `config.js`, `_headers`, `wrangler.jsonc`).
2. **Cổng Tra cứu Sinh viên (`cong-tra-cuu-sv-github.zip`)**: tải lên một repository riêng trên **GitHub Pages** (`https://<username>.github.io/<ten-repo>/`).
3. **Liên kết**: Vào **Tab 6 (Cài đặt)** trên Web Quản trị -> dán link GitHub Pages vào ô **Link Cổng Tra Cứu Sinh Viên trên GitHub Pages** và lưu lại. Từ đó mọi nút `Copy link SV` và Email thông báo đóng tiền đều trỏ thẳng sang link GitHub Pages, không bao giờ lộ đường dẫn Web Quản trị.
