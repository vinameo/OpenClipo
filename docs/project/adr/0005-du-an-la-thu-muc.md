# ADR-0005: Một dự án là một thư mục có `project.json`

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-04

## Quyết định
Mỗi phim là một thư mục: `project.json` + `assets/images|video|audio` + `renders/`. Chưa dùng cơ sở dữ liệu.

## Hệ quả
- Tốt: dễ sao lưu, mang sang máy khác, đọc được bằng mắt, AI agent sửa được.
- Phải chấp nhận: `project.json` có trường `version`; đổi cấu trúc thì phải tăng version và viết code nâng cấp file cũ.
- Việc phải làm theo: chỉ ghi file bên trong thư mục dự án (`safe_join`); lưu bằng file tạm rồi đổi tên.
