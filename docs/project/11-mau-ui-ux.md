# 11. Mẫu UI/UX gợi ý

Mục tiêu: chọn những mẫu giao diện đã được các app làm phim AI dùng nhiều, rồi áp vào OpenClipo. Mỗi mẫu có ghi **nên làm lúc nào**.

## A. Ứng dụng nên tham khảo

| App | Học điều gì | Dùng ở bước |
|---|---|---|
| **LTX Studio** | Gõ ý tưởng → AI ra kịch bản, storyboard, nhân vật; sau đó có timeline gọn để xếp các shot AI (2 kênh video, tối đa 5 kênh âm thanh) | Ý tưởng → Phim |
| **Artlist Studio** | Chia việc thành 2 tab chính **Framing** (ảnh) và **Directing** (video), kèm 3 tab phụ **Nhân vật, Giọng, Bối cảnh** dùng chung cho mọi cảnh | Hình ảnh, Chuyển động, bảng nhân vật |
| **CapCut Video Studio** | Canvas vô hạn thay cho timeline: ý tưởng, ảnh tham chiếu, các phương án và cảnh đã tạo nằm chung một mặt phẳng | Chế độ "bảng ý tưởng" (sau này) |
| **Runway** | Nhiều model trong một chỗ, đổi model ngay trên ô prompt | Ô chọn AI ở đầu mỗi bước (đã có) |
| **DaVinci Resolve, CapCut desktop** | Bố cục 4 vùng, phím tắt dựng phim (J/K/L, Space, I/O) | Bố cục chính, timeline |
| **ComfyUI** | Sơ đồ node cho người dùng nâng cao | Chế độ nâng cao (giai đoạn 3) |
| **Linear, Raycast** | Bảng lệnh Cmd+K, giao diện gọn, phím tắt khắp nơi | Toàn app |

Lưu ý: phần mô tả LTX, Artlist, CapCut lấy từ blog và trang giới thiệu của chính các hãng, mình chưa tự dùng thử để kiểm chứng.

## B. Mẫu bố cục

### B1. Workspace dựng phim 4 vùng (đang dùng)
Thanh bước ở trên, danh sách bên trái, nội dung giữa, timeline dưới, thuộc tính bên phải. **Giữ nguyên** làm khung chính.

### B2. Stepper có trạng thái
Thanh 6 bước ở trên có dấu ✓ khi xong, chấm vàng khi còn thiếu (ví dụ 2/5 cảnh chưa có ảnh). Bấm vào bước nào cũng được, không ép đi thẳng. **Nên làm ngay**: thêm số đếm "3/5" cạnh mỗi bước.

### B3. Tab "Tài nguyên dùng chung" (kiểu Artlist)
Trong thanh bên trái thêm 3 mục: **Nhân vật, Bối cảnh, Giọng đọc**. Mỗi mục có ảnh tham chiếu và mô tả, được gắn vào cảnh bằng cách kéo thả hoặc gõ `@Tên`. Giải quyết chuyện nhân vật không giống nhau giữa các cảnh. **Giai đoạn 2.**

### B4. Canvas ý tưởng (kiểu CapCut Studio)
Một mặt phẳng vô hạn để thả ảnh tham chiếu, ghi chú, các phương án ảnh. **Để sau**, chỉ làm khi người dùng thật sự cần.

## C. Mẫu tương tác cho việc tạo bằng AI

| Mẫu | Mô tả | Ưu tiên |
|---|---|---|
| **Biến thể (variants)** | Mỗi lần tạo ra 2 đến 4 phương án, hiện dạng dải ảnh nhỏ dưới ảnh chính; bấm để chọn, giữ lịch sử các lần tạo | Cao |
| **Lịch sử theo cảnh** | Mọi ảnh/video từng tạo cho cảnh đều lưu lại, quay lại bản cũ một cú bấm | Cao |
| **Trạng thái tạo rõ ràng** | Khung xám nhấp nháy (skeleton) kèm "Đang dựng video, khoảng 2 phút", nút huỷ ngay trên thẻ cảnh | Cao |
| **Hàng đợi** | Thanh tác vụ dưới cùng (đã có), thêm số thứ tự chờ và thời gian ước tính | Trung bình |
| **Ô prompt có thẻ** | Prompt chia thành thẻ: phong cách, góc máy, ánh sáng, nhân vật; bấm để thêm hay bỏ, không phải gõ lại | Trung bình |
| **Sửa bằng lời** | Chọn một cảnh rồi gõ "làm sáng hơn, thêm mưa", AI sửa prompt hoặc ảnh (nối với khung chat `agy`) | Trung bình |
| **So sánh trước/sau** | Kéo thanh trượt so ảnh cũ và mới | Thấp |
| **Ước tính chi phí** | Hiện số credit hoặc tiền trước khi bấm "Tạo tất cả" | Trung bình (khi dùng API trả phí) |

