# 01. Tổng quan

## Vấn đề

Làm một phim ngắn bằng AI hiện phải nhảy qua nhiều công cụ: chat với một AI để ra ý tưởng, sang AI khác viết kịch bản, mở Gemini hay Flow để tạo ảnh và video, chạy Colab để tạo giọng đọc, rồi ghép trong CapCut. Mỗi chỗ lưu một ít, khó giữ nhân vật nhất quán, khó làm lại một cảnh.

## Mục tiêu

Một app duy nhất giữ toàn bộ dự án phim, đi qua 6 bước có thứ tự, và mỗi bước dùng được AI mình thích.

1. **Một nơi chứa tất cả:** ý tưởng, kịch bản, cảnh, prompt, ảnh, video, giọng đọc nằm chung một thư mục dự án.
2. **Đổi AI dễ dàng:** mỗi bước có ô chọn nhà cung cấp và model. Thêm nhà cung cấp mới chỉ cần viết một file.
3. **Dùng lại công cụ sẵn có:** flowkit, gemini-kit, voice-colab-kit được gọi như các nhà cung cấp bình thường.
4. **Làm lại từng phần:** tạo lại ảnh hay video của một cảnh mà không ảnh hưởng cảnh khác.
5. **Chạy trên cả Mac và Windows** từ một bộ mã nguồn.

## Người dùng

- **Người làm nội dung một mình:** làm video truyện thiếu nhi, short giải thích, phim ngắn cho YouTube, TikTok, Facebook.
- Biết dùng AI ở mức cơ bản, không cần biết lập trình.
- Có thể đã có tài khoản Gemini, Flow, OpenAI... và muốn tận dụng.

## Quy trình 6 bước

```
 ① Ý tưởng ──► ② Kịch bản ──► ③ Storyboard ──► ④ Hình ảnh ──► ⑤ Chuyển động ──► ⑥ Phim
 vài câu mô tả   AI viết,      sắp xếp cảnh,     mỗi cảnh       ảnh thành clip,   ghép clip,
 → logline,      tách thành    sửa prompt        một khung      thêm giọng đọc    xuất MP4
   dàn ý         các cảnh                         hình chính
```

| Bước | Đầu vào | AI làm gì | Đầu ra |
|---|---|---|---|
| Ý tưởng | Vài câu mô tả, khung hình (16:9, 9:16, 1:1) | Viết logline, thể loại, nhân vật, dàn ý 3 hồi | Bản ý tưởng đã phát triển |
| Kịch bản | Bản ý tưởng | Viết kịch bản phân cảnh, sau đó tách thành danh sách cảnh (JSON) | Kịch bản và danh sách cảnh |
| Storyboard | Danh sách cảnh | Không gọi AI. Người dùng kéo thả đổi thứ tự, sửa mô tả và prompt | Cảnh đã sắp xếp |
| Hình ảnh | Prompt ảnh của mỗi cảnh | Tạo khung hình chính | Ảnh cho từng cảnh |
| Chuyển động | Ảnh và prompt chuyển động, lời dẫn | Tạo clip video, tạo giọng đọc | Clip và file giọng |
| Phim | Tất cả clip | Không gọi AI. ffmpeg ghép clip | File MP4 |

Người dùng có thể nhảy qua lại giữa các bước bất cứ lúc nào. Mọi thứ AI tạo ra đều sửa tay được.

## Ngoài phạm vi (ít nhất ở bản đầu)

- Dựng phim chuyên nghiệp nhiều track như Premiere hay CapCut (hiệu ứng, chuyển cảnh, chỉnh màu).
- Nhiều người cùng sửa một dự án.
- Chạy model AI ngay trong app. App chỉ gọi tới dịch vụ hoặc kit bên ngoài.
