# 02. Yêu cầu

Ký hiệu: ✅ đã có trong khung, 🟡 có một phần, ⬜ chưa làm.

## Yêu cầu chức năng

### Dự án
| Mã | Yêu cầu | Trạng thái |
|---|---|---|
| F-01 | Tạo dự án mới, đặt tên, chọn khung hình | ✅ |
| F-02 | Lưu dự án thành một thư mục trên máy, mở lại được | ✅ |
| F-03 | Tự lưu sau mỗi thay đổi (1,5 giây) | ✅ |
| F-04 | Danh sách dự án gần đây | ⬜ |
| F-05 | Giao diện sáng / tối / theo hệ thống (mặc định theo hệ điều hành) | ✅ |
| F-06 | Chạy độc lập 100% trên desktop (không đăng nhập, mở app vào thẳng Studio; tự bật Python sidecar `ai-media-kit` & dùng `ffmpeg` đóng gói sẵn, ADR-0009) | ✅ |

### Từng bước
| Mã | Yêu cầu | Trạng thái |
|---|---|---|
| F-10 | Ý tưởng: AI phát triển từ mô tả ngắn | ✅ (đã thử với gemini-kit) |
| F-11 | Kịch bản: AI viết từ ý tưởng, sửa tay được | ✅ |
| F-12 | Tách kịch bản thành cảnh có prompt ảnh, prompt chuyển động, lời dẫn, thời lượng | ✅ |
| F-13 | Storyboard: thêm, xoá, kéo thả đổi thứ tự cảnh | ✅ |
| F-14 | Tạo ảnh cho một cảnh hoặc tất cả cảnh còn thiếu | ✅ |
| F-15 | Tạo video từ prompt (text-to-video) | 🟡 có code, chưa thử thật |
| F-16 | Tạo video từ ảnh đầu (image-to-video) | ⬜ |
| F-17 | Tạo giọng đọc cho lời dẫn | 🟡 có code, chưa thử thật |
| F-18 | Xem thử phim theo thứ tự cảnh | ✅ |
| F-19 | Xuất MP4 (ghép hình) | 🟡 có code, chưa thử thật |
| F-20 | Ghép giọng đọc và nhạc nền khi xuất | ⬜ |
| F-21 | Phụ đề (SRT) | ⬜ |

### AI và nhà cung cấp
| Mã | Yêu cầu | Trạng thái |
|---|---|---|
| F-30 | Mỗi dự án chọn nhà cung cấp và model cho văn bản, ảnh, video, giọng | ✅ |
| F-31 | Gõ tên model tuỳ ý ngoài danh sách gợi ý | ✅ |
| F-32 | Kiểm tra kết nối từng nhà cung cấp | ✅ |
| F-33 | Theo dõi tác vụ AI đang chạy, xem lỗi, huỷ tác vụ | ✅ |
| F-34 | Chat với agent (`agy`) để sửa dự án ngay trong app | ⬜ đang bàn |

## Yêu cầu phi chức năng

| Mã | Yêu cầu |
|---|---|
| N-01 | **Nền tảng:** macOS 13+ chip Apple Silicon, Windows 10/11 64-bit |
| N-02 | **Dung lượng:** bộ cài nhẹ, mục tiêu dưới 30 MB (chưa tính ffmpeg) |
| N-03 | **Bảo mật:** API key nằm trong Keychain (Mac) hoặc Credential Manager (Windows), không bao giờ ghi vào file dự án hay log |
| N-04 | **Mạng:** app chỉ được gọi tới các địa chỉ đã khai báo sẵn (danh sách trong `capabilities/default.json`) |
| N-05 | **Không treo giao diện:** mọi việc nặng (gọi AI, ffmpeg) chạy nền, có thể huỷ |
| N-06 | **Video xem được trên cả hai hệ điều hành:** clip được chuyển về H.264 + AAC trước khi phát hoặc ghép |
| N-07 | **An toàn file:** chỉ ghi vào bên trong thư mục dự án; lưu bằng cách ghi file tạm rồi đổi tên để không hỏng file khi mất điện |
| N-08 | **Ngôn ngữ:** chữ giao diện qua khoá dịch `src/i18n/locales/{vi,en}.ts`, mặc định EN (hỗ trợ EN và VI, ADR-0008) |