## D. Mẫu điều hướng và năng suất

- **Bảng lệnh Cmd+K / Ctrl+K:** gõ "tạo ảnh cảnh 3", "sang bước phim", "đổi model". Thư viện: `cmdk`.
- **Phím tắt dựng phim:** Space phát/dừng, ←/→ đổi cảnh, Cmd+Enter tạo lại cảnh đang chọn, Cmd+S lưu.
- **Hoàn tác (Cmd+Z)** cho mọi chỉnh sửa, kể cả xoá cảnh.
- **Thông báo nhỏ (toast)** khi tạo xong hay lỗi, có nút "Xem". Thư viện: `sonner`.
- **Màn hình chào** khi chưa có dự án: tạo mới, mở gần đây, mẫu có sẵn (truyện thiếu nhi 16:9, short 9:16).

## E. Mẫu dự án dựng sẵn (template)

Kai đang làm nhiều dạng video lặp lại, nên mỗi dạng thành một mẫu có sẵn khung hình, prompt hệ thống, phong cách ảnh, giọng mặc định:

| Mẫu | Khung hình | Ghi chú |
|---|---|---|
| Truyện thiếu nhi | 16:9 | Màu nước pastel, 5 đến 7 phút, có hook, câu hỏi, outro |
| Short 9:16 | 9:16 | 30 đến 60 giây, chữ lớn, nhịp nhanh |
| Giải thích kiến thức | 16:9 | Sơ đồ, giọng đọc rõ |
| Phim ngắn điện ảnh | 16:9 | Góc máy, ánh sáng điện ảnh |

## F. Thư viện giao diện nên dùng

| Nhu cầu | Thư viện | Ghi chú |
|---|---|---|
| Thành phần cơ bản | **shadcn/ui** (Radix) | Đã cài `components.json`; thêm bằng `cd studio && pnpm dlx shadcn@latest add <tên>` (không chạy `shadcn init`). Dùng thêm Dialog, Tabs, DropdownMenu, Tooltip, Slider khi cần |
| Bảng lệnh | **cmdk** | Chuẩn kiểu Linear/Raycast |
| Thông báo | **sonner** | Gọn, hợp shadcn |
| Kéo thả | **dnd-kit** | Đã dùng ở storyboard |
| Timeline | **Konva** | Đã dùng; nếu cần sóng âm thì thêm **wavesurfer.js** |
| Chế độ node (sau này) | **React Flow** (xyflow) | Cho người dùng nâng cao |
| Hiệu ứng chuyển | **Motion** (framer-motion) | Dùng ít, chỉ cho chuyển bước và thẻ mới |
| Icon | **Lucide** | Đã dùng |

## G. Nguyên tắc thị giác

- **Giao diện sáng/tối (mặc định theo hệ thống), ít viền:** giao diện lùi lại để ảnh và video nổi lên. Màu nhấn tím xanh cho thao tác chính.
- **Nội dung là trung tâm:** ảnh và video chiếm phần lớn diện tích, chữ phụ nhỏ và mờ.
- **Một nút chính mỗi màn hình:** nút màu nhấn duy nhất là việc nên làm tiếp (ví dụ "Tạo 3 ảnh còn thiếu").
- **Trạng thái bằng màu nhất quán:** xám chưa có, tím đang có ảnh, xanh lá có video, đỏ lỗi.
- **Chữ tiếng Việt:** dùng font có dấu đẹp (Inter, Be Vietnam Pro), cỡ chữ không dưới 12px.

## Đề xuất thứ tự áp dụng

1. **Ngay:** biến thể + lịch sử theo cảnh, trạng thái tạo rõ ràng, toast, phím tắt cơ bản, màn hình chào có mẫu dự án.
2. **Giai đoạn 2:** tab Nhân vật / Bối cảnh / Giọng (kiểu Artlist), Cmd+K, hoàn tác, ô prompt có thẻ, sửa bằng lời qua `agy`.
3. **Giai đoạn 3:** canvas ý tưởng, chế độ node, ước tính chi phí.

## Nguồn

- [LTX Studio: tính năng dựng timeline (CineD)](https://www.cined.com/ltx-studio-takes-its-next-big-step-editing/)
- [Lightricks giới thiệu LTX Studio (TechCrunch)](https://techcrunch.com/2024/02/28/lightricks-announces-ai-powered-filmmaking-studio-to-help-creators-visualize-stories/)
- [Hướng dẫn Artlist Studio](https://artlist.io/blog/how-to-use-artlist-ai-studio/)
- [CapCut Video Studio](https://www.capcut.com/resource/turn-ideas-into-videos)
- [Các lựa chọn thay LTX Studio (Luma)](https://lumalabs.ai/news/ltx-studio-alternatives)
- [Case study: app video AI điện ảnh (Contra)](https://contra.com/p/PM3NQYlA-ai-cinematic-video-app-full-case-study)
