# Nhật ký thay đổi

Ghi mỗi thay đổi đáng kể, mới nhất ở trên. Nhóm: **Thêm**, **Đổi**, **Sửa**, **Bỏ**.

## [Chưa phát hành]

### Đổi
- 2026-12-09: Chuyển toàn bộ OpenClipo sang kiến trúc mã nguồn mở MIT (`https://github.com/vinameo/OpenClipo`, ADR-0009): bỏ hoàn toàn đăng nhập tài khoản để mở app vào thẳng Studio; gộp `flowkit`, `gemini-kit`, `voice-colab-kit` thành Python Sidecar thống nhất `ai-media-kit/` đóng gói bằng PyInstaller kèm `ffmpeg`/`ffprobe`; gỡ 3 server Rust trùng lặp trong `studio/src-tauri/` và thay bằng `sidecar.rs`; chuyển trang chủ sang bộ file tĩnh HTML/CSS/JS chuẩn SEO (`website/`, EN mặc định tại `/` và VI tại `/vi/`) triển khai trên Cloudflare Pages, dẫn tải trực tiếp về GitHub Releases; thêm GitHub Actions CI & Release tự động cho macOS (Apple Silicon + Intel), Windows x64 và `openclipo-extension.zip`.
- 2026-12-07: Thiết kế lại trang chủ công khai (redesign-public-landing), thêm giao diện tông tối cho trang chủ.
- 2026-12-07: Thống nhất logo OpenClipo (hình màn trập từ `studio/src-tauri/icons/`) trên app `studio/` (`BrandLogo` ở TopBar và `AccountShell` các màn tài khoản, thêm favicon ở `studio/index.html`) và website `server-manager/` (logo ở header `PublicLayout` và `AdminLayout`, thay `public/favicon.ico`, thêm `public/apple-touch-icon.png` và thẻ `<link>` ở `app.html`, thêm test so khớp từng byte `brand-assets.test.ts`).
- 2026-12-06: Đổi tên sản phẩm từ Open Studiony / OpenStudiony sang **OpenClipo** (tên miền `https://openclipo.com`, `com.openclipo.app`, crate `openclipo`, khoá `openclipo.*`, biến `OPENCLIPO_*`, `/health` service `openclipo-flow` / `openclipo-gemini`, ADR-0007); giữ nguyên API key trong Keychain, dữ liệu WebView, cài đặt và dự án gần nhất qua cơ chế chuyển dữ liệu tự động khi mở bản mới. Cố định ID extension Chrome bằng trường `key` và tăng extension lên v0.1.047.

