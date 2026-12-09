# OpenClipo: tài liệu dự án

OpenClipo là app desktop giúp một người tự làm phim ngắn bằng AI, đi lần lượt qua các bước: **ý tưởng → kịch bản → storyboard → hình ảnh → chuyển động → phim**. Mỗi bước được chọn nhà cung cấp AI riêng, gồm cả các kit chạy trên máy (flowkit, gemini-kit, voice-colab-kit) lẫn API trên mạng (OpenAI, Gemini, Claude...).

App chạy trên macOS (chip M) và Windows 10/11. Mã nguồn nằm ở `../../studio`.

![Màn hình Storyboard](screenshot-storyboard.jpg)

## Đọc theo thứ tự

| # | Tài liệu | Đọc để biết |
|---|---|---|
| 01 | [Tổng quan](01-tong-quan.md) | App làm gì, cho ai, quy trình 6 bước |
| 02 | [Yêu cầu](02-yeu-cau.md) | Chức năng cần có, yêu cầu về hiệu năng, bảo mật, nền tảng |
| 03 | [Kiến trúc hệ thống](03-kien-truc-he-thong.md) | Các khối lớn, công nghệ đã chọn và vì sao, cấu trúc thư mục code |
| 04 | [Giao tiếp giữa các thành phần](04-giao-tiep.md) | Giao diện nói chuyện với Rust, với AI, với các kit, với agy |
| 05 | [Mô hình dữ liệu](05-mo-hinh-du-lieu.md) | File `project.json`, thư mục dự án, nơi cất API key |
| 06 | [Giao diện người dùng](06-giao-dien.md) | Bố cục màn hình, từng bước làm gì |
| 07 | [Tài liệu tham khảo](07-tham-khao.md) | Link tài liệu của các công nghệ và nhà cung cấp |
| 08 | [Câu hỏi thảo luận và lộ trình](08-thao-luan-lo-trinh.md) | Những điểm cần chốt, việc làm tiếp theo |
| 09 | [Quy ước phát triển](09-quy-uoc-phat-trien.md) | Thứ tự làm một tính năng, thế nào là "xong", quy tắc không được phá |
| 10 | [Thuật ngữ](10-thuat-ngu.md) | Nghĩa của các từ dùng trong dự án |
| 11 | [Mẫu UI/UX gợi ý](11-mau-ui-ux.md) | App nên tham khảo, mẫu bố cục và tương tác, thư viện, thứ tự áp dụng |
| — | [Quyết định kiến trúc (ADR)](adr/README.md) | Mỗi quyết định lớn, vì sao chọn; muốn đổi phải viết ADR mới |
| — | [Đặc tả tính năng](dac-ta/README.md) | Mẫu đặc tả, viết trước khi code |
| — | [Nhật ký thay đổi](CHANGELOG.md) | Đã đổi gì, khi nào |

## Giữ đúng hướng

Ba thứ giữ cho dự án không lệch hướng khi phát triển:
1. **ADR:** quyết định lớn đã chốt thì không âm thầm đổi; muốn đổi phải viết ADR mới.
2. **Đặc tả trước, code sau:** mỗi tính năng có file trong `dac-ta/`, gắn với mã yêu cầu ở 02.
3. **Định nghĩa "xong"** ở 09: test qua, chạy thử thật, cập nhật 02 và CHANGELOG.

AI agent sửa code phải đọc `studio/AGENTS.md` trước; file này tóm tắt các quy tắc trên.

## Trạng thái hiện tại (04/12/2026)

- Đã có bộ khung chạy được: giao diện 6 bước, timeline, bảng thuộc tính, màn cài đặt nhà cung cấp.
- Đã thử thật: bước Ý tưởng gọi gemini-kit và nhận về logline và dàn ý.
- Chưa thử thật: tạo video qua flowkit, giọng đọc qua voice-colab-kit, xuất phim MP4.
- Đang bàn: gắn khung chat dùng `agy` để sửa dự án ngay trong app (xem tài liệu 04 và 08).
