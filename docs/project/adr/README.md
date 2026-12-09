# Quyết định kiến trúc (ADR)

ADR (Architecture Decision Record) ghi lại **mỗi quyết định lớn, vì sao chọn, và cái giá phải trả**. Mục đích: sau này ai (người hay AI) muốn đổi hướng thì phải đọc lý do cũ và viết ADR mới, không âm thầm đổi.

## Quy tắc
- Mỗi quyết định một file `NNNN-ten-ngan.md`, số tăng dần, không sửa số.
- Trạng thái: **Đề xuất** → **Đã chốt** → (khi bị thay) **Bị thay bởi ADR-xxxx**. Không xoá ADR cũ.
- Code đi ngược một ADR "Đã chốt" thì phải có ADR mới trước.
- Dùng mẫu [`0000-mau.md`](0000-mau.md).

## Danh sách

| # | Quyết định | Trạng thái |
|---|---|---|
| [0001](0001-tauri-react-rust.md) | Dùng Tauri 2 + React + Rust | Đã chốt |
| [0002](0002-lop-provider-chung.md) | Mọi AI đi qua một lớp provider chung | Đã chốt |
| [0003](0003-api-key-trong-keychain.md) | API key chỉ nằm trong kho bí mật hệ điều hành | Đã chốt |
| [0004](0004-video-qua-ffmpeg-h264.md) | Mọi clip qua ffmpeg, chuẩn H.264/AAC MP4 | Đã chốt |
| [0005](0005-du-an-la-thu-muc.md) | Một dự án là một thư mục có `project.json` | Đã chốt |
| [0006](0006-chat-agy-qua-acp.md) | Khung chat agent dùng `agy acp` | Đề xuất (chờ chốt Q1, Q2) |
| [0007](0007-doi-ten-openclipo.md) | Đổi tên sản phẩm sang OpenClipo và tên miền openclipo.com | Đã chốt |
| [0008](0008-ngon-ngu-giao-dien.md) | Ngôn ngữ giao diện studio song ngữ EN \| VI, mặc định EN | Đã chốt |
