# ADR-0008: Ngôn ngữ giao diện studio (song ngữ EN | VI, mặc định EN)

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-06
- **Người quyết:** Kai

## Bối cảnh
Trước đây toàn bộ giao diện `studio/` viết cứng tiếng Việt trong các component, thông báo lỗi và dữ liệu mặc định, dù `settings.ts` đã có trường `language`. Để chuẩn bị phát hành và dùng cho các màn hình mới (như màn đăng nhập), app cần hỗ trợ song ngữ tiếng Anh và tiếng Việt, nhất quán ngay từ lúc khởi động.

## Quyết định
1. **Song ngữ EN | VI, mặc định tiếng Anh (`en`):** Lần đầu mở app luôn hiển thị tiếng Anh, không dò ngôn ngữ hệ điều hành. Người dùng đổi giữa EN và VI qua component `LanguageSwitch` (đặt trong Cài đặt và dùng lại được ở các màn khác), lưu trong `openclipo.settings` và đồng bộ `<html lang>`.
2. **Dùng `i18next` + `react-i18next` với khoá có kiểu:** Hai bộ chữ `src/i18n/locales/vi.ts` và `src/i18n/locales/en.ts` đóng gói sẵn, khởi tạo đồng bộ trước lần render đầu. Kiểu `Translation` suy ra từ `vi` qua `CustomTypeOptions` để `pnpm typecheck` bắt lỗi thiếu khoá hoặc gọi sai khoá ngay lúc build.
3. **Prompt gửi AI giữ ngoài phạm vi:** Các prompt hệ thống trong `src/features/workflow/prompts.ts` không dịch theo ngôn ngữ giao diện; đầu ra AI vẫn theo nội dung người dùng nhập.
4. **Lõi Rust dùng tiếng Anh cho thông điệp chẩn đoán và API:** Các chuỗi lỗi bind cổng và phản hồi API cục bộ ở `src-tauri/src` đổi sang tiếng Anh (giữ nguyên các chuỗi tiếng Việt dùng để so khớp nội dung trang web bên ngoài như Flow / Gemini).
5. **Chốt chặn chữ viết cứng:** Test `src/i18n/no-hardcoded-vi.test.ts` quét toàn bộ `src/` và báo lỗi nếu xuất hiện ký tự tiếng Việt ngoài `locales/vi.ts`, `prompts.ts` và các file `*.test.ts(x)`.

## Phương án đã cân nhắc
- **Tự viết từ điển nhỏ không dùng thư viện:** Ít phụ thuộc hơn, nhưng thiếu cơ chế nội suy và hook cập nhật chuẩn; `i18next` giải quyết gọn và phổ biến hơn.
- **Dò ngôn ngữ hệ điều hành ở lần mở đầu:** Dễ gây bất ngờ khi máy người dùng đặt tiếng Việt nhưng cần giao diện tiếng Anh mặc định; Kai đã chốt không dò hệ điều hành.
- **Tạo bảng mã lỗi Rust để TS tự dịch:** Phức tạp hơn, trong khi hiện giao diện không hiển thị trực tiếp `lastError` từ Rust; đổi thẳng thông điệp Rust sang tiếng Anh là đủ.

## Hệ quả
- Tốt: Giao diện sạch tiếng Việt viết cứng, thêm chữ mới được kiểm tra cả ở `tsc` lẫn test tự động, đổi ngôn ngữ tức thì không mất dữ liệu đang nhập.
- Phải chấp nhận: Thông báo job đã sinh trước khi đổi ngôn ngữ giữ nguyên ngôn ngữ tại thời điểm tạo; lỗi chẩn đoán nội bộ từ Rust luôn là tiếng Anh.
- Việc phải làm theo: Mọi chữ giao diện mới trong `studio/src/` phải thêm khoá vào cả `src/i18n/locales/vi.ts` và `src/i18n/locales/en.ts`, không viết thẳng chữ vào component hay service.
