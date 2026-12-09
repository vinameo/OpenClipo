# 08. Câu hỏi thảo luận và lộ trình

## Câu hỏi cần chốt

| # | Câu hỏi | Đề xuất | Ghi chú |
|---|---|---|---|
| Q1 | Khung chat `agy` được sửa gì: chỉ nội dung phim, hay cả mã nguồn app? | Chỉ nội dung phim (`project.json`, prompt, kịch bản) | Sửa mã nguồn lúc app đang chạy dễ làm hỏng app; sửa code nên làm ngoài app |
| Q2 | agy hỏi quyền thế nào? | Hỏi mỗi lần sửa file, có nút "luôn cho phép trong phiên này" | |
| Q3 | Nhà cung cấp mặc định cho dự án mới? | Kit trên máy (gemini-kit, flowkit, voice-kit) | Không tốn tiền API; cần kit đang chạy |
| Q4 | Tạo video từ ảnh đầu bằng flowkit hay cloud? | flowkit trước (upload ảnh lấy `media_id`, rồi `generate-video`) | |
| Q5 | Giữ nhân vật nhất quán giữa các cảnh? | Thêm "bảng nhân vật" ở bước Ý tưởng, tạo ảnh tham chiếu, gửi kèm khi tạo ảnh cảnh | flowkit đã có `character_media_ids` |
| Q6 | Có cần phụ đề và nhạc nền ở bản đầu? | Có phụ đề SRT từ lời dẫn; nhạc nền để sau | |
| Q7 | Xuất sang CapCut thay vì tự ghép? | Nên có, vì các skill hiện tại đều dựng bằng CapCut | Có thể dùng lại logic từ các skill create-video-* |
| Q8 | Kho mã nguồn: tạo git repo và đẩy lên GitHub? | Có, để theo dõi thay đổi | Thư mục `OpenClipo/` hiện chưa có git |

## Lộ trình đề xuất

### Giai đoạn 1: Chạy trọn một phim (1 đến 2 tuần)
- Thử thật tạo video (flowkit) và giọng đọc (voice-kit), sửa theo dữ liệu thật.
- Lưu ảnh/video vào `assets/` ngay khi tạo xong.
- Tạo video từ ảnh đầu.
- Xuất MP4 có giọng đọc; xuất phụ đề SRT.

### Giai đoạn 2: Làm việc thoải mái hơn
- Khung chat `agy` (sau khi chốt Q1, Q2).
- Bảng nhân vật, ảnh tham chiếu.
- Timeline: kéo giãn clip, track nhạc, phụ đề.
- Danh sách dự án gần đây; hoàn tác (undo).

### Giai đoạn 3: Phát hành
- Thêm nhà cung cấp cloud: Flux, Kling, Gemini Omni Flash.
- Xuất dự án CapCut.
- Ký số app (Apple Developer ID, chứng chỉ Windows), tự cập nhật.
- Giao diện tiếng Anh.

## Rủi ro

| Rủi ro | Cách giảm |
|---|---|
| flowkit, gemini-kit dựa vào web nội bộ của Google, có thể đổi bất cứ lúc nào | Lớp provider chung giúp đổi sang API chính thức nhanh |
| Codec video khác nhau giữa Mac và Windows | ffmpeg chuyển mọi clip về H.264 |
| Tên model đổi liên tục | Model gõ tự do; provider đã có hàm lấy danh sách model từ hãng, cần thêm nút trong Cài đặt |
| API key bị lộ | Chỉ lưu trong kho bí mật hệ điều hành |
