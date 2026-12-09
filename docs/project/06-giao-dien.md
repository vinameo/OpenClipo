# 06. Giao diện người dùng

![Màn hình Ý tưởng](screenshot-idea.jpg)

## Bố cục

Giống app dựng phim, sáng/tối, mặc định theo hệ thống:

```
┌──────────── Logo · 6 bước (Ý tưởng … Phim) · Mở · Lưu · Cài đặt ────────────┐
│ Tên dự án   │                                         │ Thuộc tính cảnh    │
│ Quy trình   │       Màn hình của bước đang làm        │  tiêu đề           │
│  ✓ 1 Ý tưởng│                                         │  thời lượng        │
│  ○ 2 …      │                                         │  mô tả, lời dẫn    │
│ Cảnh (5)    ├─────────────────────────────────────────┤  prompt ảnh        │
│  1 Đêm…     │ Timeline: Video · Giọng · Nhạc          │  prompt chuyển động│
└──────────── Thanh tác vụ AI: đang chạy, lỗi, huỷ ────────────────────────────┘
```

- Các vùng kéo giãn được.
- Chọn một cảnh ở bất kỳ đâu (storyboard, danh sách, timeline) thì bảng bên phải hiện cảnh đó.
- Đầu mỗi bước có ô chọn AI: nhà cung cấp và model, lưu riêng cho từng dự án.

## Từng màn hình

| Bước | Trên màn hình | Nút chính |
|---|---|---|
| Ý tưởng | Ô mô tả, chọn khung hình, ô kết quả AI sửa được | Phát triển ý tưởng |
| Kịch bản | Ô kịch bản lớn | Viết từ ý tưởng, Tách thành cảnh |
| Storyboard | Lưới thẻ cảnh, kéo để đổi thứ tự | Thêm cảnh, xoá cảnh |
| Hình ảnh | Lưới ảnh theo cảnh | Tạo ảnh, Tạo lại, Tạo tất cả ảnh còn thiếu |
| Chuyển động | Mỗi cảnh một hàng: clip, lời dẫn, nghe giọng | Tạo video, Tạo giọng đọc, Tạo tất cả video |
| Phim | Khung xem thử phát lần lượt các cảnh | Phát / Dừng, Xuất MP4 |

## Cài đặt

Một hộp thoại gồm mục chọn **Giao diện** (Sáng / Tối / Theo hệ thống), mục chọn **Ngôn ngữ** (EN / VI) và danh sách mọi nhà cung cấp, mỗi dòng có: loại (kit trên máy hay cloud), địa chỉ API, ô dán API key (lưu vào Keychain), nút **Kiểm tra** kết nối, link tài liệu. Cuối hộp thoại hiện phiên bản ffmpeg và các kit cục bộ tìm thấy.

## Quy ước

- Chữ giao diện qua khoá dịch `src/i18n/locales/{vi,en}.ts`, mặc định EN (khi thêm chữ mới, thêm khoá vào cả hai file); prompt gửi cho AI tạo ảnh và video viết tiếng Anh vì model hiểu tốt hơn.
- Màu: sáng/tối dùng bộ token chuẩn shadcn (`--background`, `--card`, `--secondary`, `--foreground`, `--muted-foreground`...), xanh tím cho thao tác chính, xanh lá cho "xong", đỏ cho lỗi.
- Component UI: dùng shadcn/ui; thêm component mới bằng `cd studio && pnpm dlx shadcn@latest add <tên>` (không chạy `shadcn init` để giữ nguyên `src/index.css`).
- Mỗi việc AI hiện ở thanh tác vụ dưới cùng, bấm vào để xem chi tiết lỗi hoặc huỷ.
