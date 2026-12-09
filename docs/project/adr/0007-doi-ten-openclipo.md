# ADR-0007: Đổi tên sản phẩm sang OpenClipo và tên miền openclipo.com

- **Trạng thái:** Đã chốt
- **Ngày:** 2026-12-06
- **Người quyết:** Kai

## Bối cảnh

Tên miền `openstudiony.com` đã có người đăng ký. Để tránh vướng mắc về thương hiệu, link sản phẩm và chi phí chuyển dữ liệu sau này khi đã có website `server-manager` và người dùng thật, dự án cần đổi sớm sang một tên ngắn gọn, rõ mục đích làm video và còn tên miền `.com`.

## Quyết định

Đổi tên thống nhất sản phẩm từ "Open Studiony" / "OpenStudiony" sang **OpenClipo** (viết liền một dạng chữ duy nhất) cùng tên miền chính thức **`https://openclipo.com`**. Các thay đổi tiếp theo (bao gồm tích hợp đăng nhập tài khoản studio với `server-manager`) dùng `https://openclipo.com` làm địa chỉ server mặc định.

### Quy ước tên kỹ thuật (D1)

| Dạng cũ | Dạng mới | Phạm vi áp dụng |
|---|---|---|
| `Open Studiony`, `OpenStudiony` | `OpenClipo` | Mọi tên hiển thị trong studio, extension, server-manager, tài liệu |
| `com.openstudiony.app` | `com.openclipo.app` | Tauri `identifier`, dịch vụ Keychain/Credential Manager, bundle dev macOS |
| `open-studiony` / `open_studiony_lib` | `openclipo` / `openclipo_lib` | `studio/package.json`, `Cargo.toml`, `main.rs` |
| `openstudiony.<x>` / `openstudiony:uiLang` | `openclipo.<x>` / `openclipo:uiLang` | Khoá `localStorage`, `chrome.storage` |
| `__openstudiony*` / `dataset.openstudionyExtVersion` | `__openclipo*` / `dataset.openclipoExtVersion` | Biến toàn cục trong extension Flow/Gemini |
| `OPEN_STUDIONY_DOCK_REEXEC` | `OPENCLIPO_DOCK_REEXEC` | Biến tự exec lại bundle dev trên macOS |
| `OPENSTUDIONY_STUDIO_DIR` | `OPENCLIPO_STUDIO_DIR` | Biến chọn thư mục studio (vẫn đọc tên cũ làm dự phòng khi chưa đặt tên mới) |
| `openstudiony-flow`, `openstudiony-gemini`, `"openstudiony"` | `openclipo-flow`, `openclipo-gemini`, `"openclipo"` | `/health`, `/v1/models` của các server nhúng |

### Quy ước chuyển dữ liệu & tên miền (D3–D7)

- **API key (Keychain / Credential Manager):** `get_secret` kiểm tra dịch vụ `com.openclipo.app`, nếu chưa có thì đọc từ `com.openstudiony.app` và sao chép sang dịch vụ mới; `delete_secret` xoá ở cả hai dịch vụ; không xoá dữ liệu cũ khi đọc để bảo toàn khả năng quay lại bản cũ.
- **Dữ liệu WebView & `localStorage`:** `migrate_webview_data()` chép đệ quy thư mục dữ liệu WebView từ `com.openstudiony.app` sang `com.openclipo.app` một lần trước khi tạo cửa sổ (chỉ khi thư mục đích chưa tồn tại); `migrateLegacyStorage()` trong frontend chuyển các khoá `openstudiony.*` sang `openclipo.*` rồi xoá khoá cũ trước khi Zustand đọc state.
- **Extension Chrome:** cố định ID bằng trường `"key"` RSA-2048 trong `manifest.json` và đặt `"homepage_url": "https://openclipo.com"`.
- **Server Manager:** dùng `APP_NAME=OpenClipo`, `MAIL_FROM_ADDRESS=no-reply@openclipo.com`, `APP_URL=https://openclipo.com` cho triển khai production.

## Phương án đã cân nhắc

- **Chỉ đổi tên hiển thị, giữ `com.openstudiony.app` ở Tauri và Keychain:** ít việc chuyển dữ liệu hơn nhưng hộp thoại xin quyền Keychain trên macOS vẫn hiện tên cũ và lệch hoàn toàn với tên miền `openclipo.com`. Loại.
- **Viết tách "Open Clipo":** lặp lại vấn đề có hai cách viết song song như tên cũ. Chọn viết liền **OpenClipo**.

## Hệ quả

- **Tốt:** tên hiển thị, identifier, storage key, extension ID và tên miền thống nhất thành `OpenClipo` / `openclipo.com`; người dùng bản cũ giữ nguyên API key, cài đặt và dự án gần nhất; vẫn có thể quay lại bản cũ vì dữ liệu WebView và Keychain cũ không bị xoá.
- **Phải chấp nhận:** trên Chrome, đổi thư mục hoặc nạp lại extension với `"key"` mới làm mất `chrome.storage.local` của ID cũ một lần duy nhất (chỉ chứa bật/tắt, host, port, ngôn ngữ). Lần đầu mở bản mới trên macOS có thể hiện hộp thoại xin quyền Keychain một lần cho mỗi provider.
- **Việc phải làm theo:** đổi tên thư mục repo, GitHub repo, các file quy trình và project `ai-memory` trong bước follow-up sau khi change được merge.
