# OpenClipo Chrome Extension (`v0.1.047`)

Extension cầu nối trình duyệt thống nhất cho **OpenClipo**, thiết kế theo kiến trúc **nhiều sub-extension** bên trong:

- `manifest.json` — Manifest V3 (`name: "OpenClipo"`, `version: "0.1.47"`, `version_name: "0.1.047"`, service worker ES module)
- `core/registry.js` — Bộ đăng ký sub-extension & badge trạng thái chung
- `subs/gemini/` — **Sub-extension Gemini**:
  - `background.js`: kết nối tới Gemini Bridge trong Python sidecar `ai-media-kit` (`http://127.0.0.1:8775` & `ws://127.0.0.1:9775`, đổi trực tiếp được trong popup)
  - `content.js`: cầu nối giữa `background.js` và `page_runner.js`
  - `page_runner.js`: chạy trong `MAIN` world của `https://gemini.google.com/*`
- `subs/flow/` — **Sub-extension Flow**:
  - `background.js`: kết nối tới Flow Bridge trong Python sidecar `ai-media-kit` (`http://127.0.0.1:8776` & `ws://127.0.0.1:9776`, đổi trực tiếp được trong popup)
  - `content.js`: cầu nối giữa `background.js` và `page_runner.js`
  - `page_runner.js`: chạy trong `MAIN` world của `https://flow.google.com/*` và `https://labs.google/fx/tools/flow*` (submit bằng UI/DOM + bắt response thụ động + poll `batchexecute` không cần bypass captcha)

## Cài vào Chrome
1. Mở `chrome://extensions`
2. Bật **Developer mode**
3. Chọn **Load unpacked** → trỏ tới thư mục `extension/`

## Thêm sub-extension mới sau này
1. Tạo thư mục `subs/<ten_sub>/` gồm `background.js` (export object sub-extension) và content script (nếu cần).
2. Khai báo `content_scripts` trong `manifest.json`.
3. Import và gọi `registerSubExtension(...)` trong `background.js`.
