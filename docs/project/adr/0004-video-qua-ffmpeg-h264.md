# ADR-0004: Mọi clip qua ffmpeg, chuẩn H.264/AAC MP4

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-04

## Bối cảnh
WebKit (Mac) và WebView2 (Windows) hỗ trợ codec khác nhau. Clip từ các AI có nhiều định dạng.

## Quyết định
Trước khi phát hay ghép, Rust chạy ffmpeg chuyển clip về H.264 + AAC trong MP4 (`make_preview`). ffmpeg cài ngoài app (Homebrew, winget).

## Hệ quả
- Tốt: xem được như nhau trên hai hệ điều hành.
- Phải chấp nhận: tốn thời gian chuyển đổi; người dùng phải cài ffmpeg (sau này có thể đóng gói kèm).