### Sửa
- 2026-12-05: Flow (chế độ ui) tạo ảnh có ảnh đính kèm ổn định hơn: thời gian chờ upload theo dung lượng file, chờ spinner upload xong, tự thử lại khi Flow chưa nhận file; thời hạn `prepare_flow_turn` (extension) và `run_flow_turn` (Rust) tăng theo số ảnh đính kèm; một lượt mới huỷ và chờ lượt cũ còn chạy dở trong tab để không chèn vào cùng ô nhập (nguyên nhân chuỗi `FLOW_CONTENT_TIMEOUT`); mã lỗi `FLOW_ATTACHMENT_UPLOAD_FAILED` kèm trạng thái từng file. Extension lên v0.1.029.
- 2026-12-05: Flow nhận đúng ảnh đã gắn vào ô nhập (ảnh xem trước 448x250 trước đây bị bỏ qua vì chỉ tính ảnh ≤180px, nên báo `FLOW_ATTACHMENT_UPLOAD_FAILED` dù đã gắn); xoá chip ảnh còn sót từ lượt hỏng trước khi điền lượt mới; thêm `POST /api/flow/reload-extension` và `composerChips` trong `probe-ui`. Extension lên v0.1.031.
- 2026-12-05: Flow tải ảnh 2K ổn định hơn: chỉ bấm mục có ghi rõ "2K" (không bấm nhầm nút "Nâng cấp"), chờ menu chất lượng mở hẳn, báo lỗi ngay khi chưa bấm được chất lượng (`FLOW_EXPORT_QUALITY_NOT_CLICKED`) hoặc RPC upscale trả lỗi (`FLOW_EXPORT_UPSCALE_FAILED`), `debug` kèm các bước đã bấm và RPC bắt được; kiểm tra ô nhập Flow chứa đủ prompt trước khi gửi (`PROMPT_FILL_INCOMPLETE`). Extension lên v0.1.032.
- 2026-12-05: Flow gắn được từ 2 ảnh trở lên: khi tìm thẻ ảnh vừa upload trong ngăn "Thêm thành phần", extension không còn bấm nhầm nút xoá (`cancel`) trên chip ảnh đã gắn trước đó (lỗi làm mất ảnh thứ nhất và báo `FLOW_ATTACHMENT_UPLOAD_FAILED:1/2:…:UC,U-`); thêm cách dự phòng gắn ảnh từ ô lưới dự án (`aria-label` = tên file, menu `more_vert`); `lastAttachDebug` trong `probe-ui` ghi các ảnh/nút trong ô nhập sau mỗi file. Extension lên v0.1.036.
- 2026-12-06: Flow xoá ảnh đính kèm còn sót trong ô nhập bằng thao tác chuột thật (qua `chrome.debugger`) trước mỗi lượt tạo. Trước đây lệnh bấm giả lập của trang đôi khi không xoá được, làm mọi lượt sau báo `FLOW_STALE_ATTACHMENTS_NOT_CLEARED`. Extension lên v0.1.037.
- 2026-12-06: Flow không còn tạo project mới khi project được chỉ định mở chậm: chờ thêm tới 25 giây, rồi báo `FLOW_PROJECT_NOT_READY` thay vì tạo project khác. Extension lên v0.1.038.
- 2026-12-06: Flow gắn ảnh được với bố cục mới (thanh thư viện bên trái mở rộng, ô nhập nằm giữa trang): tìm nút "Thêm thành phần" theo vị trí ô nhập thay vì cố định ở `top >= 450`, nên không còn rơi vào cách dán ảnh rồi hết giờ (`FLOW_CONTENT_TIMEOUT`). Extension lên v0.1.039.
- 2026-12-06 (chưa kiểm được, Flow vẫn chưa gắn được ảnh với bố cục mới): v0.1.040–v0.1.043 thêm mấy thay đổi.
  - Tìm mục tải ảnh trong ngăn "Thêm thành phần" ở cả vùng phía trên y=150.
  - Đóng menu còn mở trước khi gắn ảnh.
  - Thử gắn ảnh từ ô lưới dự án trước khi tải ảnh lên. Menu của ô ảnh giờ là nút thường, không còn `role=menuitem`.
  - Thêm `pressEl`: bấm bằng đủ sự kiện pointer/mouse.
  - Ghi chẩn đoán menu ô ảnh vào `gridTileAttempts`.

### Thêm
- 2026-12-06: Cổng đăng nhập tài khoản OpenClipo bắt buộc trong `studio/` (`Root.tsx`, `LoginScreen`, màn hình kiểm tra/mất kết nối/cần cập nhật, mục Tài khoản và Đăng xuất trong Cài đặt): gọi `POST /api/auth/login`, `GET /api/me`, `POST /api/auth/logout` tới `server-manager`, gửi tên máy qua lệnh Rust `device_name`, lưu token riêng máy trong Keychain/Credential Manager (`account.token`), mở `{server}/{lang}/register` khi bấm Đăng ký, cấu hình server qua `VITE_OPENCLIPO_SERVER_URL` kèm chốt chặn kiểm tra `capabilities/default.json` khi build production.
- 2026-12-06: Hỗ trợ giao diện song ngữ **EN | VI** cho `studio/` bằng `i18next` + `react-i18next` (mặc định tiếng Anh, không dò ngôn ngữ hệ điều hành, đồng bộ `<html lang>`, component `LanguageSwitch` trong Cài đặt, chuyển toàn bộ chữ giao diện + thông báo lỗi TS sang khoá dịch, chuẩn hoá thông báo chẩn đoán Rust sang tiếng Anh, thêm test chốt chặn `no-hardcoded-vi.test.ts`, ADR-0008).
- 2026-12-06: Cài shadcn/ui cho `studio/` (`components.json`, token `:root` sáng / `.dark` tối chuẩn shadcn, component `button`, `input`, `textarea`, `label`, `badge`, `toggle-group`) và chọn giao diện **Sáng / Tối / Theo hệ thống** (mặc định theo hệ điều hành, chống chớp màu khi khởi động, đồng bộ thanh tiêu đề Tauri và canvas Timeline).
- 2026-12-04: Khung app `studio/` (Tauri 2 + React + Rust): 6 bước, storyboard kéo thả, timeline, bảng thuộc tính, cài đặt nhà cung cấp, thanh tác vụ.
- 2026-12-04: Lớp provider chung; nối gemini-kit, flowkit, voice-colab-kit, OpenAI, Gemini API, Claude.
- 2026-12-04: Lõi Rust: thư mục dự án, ffmpeg (preview, ảnh thành clip, ghép), API key trong Keychain.
- 2026-12-04: Bộ tài liệu dự án trong `docs/project/` và các ADR 0001 đến 0006.
