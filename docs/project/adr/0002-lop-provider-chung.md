# ADR-0002: Mọi AI đi qua một lớp provider chung

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-04

## Bối cảnh
App cần dùng nhiều nhà cung cấp (kit trên máy và cloud), và nhà cung cấp hay đổi API, đổi tên model.

## Quyết định
Mỗi nhà cung cấp là một `AiProvider` trong `studio/src/providers/`. Giao diện **không bao giờ** gọi API AI trực tiếp, chỉ gọi qua `services/generate.ts`.

## Hệ quả
- Tốt: thêm hay đổi nhà cung cấp chỉ sửa một file; mọi lệnh gọi AI đều có theo dõi tác vụ, huỷ, báo lỗi giống nhau.
- Phải chấp nhận: tính năng riêng của một hãng phải được khai báo qua `info` hoặc `meta`, không gọi thẳng.
- Việc phải làm theo: provider mới phải có `health()`; địa chỉ mạng mới phải thêm vào `capabilities/default.json`.
