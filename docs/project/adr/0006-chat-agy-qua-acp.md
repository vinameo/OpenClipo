# ADR-0006: Khung chat agent dùng `agy acp`

- **Trạng thái:** Đề xuất
- **Ngày:** 2026-12-04

## Bối cảnh
Kai muốn xem kết quả xong thì gõ yêu cầu sửa ngay trong app. Máy đã có `agy` 1.5.23, hỗ trợ Agent Client Protocol (ACP).

## Quyết định (đề xuất)
Rust chạy `agy acp` với thư mục làm việc là thư mục dự án phim, nói chuyện bằng JSON-RPC qua stdin/stdout, chuyển câu trả lời và yêu cầu quyền lên giao diện.

## Phương án đã cân nhắc
- `agy -p --output-format stream-json`: đơn giản hơn nhưng khó xử lý xin quyền giữa chừng.
- Tự viết agent gọi thẳng API: tốn công, mất các công cụ sẵn có của agy.

## Cần chốt
- Q1: chỉ sửa nội dung phim hay cả mã nguồn app (đề xuất: chỉ nội dung phim).
- Q2: cách hỏi quyền (đề xuất: hỏi mỗi lần sửa file, có "luôn cho phép trong phiên").
