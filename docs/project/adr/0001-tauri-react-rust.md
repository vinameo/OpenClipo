# ADR-0001: Dùng Tauri 2 + React + Rust

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-04
- **Người quyết:** Kai

## Bối cảnh
App desktop cho macOS (chip M) và Windows 10/11, một bộ mã nguồn, cần xử lý video, gọi nhiều AI, giao diện kiểu app dựng phim.

## Quyết định
Tauri 2 làm khung app, React + TypeScript cho giao diện, Rust cho lõi (file, ffmpeg, bí mật, tiến trình con).

## Phương án đã cân nhắc
- **Electron + React:** video xem giống hệt mọi máy; nhưng bộ cài khoảng 150 MB, tốn RAM.
- **Flutter:** giao diện mượt; ít thư viện timeline và video.
- **.NET MAUI / Avalonia:** yếu trên Mac.

## Hệ quả
- Tốt: bộ cài nhỏ, nhanh, có sẵn ký số, tự cập nhật, đóng gói .dmg/.msi.
- Phải chấp nhận: WebView khác nhau giữa Mac và Windows (xử lý ở ADR-0004); cần cài Rust để build.
- Việc phải làm theo: việc nặng và việc đụng hệ điều hành đặt ở Rust, không làm trong WebView.
