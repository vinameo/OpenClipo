# ADR-0009: Chuyển OpenClipo sang mã nguồn mở MIT, desktop độc lập không đăng nhập, Python Sidecar và trang chủ tĩnh

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-09

## Bối cảnh

OpenClipo chuyển định hướng thành dự án mã nguồn mở hoàn toàn trên GitHub (`https://github.com/vinameo/OpenClipo`, giấy phép MIT) để người sáng tạo độc lập tải về chạy ngay trên máy cá nhân mà không phụ thuộc máy chủ tài khoản trung gian, đồng thời cộng đồng AI/Python dễ đóng góp mở rộng các bộ cầu nối model.

## Quyết định

1. **Ứng dụng desktop độc lập 100% (`studio/`):**
   - Gỡ toàn bộ cổng đăng nhập bắt buộc và loại bỏ hệ thống backend tài khoản. Khi mở phần mềm, `Root.tsx` vào thẳng giao diện làm việc Studio.
   - Giữ kiến trúc local-first: dự án là thư mục trên ổ đĩa (`project.json` + `assets/`), API key các dịch vụ Cloud AI lưu trong OS Keychain / Windows Credential Manager.
2. **Tauri v2 + React 19 + Python Sidecar (`ai-media-kit/`):**
   - Hợp nhất 3 bộ kit local (`gemini-kit`, `flowkit`, `voice-colab-kit`) vào một thư mục và tiến trình Python duy nhất **`ai-media-kit/`**, giữ nguyên các cổng tương thích (`:8775/:9775` Gemini, `:8776/:9776` Flow, `:8777` Voice Colab).
   - Xoá 3 server Rust trùng lặp trong `studio/src-tauri/src/`, thay bằng `sidecar.rs` tự khởi động/giám sát tiến trình `ai-media-kit` (kèm `--parent-pid` chống tiến trình mồ côi) và tắt sạch khi đóng ứng dụng.
   - Khi phát hành (`tauri.release.conf.json`), đóng gói `ai-media-kit` thành binary độc lập bằng PyInstaller cùng binary tĩnh `ffmpeg` và `ffprobe` qua `bundle.externalBin` để người dùng cuối không cần cài Python hay `ffmpeg`.
3. **Trang chủ tĩnh thuần HTML, CSS, JS (`website/`):**
   - Biên dịch tĩnh sẵn hai ngôn ngữ (`/` tiếng Anh mặc định, `/vi/` tiếng Việt) tối ưu SEO (`canonical`, `hreflang`, OpenGraph, JSON-LD `SoftwareApplication` & `FAQPage`, `sitemap.xml`, `robots.txt`, `_headers`), triển khai trên **Cloudflare Pages** và dẫn mọi nút tải thẳng về `https://github.com/vinameo/OpenClipo/releases/latest`.

## Hệ quả

- **Tốt:** Không tốn chi phí vận hành máy chủ xác thực/database; người dùng mở máy/mở app dùng ngay offline hoặc với tài khoản AI sẵn có; chỉ còn một codebase Python duy nhất cho toàn bộ lớp AI bridge cục bộ.
- **Phải chấp nhận:** Bộ cài đặt nặng hơn do kèm sẵn runtime PyInstaller của `ai-media-kit` và binary `ffmpeg`/`ffprobe`; bản cộng đồng chưa ký chứng chỉ Apple/Microsoft cần hướng dẫn mở lần đầu trên Gatekeeper / SmartScreen.
