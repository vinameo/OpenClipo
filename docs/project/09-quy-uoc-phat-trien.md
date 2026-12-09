# 09. Quy ước phát triển

Tài liệu này giữ cho mọi người (và mọi AI agent) làm cùng một hướng.

## Thứ tự làm một tính năng

```
1. Đặc tả     → viết file trong dac-ta/ theo mẫu, liên kết mã yêu cầu ở 02-yeu-cau.md
2. Quyết định → nếu đổi kiến trúc hoặc đi ngược một ADR: viết ADR mới trước
3. Code       → theo cấu trúc thư mục ở 03, giao tiếp theo 04
4. Kiểm tra   → typecheck, test, chạy thử thật trong app
5. Tài liệu   → cập nhật trạng thái ở 02, ghi CHANGELOG.md, sửa 04/05 nếu đổi giao tiếp hay dữ liệu
```

## "Xong" nghĩa là

- [ ] `pnpm typecheck` và `pnpm test` qua; `cargo test` qua nếu sửa Rust.
- [ ] Đã chạy thử thật trong app (`pnpm app:dev`), không chỉ trong trình duyệt.
- [ ] Không có API key, đường dẫn cá nhân hay dữ liệu thật trong code và log.
- [ ] Trạng thái yêu cầu ở `02-yeu-cau.md` đã cập nhật.
- [ ] Có dòng trong `CHANGELOG.md`.

## Quy tắc không được phá (trừ khi có ADR mới)

1. Giao diện không gọi API AI trực tiếp, chỉ qua `services/generate.ts` (ADR-0002).
2. API key chỉ ở kho bí mật hệ điều hành (ADR-0003).
3. Đọc ghi file, ffmpeg, tiến trình con chỉ ở Rust (ADR-0001).
4. Chỉ ghi file bên trong thư mục dự án (ADR-0005).
5. Đổi cấu trúc `project.json` thì tăng `version` và viết code nâng cấp (ADR-0005).
6. Địa chỉ mạng mới phải khai báo trong `capabilities/default.json`.

## Quy ước code

| Phần | Quy ước |
|---|---|
| Thư mục giao diện | Theo tính năng: `features/<tên>/`; thành phần dùng chung ở `components/ui/` |
| Tên file | React component `PascalCase.tsx`; còn lại `camelCase.ts`; Rust `snake_case.rs` |
| Trạng thái | Zustand trong `store/`; không dùng state toàn cục khác |
| Chữ hiển thị | Chữ giao diện qua khoá dịch `src/i18n/locales/{vi,en}.ts`, mặc định EN (thêm chữ mới: thêm khoá vào cả hai file); prompt gửi AI tạo ảnh/video bằng tiếng Anh; prompt hệ thống để trong `features/workflow/prompts.ts` |
| Lệnh Rust | Mỗi nhóm một file trong `src-tauri/src/commands/`; trả `AppResult<T>`; bọc lại trong `src/lib/tauri.ts` |
| Test | Logic thuần (tách cảnh, dò link, dựng lệnh ffmpeg) phải có test |

## Git (khi đã tạo repo)

- Nhánh chính `main` luôn chạy được.
- Mỗi tính năng một nhánh `feat/<ten>`, sửa lỗi `fix/<ten>`.
- Commit ngắn, mô tả việc đã làm; nhắc mã yêu cầu nếu có, ví dụ `F-16: tạo video từ ảnh đầu qua flowkit`.

## Cách làm việc với AI agent

- File `studio/AGENTS.md` (và `CLAUDE.md`) tóm tắt các quy tắc này cho agent đọc trước khi sửa code.
- Giao việc cho agent bằng đặc tả trong `dac-ta/`, không chỉ bằng một câu chat.
- Agent đề xuất đổi kiến trúc thì yêu cầu viết ADR trước.
