# ADR-0003: API key chỉ nằm trong kho bí mật hệ điều hành

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-04

## Quyết định
API key lưu bằng lệnh Rust `set_secret` vào Keychain (Mac) hoặc Credential Manager (Windows), dịch vụ `com.openclipo.app`. Không ghi vào `project.json`, file cấu hình, log hay thông báo lỗi.

## Hệ quả
- Tốt: chia sẻ thư mục dự án không lộ key.
- Phải chấp nhận: chạy giao diện trong trình duyệt (`pnpm dev`) thì key tạm nằm trong localStorage, chỉ dùng khi phát triển.
